// Server-side monitoring engine. Runs uptime checks and the daily SSL sweep without
// any browser open, using Firebase Admin. Mirrors the state machine in
// lib/monitor-store.ts (incidents, alerts, public status, scrape feeds) and writes
// documents that still satisfy firestore.rules so the dashboard can keep editing them.

import crypto from 'node:crypto';
import { FieldValue, type DocumentReference, type Firestore } from 'firebase-admin/firestore';
import { adminDb } from '@/lib/server/firebase-admin';
import { runProbeRound } from '@/lib/server/probe-network';
import { deliverToChannels } from '@/lib/server/alert-delivery';
import { allowedEmails, isEmailAllowed } from '@/lib/server/allowlist';
import { inspectSslCertificate, type SslInspectionResult } from '@/lib/ssl-check';
import {
  alertSuppression,
  decideDownAlert,
  describeRecoveryWithoutAlert,
  downAlertWasSent,
  decideSslAlert,
  describeSslAlert,
  ensureMinRegions,
  formatRegionDetail,
  formatRegionSummary,
  getActiveMaintenanceForMonitor,
  isSslCheckDue,
} from '@/lib/monitoring-core';
import {
  BLUEPRINT_LIMITS,
  type AlertEventType,
  type AlertLogEvent,
  type CheckStatus,
  type Integration,
  type MaintenanceWindow,
  type Monitor,
  type RegionCode,
  type SslAlertMilestone,
} from '@/lib/types';

const LOCK_TTL_MS = 90_000;
/** Checks older than this are deleted by the daily sweep (keeps Firestore small and fast). */
export const CHECK_RETENTION_DAYS = 30;
const PRUNE_BATCH = 400;
const DEFAULT_CONCURRENCY = 6;
/** A once-a-day cron can fire slightly early; treat certs scanned 23h+ ago as due. */
const SSL_SWEEP_GRACE_MS = 60 * 60 * 1000;

function genId(prefix: string) {
  return `${prefix}_${Date.now().toString(36)}_${crypto.randomUUID().replace(/-/g, '').slice(0, 14)}`;
}

function safeHost(url: string) {
  try {
    return new URL(url).hostname.slice(0, 200) || 'service';
  } catch {
    return 'service';
  }
}

const int = (n: unknown, fallback = 0) => {
  const v = Math.round(Number(n));
  return Number.isFinite(v) ? v : fallback;
};

function toMonitor(id: string, raw: Partial<Monitor>): Monitor {
  return {
    id,
    ownerId: raw.ownerId ?? '',
    name: raw.name ?? 'Monitor',
    url: raw.url ?? '',
    status: raw.status ?? 'up',
    normalIntervalSec: raw.normalIntervalSec ?? 60,
    downRetrySec: raw.downRetrySec ?? 30,
    timeoutMs: raw.timeoutMs ?? 8000,
    lastStatusCode: raw.lastStatusCode ?? 0,
    lastLatencyMs: raw.lastLatencyMs ?? 0,
    lastError: raw.lastError ?? '',
    uptime24h: raw.uptime24h ?? 100,
    uptime30d: raw.uptime30d ?? 100,
    isPublic: raw.isPublic ?? true,
    simulatedDown: raw.simulatedDown ?? false,
    activeIncidentId: raw.activeIncidentId ?? '',
    lastCheckedAtMs: raw.lastCheckedAtMs ?? 0,
    regions: ensureMinRegions(raw.regions),
    regionSummary: raw.regionSummary ?? '',
    sslWarnDays: raw.sslWarnDays ?? 30,
    sslStatus: raw.sslStatus ?? 'unknown',
    sslExpiresAtMs: raw.sslExpiresAtMs ?? 0,
    sslDaysRemaining: raw.sslDaysRemaining ?? 0,
    sslIssuer: raw.sslIssuer ?? '',
    sslSubject: raw.sslSubject ?? '',
    sslError: raw.sslError ?? '',
    sslLastAlertedAtMs: raw.sslLastAlertedAtMs ?? 0,
    sslLastCheckedAtMs: raw.sslLastCheckedAtMs ?? 0,
    sslLastAlertMilestone: raw.sslLastAlertMilestone ?? 0,
    keywordMode: raw.keywordMode ?? 'none',
    keywordRule: raw.keywordRule ?? '',
    mutedUntilMs: typeof raw.mutedUntilMs === 'number' ? raw.mutedUntilMs : 0,
    alertDelaySec: typeof raw.alertDelaySec === 'number' ? raw.alertDelaySec : 0,
  };
}

export function isUptimeCheckDue(m: Monitor, nowMs: number): boolean {
  if (m.status === 'paused' || !m.url) return false;
  const intervalSec = m.status === 'down' ? m.downRetrySec || 30 : m.normalIntervalSec || 60;
  // 2s grace so a once-a-minute cron doesn't skip 60s monitors due to jitter.
  return nowMs - (m.lastCheckedAtMs || 0) >= intervalSec * 1000 - 2_000;
}

// ---------------------------------------------------------------------------
// Per-owner context, cached for the duration of one cron invocation
// ---------------------------------------------------------------------------

interface OwnerContext {
  integrations: Integration[];
  maintenance: MaintenanceWindow[];
  /** False when ALLOWED_EMAILS is set and this owner is not on it. */
  allowed: boolean;
}

class OwnerCache {
  private map = new Map<string, Promise<OwnerContext>>();
  constructor(private db: Firestore) {}
  get(ownerId: string) {
    let p = this.map.get(ownerId);
    if (!p) {
      p = (async () => {
        const [intSnap, mntSnap, userSnap] = await Promise.all([
          this.db.collection('integrations').where('ownerId', '==', ownerId).limit(50).get(),
          this.db.collection('maintenance_windows').where('ownerId', '==', ownerId).limit(100).get(),
          allowedEmails().length ? this.db.collection('users').doc(ownerId).get() : Promise.resolve(null),
        ]);
        return {
          allowed: !userSnap || isEmailAllowed(userSnap.exists ? String(userSnap.get('email') || '') : ''),
          integrations: intSnap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<Integration, 'id'>) })),
          maintenance: mntSnap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<MaintenanceWindow, 'id'>) })),
        };
      })();
      this.map.set(ownerId, p);
    }
    return p;
  }
}

// ---------------------------------------------------------------------------
// Locking (scheduler_locks is admin-only; the catch-all rule denies clients)
// ---------------------------------------------------------------------------

async function acquireLock(db: Firestore, monitorId: string, nowMs: number): Promise<string | null> {
  const ref = db.collection('scheduler_locks').doc(monitorId);
  const token = crypto.randomUUID();
  const ok = await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const until = Number(snap.exists ? snap.get('lockedUntilMs') : 0);
    if (until > nowMs) return false;
    tx.set(ref, { lockedUntilMs: nowMs + LOCK_TTL_MS, token });
    return true;
  });
  return ok ? token : null;
}

async function releaseLock(db: Firestore, monitorId: string, token: string) {
  const ref = db.collection('scheduler_locks').doc(monitorId);
  try {
    await db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      if (snap.exists && snap.get('token') === token) tx.delete(ref);
    });
  } catch {
    // Lock expires on its own.
  }
}

// ---------------------------------------------------------------------------
// Alerts
// ---------------------------------------------------------------------------

async function dispatchAlerts(
  db: Firestore,
  params: {
    monitor: Monitor;
    event: AlertLogEvent;
    httpCode: number;
    latencyMs: number;
    cause: string;
    incidentId: string;
    integrations: Integration[];
  }
): Promise<string> {
  const channels = params.integrations.filter(
    (i) => i.enabled && Array.isArray(i.events) && i.events.includes(params.event as AlertEventType)
  );
  if (!channels.length) return 'No active channels subscribed';

  const results = await deliverToChannels(
    {
      event: params.event,
      monitorId: params.monitor.id,
      monitorName: params.monitor.name,
      monitorUrl: params.monitor.url,
      httpCode: params.httpCode,
      latencyMs: params.latencyMs,
      cause: params.cause,
      incidentId: params.incidentId,
    },
    channels.map((c) => ({ id: c.id, type: c.type, name: c.name, target: c.target, secretHeader: c.secretHeader }))
  );

  const batch = db.batch();
  for (const r of results) {
    batch.set(db.collection('alert_logs').doc(genId('log')), {
      ownerId: params.monitor.ownerId,
      incidentId: params.incidentId.slice(0, BLUEPRINT_LIMITS.MAX_ID_LEN),
      monitorId: params.monitor.id,
      monitorName: params.monitor.name.slice(0, 100) || 'Monitor',
      channelType: r.channelType,
      channelName: (r.channelName || r.channelType).slice(0, 100),
      event: params.event,
      deliveryStatus: r.deliveryStatus,
      detail: r.detail.slice(0, 500),
      dispatchedAtMs: int(r.dispatchedAtMs),
      createdAt: FieldValue.serverTimestamp(),
    });
    batch.update(db.collection('integrations').doc(r.channelId), {
      lastTriggeredAtMs: int(r.dispatchedAtMs),
      lastStatus: `${r.deliveryStatus}: ${r.detail}`.slice(0, 100),
      updatedAt: FieldValue.serverTimestamp(),
    });
  }
  try {
    await batch.commit();
  } catch (err) {
    console.error('[runner] alert log write failed', err);
  }
  return results.map((r) => `${r.channelType.toUpperCase()} (${r.deliveryStatus})`).join(', ').slice(0, 300);
}

// ---------------------------------------------------------------------------
// SSL
// ---------------------------------------------------------------------------

interface SslFields {
  sslStatus: Monitor['sslStatus'];
  sslExpiresAtMs: number;
  sslDaysRemaining: number;
  sslIssuer: string;
  sslSubject: string;
  sslError: string;
  sslLastCheckedAtMs: number;
  sslLastAlertedAtMs: number;
  sslLastAlertMilestone: SslAlertMilestone;
}

function currentSslFields(m: Monitor): SslFields {
  return {
    sslStatus: m.sslStatus,
    sslExpiresAtMs: int(m.sslExpiresAtMs),
    sslDaysRemaining: int(m.sslDaysRemaining),
    sslIssuer: m.sslIssuer,
    sslSubject: m.sslSubject,
    sslError: m.sslError,
    sslLastCheckedAtMs: int(m.sslLastCheckedAtMs),
    sslLastAlertedAtMs: int(m.sslLastAlertedAtMs),
    sslLastAlertMilestone: m.sslLastAlertMilestone ?? 0,
  };
}

async function applySslScan(
  db: Firestore,
  monitor: Monitor,
  ssl: SslInspectionResult,
  scannedAtMs: number,
  ctx: { integrations: Integration[]; alertsPaused: boolean; httpCode: number; latencyMs: number }
): Promise<{ fields: SslFields; alerted: boolean }> {
  const fields: SslFields = {
    sslStatus: ssl.sslStatus,
    sslExpiresAtMs: int(ssl.sslExpiresAtMs),
    sslDaysRemaining: Math.max(-3650, Math.min(36500, int(ssl.sslDaysRemaining))),
    sslIssuer: ssl.sslIssuer.slice(0, 150),
    sslSubject: ssl.sslSubject.slice(0, 200),
    sslError: ssl.sslError.slice(0, 300),
    sslLastCheckedAtMs: scannedAtMs,
    sslLastAlertedAtMs: int(monitor.sslLastAlertedAtMs),
    sslLastAlertMilestone: monitor.sslLastAlertMilestone ?? 0,
  };
  // A timed-out scan keeps the last known certificate details.
  if (ssl.sslStatus === 'unknown' && monitor.sslExpiresAtMs > 0) {
    Object.assign(fields, {
      sslStatus: monitor.sslStatus,
      sslExpiresAtMs: int(monitor.sslExpiresAtMs),
      sslDaysRemaining: monitor.sslExpiresAtMs
        ? Math.floor((monitor.sslExpiresAtMs - scannedAtMs) / 86_400_000)
        : int(monitor.sslDaysRemaining),
      sslIssuer: monitor.sslIssuer,
      sslSubject: monitor.sslSubject,
      sslError: `Last scan failed: ${ssl.sslError}`.slice(0, 300),
    });
  }

  const decision = decideSslAlert(monitor.sslLastAlertMilestone ?? 0, {
    sslStatus: ssl.sslStatus,
    milestone: ssl.milestone,
  });
  let alerted = false;
  if (decision.sendAlert && !ctx.alertsPaused) {
    await dispatchAlerts(db, {
      monitor,
      event: 'ssl_expiry',
      httpCode: ctx.httpCode,
      latencyMs: ctx.latencyMs,
      cause: describeSslAlert({
        milestone: decision.nextMilestone,
        daysRemaining: fields.sslDaysRemaining,
        expiresAtMs: fields.sslExpiresAtMs,
        issuer: fields.sslIssuer,
        error: fields.sslError,
      }),
      incidentId: '',
      integrations: ctx.integrations,
    });
    fields.sslLastAlertedAtMs = scannedAtMs;
    fields.sslLastAlertMilestone = decision.nextMilestone;
    alerted = true;
  } else if (!decision.sendAlert) {
    fields.sslLastAlertMilestone = decision.nextMilestone;
  }
  return { fields, alerted };
}

// ---------------------------------------------------------------------------
// Scrape feeds (read-only metrics tokens)
// ---------------------------------------------------------------------------

async function syncScrapeFeeds(db: Firestore, ownerId: string) {
  try {
    const toks = await db
      .collection('api_tokens')
      .where('ownerId', '==', ownerId)
      .where('status', '==', 'active')
      .limit(BLUEPRINT_LIMITS.MAX_API_TOKENS_PER_USER)
      .get();
    if (toks.empty) return;
    const [monSnap, wsSnap] = await Promise.all([
      db.collection('monitors').where('ownerId', '==', ownerId).limit(50).get(),
      db.collection('public_workspaces').doc(ownerId).get(),
    ]);
    const title = String((wsSnap.exists && wsSnap.get('pageTitle')) || 'PulseGuard Workspace').slice(0, 100);
    const monitors = monSnap.docs.map((d) => {
      const m = toMonitor(d.id, d.data() as Partial<Monitor>);
      return {
        id: m.id,
        name: m.name.slice(0, 100),
        host: safeHost(m.url),
        status: m.status,
        uptime24h: Number(Number(m.uptime24h).toFixed(2)),
        uptime30d: Number(Number(m.uptime30d).toFixed(2)),
        lastStatusCode: int(m.lastStatusCode),
        lastLatencyMs: int(m.lastLatencyMs),
        sslStatus: m.sslStatus,
        sslDaysRemaining: int(m.sslDaysRemaining),
        regionCount: Math.max(1, Math.min(BLUEPRINT_LIMITS.MAX_REGIONS_COUNT, m.regions.length)),
        lastCheckedAtMs: int(m.lastCheckedAtMs),
      };
    });
    const nowMs = Date.now();
    await Promise.all(
      toks.docs.map(async (t) => {
        const hash = String(t.get('tokenHash') || '');
        if (!BLUEPRINT_LIMITS.TOKEN_HASH_REGEX.test(hash)) return;
        try {
          await db.collection('scrape_feeds').doc(hash).update({
            workspaceTitle: title,
            monitors,
            updatedAtMs: nowMs,
            updatedAt: FieldValue.serverTimestamp(),
          });
        } catch {
          // feed deleted concurrently
        }
      })
    );
  } catch (err) {
    console.error('[runner] scrape feed sync failed', err);
  }
}

// ---------------------------------------------------------------------------
// Uptime check for one monitor
// ---------------------------------------------------------------------------

export interface MonitorRunResult {
  monitorId: string;
  ownerId?: string;
  status: CheckStatus | 'skipped';
  detail: string;
}

async function checkOneMonitor(
  db: Firestore,
  ref: DocumentReference,
  owners: OwnerCache,
  opts: { forceSsl?: boolean; force?: boolean }
): Promise<MonitorRunResult> {
  const nowMs = Date.now();
  const token = await acquireLock(db, ref.id, nowMs);
  if (!token) return { monitorId: ref.id, status: 'skipped', detail: 'locked by another worker' };

  try {
    // Re-read under the lock: the dashboard may have just checked it.
    const snap = await ref.get();
    if (!snap.exists) return { monitorId: ref.id, status: 'skipped', detail: 'deleted' };
    const monitor = toMonitor(snap.id, snap.data() as Partial<Monitor>);
    if (!opts.force && !isUptimeCheckDue(monitor, nowMs)) {
      return { monitorId: ref.id, status: 'skipped', detail: 'not due' };
    }

    const { integrations, maintenance, allowed } = await owners.get(monitor.ownerId);
    if (!allowed) return { monitorId: ref.id, status: 'skipped', detail: 'owner not in ALLOWED_EMAILS' };
    const regions: RegionCode[] = monitor.regions;
    const wantSsl = monitor.url.toLowerCase().startsWith('https://') && (opts.forceSsl || isSslCheckDue(monitor.sslLastCheckedAtMs, nowMs));

    const [round, ssl, recentSnap] = await Promise.all([
      runProbeRound({
        url: monitor.url,
        regions,
        timeoutMs: Math.min(Math.max(monitor.timeoutMs, 1000), 15000),
        keywordMode: monitor.keywordMode,
        keywordRule: monitor.keywordRule,
        simulatedDown: monitor.simulatedDown,
      }),
      wantSsl ? inspectSslCertificate(monitor.url, monitor.sslWarnDays) : Promise.resolve(null),
      ref.collection('checks').orderBy('checkedAtMs', 'desc').limit(99).get(),
    ]);

    const v = round.verdict;
    const checkedAtMs = round.roundStartedAtMs;
    const isRecoveryProbe = monitor.status === 'down';

    await ref.collection('checks').doc(genId('chk')).set({
      ownerId: monitor.ownerId,
      monitorId: monitor.id,
      status: v.status,
      httpCode: int(v.httpCode),
      latencyMs: Math.min(60_000, int(v.latencyMs)),
      checkedAtMs,
      error: v.error.slice(0, BLUEPRINT_LIMITS.MAX_CHECK_ERROR_LEN),
      isRecoveryProbe,
      regionsChecked: regions.join(',').slice(0, 200),
      regionDetail: formatRegionDetail(round.results),
      createdAt: FieldValue.serverTimestamp(),
    });

    const pool = [...recentSnap.docs.map((d) => String(d.get('status'))), v.status];
    const uptime = Number(((pool.filter((s) => s !== 'down').length / pool.length) * 100).toFixed(2));

    const activeMaintenance = getActiveMaintenanceForMonitor(monitor.id, maintenance, checkedAtMs);
    const maintenancePaused = Boolean(activeMaintenance?.suppressAlerts);
    const suppression = alertSuppression({
      nowMs: checkedAtMs,
      mutedUntilMs: monitor.mutedUntilMs,
      maintenance: activeMaintenance,
    });
    const alertsPaused = suppression !== null;
    const pausedMsg = `Scheduled maintenance in progress (${activeMaintenance?.title}). Monitoring alerts paused.`;

    let nextIncidentId = monitor.activeIncidentId;
    let publicMessage = activeMaintenance ? `Scheduled maintenance in progress: ${activeMaintenance.title}.` : '';
    const sendDown = (incId: string, cause: string) =>
      dispatchAlerts(db, { monitor, event: 'down', httpCode: v.httpCode, latencyMs: v.latencyMs, cause, incidentId: incId, integrations });

    if (v.status === 'down' && !monitor.activeIncidentId) {
      // UP/DEGRADED -> DOWN (quorum confirmed)
      const incId = genId('inc');
      const cause = (v.error || `HTTP ${v.httpCode} failure`).slice(0, 500);
      const decision = decideDownAlert({
        isNewIncident: true,
        startedAtMs: checkedAtMs,
        nowMs: checkedAtMs,
        alertDelaySec: monitor.alertDelaySec,
        suppression,
      });
      const summary =
        decision.action === 'send' ? await sendDown(incId, cause) : decision.action === 'hold' ? decision.summary : '';
      await db.collection('incidents').doc(incId).set({
        ownerId: monitor.ownerId,
        monitorId: monitor.id,
        monitorName: monitor.name,
        monitorUrl: monitor.url,
        status: 'down',
        cause,
        httpCode: int(v.httpCode),
        startedAtMs: checkedAtMs,
        resolvedAtMs: 0,
        durationSec: 0,
        retryCount: 1,
        notificationsSummary: (summary || 'No active channels').slice(0, 300),
        isPublic: monitor.isPublic,
        createdAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
      });
      nextIncidentId = incId;
      publicMessage = maintenancePaused ? pausedMsg : `Outage detected (${cause}). Auto-pinging every 30s until recovery.`;
    } else if (v.status === 'down' && monitor.activeIncidentId) {
      // Ongoing outage: count the retry, release a delayed/held alert once due
      const incRef = db.collection('incidents').doc(monitor.activeIncidentId);
      const inc = await incRef.get();
      if (inc.exists && inc.get('status') === 'down') {
        let summary = String(inc.get('notificationsSummary') || '');
        const decision = decideDownAlert({
          isNewIncident: false,
          currentSummary: summary,
          startedAtMs: int(inc.get('startedAtMs'), checkedAtMs),
          nowMs: checkedAtMs,
          alertDelaySec: monitor.alertDelaySec,
          suppression,
        });
        if (decision.action === 'send') {
          summary = (await sendDown(incRef.id, (v.error || String(inc.get('cause'))).slice(0, 500))) || summary;
        }
        await incRef.update({
          retryCount: int(inc.get('retryCount'), 1) + 1,
          cause: (v.error || String(inc.get('cause'))).slice(0, 500),
          httpCode: int(v.httpCode),
          notificationsSummary: summary.slice(0, 300),
          updatedAt: FieldValue.serverTimestamp(),
        });
      }
      publicMessage = maintenancePaused ? pausedMsg : `Outage ongoing (${v.error || 'Unreachable'}). Auto-pinging every 30s.`;
    } else if (v.status !== 'down' && monitor.activeIncidentId) {
      // DOWN -> UP/DEGRADED (recovery)
      const incId = monitor.activeIncidentId;
      const incRef = db.collection('incidents').doc(incId);
      const inc = await incRef.get();
      if (inc.exists && inc.get('status') === 'down') {
        const startedAtMs = int(inc.get('startedAtMs'), checkedAtMs);
        const resolvedAtMs = Math.max(checkedAtMs, startedAtMs);
        const durationSec = Math.max(1, Math.round((resolvedAtMs - startedAtMs) / 1000));
        const existing = String(inc.get('notificationsSummary') || '');
        let combined: string;
        if (!downAlertWasSent(existing)) {
          combined = describeRecoveryWithoutAlert(existing, durationSec);
        } else if (alertsPaused) {
          combined = `${existing} | Recovery: ${suppression}`;
        } else {
          const recovery = await dispatchAlerts(db, {
            monitor,
            event: 'recovery',
            httpCode: v.httpCode,
            latencyMs: v.latencyMs,
            cause: `Recovered in ${durationSec}s (HTTP ${v.httpCode})`,
            incidentId: incId,
            integrations,
          });
          combined = `${existing} | Recovery: ${recovery}`;
        }
        await incRef.update({
          status: 'resolved',
          resolvedAtMs,
          durationSec,
          retryCount: int(inc.get('retryCount'), 1) + 1,
          notificationsSummary: combined.slice(0, 300),
          updatedAt: FieldValue.serverTimestamp(),
        });
      }
      nextIncidentId = '';
    } else if (v.status === 'degraded' && monitor.status === 'up' && !alertsPaused) {
      await dispatchAlerts(db, {
        monitor,
        event: 'degraded',
        httpCode: v.httpCode,
        latencyMs: v.latencyMs,
        cause: v.error,
        incidentId: '',
        integrations,
      });
    }

    let sslFields = currentSslFields(monitor);
    if (ssl) {
      sslFields = (
        await applySslScan(db, monitor, ssl, checkedAtMs, {
          integrations,
          alertsPaused,
          httpCode: v.httpCode,
          latencyMs: v.latencyMs,
        })
      ).fields;
    }

    await ref.update({
      status: v.status,
      lastStatusCode: int(v.httpCode),
      lastLatencyMs: Math.min(60_000, int(v.latencyMs)),
      lastError: v.error.slice(0, BLUEPRINT_LIMITS.MAX_ERROR_LEN),
      uptime24h: uptime,
      uptime30d: uptime,
      activeIncidentId: nextIncidentId,
      lastCheckedAtMs: checkedAtMs,
      regions,
      regionSummary: formatRegionSummary(round.results),
      ...sslFields,
      updatedAt: FieldValue.serverTimestamp(),
    });

    await db
      .collection('public_status')
      .doc(monitor.id)
      .set(
        {
          ownerId: monitor.ownerId,
          displayName: monitor.name,
          displayHost: safeHost(monitor.url),
          status: v.status,
          uptime30d: uptime,
          lastLatencyMs: Math.min(60_000, int(v.latencyMs)),
          lastCheckedAtMs: checkedAtMs,
          activeIncidentMessage: publicMessage.slice(0, 300),
          sslStatus: sslFields.sslStatus,
          sslDaysRemaining: sslFields.sslDaysRemaining,
          regionCount: regions.length,
          isPublic: monitor.isPublic,
          updatedAt: FieldValue.serverTimestamp(),
        },
        { merge: true }
      );

    return { monitorId: monitor.id, ownerId: monitor.ownerId, status: v.status, detail: v.error || `HTTP ${v.httpCode}` };
  } finally {
    await releaseLock(db, ref.id, token);
  }
}

/** Admin-only doc the dashboard reads (via /api/system/status) to prove the scheduler is alive. */
async function writeHeartbeat(db: Firestore, fields: Record<string, unknown>) {
  try {
    await db.collection('system').doc('scheduler').set(fields, { merge: true });
  } catch (err) {
    console.error('[runner] heartbeat write failed', err);
  }
}

/** Optional dead-man's switch (e.g. healthchecks.io): you get alerted if PulseGuard itself stops. */
async function pingDeadMansSwitch(url: string | undefined, failed: boolean) {
  const target = (url || '').trim();
  if (!/^https:\/\//.test(target)) return;
  try {
    await fetch(failed ? `${target.replace(/\/+$/, '')}/fail` : target, { method: 'GET', cache: 'no-store', signal: AbortSignal.timeout(5000) });
  } catch {
    // best effort
  }
}

async function pruneOldChecks(db: Firestore, ref: DocumentReference, nowMs: number): Promise<number> {
  const cutoff = nowMs - CHECK_RETENTION_DAYS * 86_400_000;
  const old = await ref.collection('checks').where('checkedAtMs', '<', cutoff).orderBy('checkedAtMs', 'asc').limit(PRUNE_BATCH).get();
  if (old.empty) return 0;
  const batch = db.batch();
  old.docs.forEach((d) => batch.delete(d.ref));
  await batch.commit();
  return old.size;
}

async function runPool<T>(items: T[], concurrency: number, deadlineMs: number, fn: (t: T) => Promise<void>) {
  let i = 0;
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (i < items.length && Date.now() < deadlineMs) {
      const item = items[i++];
      await fn(item);
    }
  });
  await Promise.all(workers);
}

/**
 * Run every monitor whose interval has elapsed. Called by /api/cron/tick, ideally
 * once a minute. Monitors in an outage are re-probed every 30s, so a 1-minute
 * cron re-checks them each minute.
 */
export async function runDueChecks(opts: { budgetMs?: number; monitorId?: string; forceSsl?: boolean } = {}) {
  const db = adminDb();
  const start = Date.now();
  const deadline = start + (opts.budgetMs ?? 45_000);
  const owners = new OwnerCache(db);

  let refs: DocumentReference[];
  if (opts.monitorId) {
    refs = [db.collection('monitors').doc(opts.monitorId)];
  } else {
    const snap = await db.collection('monitors').get();
    refs = snap.docs
      .map((d) => ({ ref: d.ref, m: toMonitor(d.id, d.data() as Partial<Monitor>) }))
      .filter(({ m }) => isUptimeCheckDue(m, start))
      // Outages first, then most overdue.
      .sort((a, b) => Number(b.m.status === 'down') - Number(a.m.status === 'down') || a.m.lastCheckedAtMs - b.m.lastCheckedAtMs)
      .map(({ ref }) => ref);
  }

  const results: MonitorRunResult[] = [];
  const touchedOwners = new Set<string>();
  await runPool(refs, DEFAULT_CONCURRENCY, deadline, async (ref) => {
    try {
      const r = await checkOneMonitor(db, ref, owners, { forceSsl: opts.forceSsl, force: Boolean(opts.monitorId) });
      results.push(r);
      if (r.status !== 'skipped' && r.ownerId) touchedOwners.add(r.ownerId);
    } catch (err) {
      console.error('[runner] check failed', ref.id, err);
      results.push({ monitorId: ref.id, status: 'skipped', detail: err instanceof Error ? err.message : 'error' });
    }
  });

  await Promise.all([...touchedOwners].map((o) => syncScrapeFeeds(db, o)));
  const errors = results.filter((r) => r.status === 'skipped' && r.detail !== 'not due' && r.detail !== 'locked by another worker' && r.detail !== 'owner not in ALLOWED_EMAILS' && r.detail !== 'deleted').length;
  if (!opts.monitorId) {
    await writeHeartbeat(db, {
      lastTickAtMs: start,
      lastTickDurationMs: Date.now() - start,
      lastTickDue: refs.length,
      lastTickRan: results.filter((r) => r.status !== 'skipped').length,
      lastTickErrors: errors,
      lastTickDown: results.filter((r) => r.status === 'down').length,
    });
    await pingDeadMansSwitch(process.env.HEARTBEAT_URL, errors > 0 && errors === refs.length);
  }
  return {
    due: refs.length,
    ran: results.filter((r) => r.status !== 'skipped').length,
    remaining: Math.max(0, refs.length - results.length),
    ms: Date.now() - start,
    results,
  };
}

/**
 * Daily SSL sweep: inspect every HTTPS monitor's certificate (validity, issuer,
 * expiry) at least once every 24h and send the 30/15/7-day and expired alerts.
 * Independent of uptime checks so it runs even for paused or rarely-checked monitors.
 */
export async function runDailySslSweep(opts: { budgetMs?: number; force?: boolean } = {}) {
  const db = adminDb();
  const start = Date.now();
  const deadline = start + (opts.budgetMs ?? 50_000);
  const owners = new OwnerCache(db);
  const snap = await db.collection('monitors').get();
  const due = snap.docs
    .map((d) => ({ ref: d.ref, m: toMonitor(d.id, d.data() as Partial<Monitor>) }))
    .filter(({ m }) => m.url.toLowerCase().startsWith('https://'))
    .filter(({ m }) => opts.force || isSslCheckDue(m.sslLastCheckedAtMs, start + SSL_SWEEP_GRACE_MS))
    .sort((a, b) => a.m.sslLastCheckedAtMs - b.m.sslLastCheckedAtMs);

  const results: Array<{ monitorId: string; sslStatus: string; daysRemaining: number; alerted: boolean }> = [];
  const touchedOwners = new Set<string>();

  await runPool(due, DEFAULT_CONCURRENCY, deadline, async ({ ref, m }) => {
    try {
      const scannedAtMs = Date.now();
      const { integrations, maintenance, allowed } = await owners.get(m.ownerId);
      if (!allowed) return;
      const ssl = await inspectSslCertificate(m.url, m.sslWarnDays);
      const alertsPaused =
        alertSuppression({
          nowMs: scannedAtMs,
          mutedUntilMs: m.mutedUntilMs,
          maintenance: getActiveMaintenanceForMonitor(m.id, maintenance, scannedAtMs),
        }) !== null;
      const { fields, alerted } = await applySslScan(db, m, ssl, scannedAtMs, {
        integrations,
        alertsPaused,
        httpCode: int(m.lastStatusCode),
        latencyMs: int(m.lastLatencyMs),
      });
      await ref.update({ ...fields, updatedAt: FieldValue.serverTimestamp() });
      await db
        .collection('public_status')
        .doc(m.id)
        .update({ sslStatus: fields.sslStatus, sslDaysRemaining: fields.sslDaysRemaining, updatedAt: FieldValue.serverTimestamp() })
        .catch(() => undefined);
      touchedOwners.add(m.ownerId);
      results.push({ monitorId: m.id, sslStatus: fields.sslStatus, daysRemaining: fields.sslDaysRemaining, alerted });
    } catch (err) {
      console.error('[runner] ssl scan failed', m.id, err);
    }
  });

  await Promise.all([...touchedOwners].map((o) => syncScrapeFeeds(db, o)));

  // Retention: delete checks older than CHECK_RETENTION_DAYS (a batch per monitor per day).
  let pruned = 0;
  await runPool(snap.docs, DEFAULT_CONCURRENCY, deadline, async (d) => {
    try {
      pruned += await pruneOldChecks(db, d.ref, start);
    } catch (err) {
      console.error('[runner] prune failed', d.id, err);
    }
  });

  await writeHeartbeat(db, {
    lastSslSweepAtMs: start,
    lastSslScanned: results.length,
    lastSslAlerts: results.filter((r) => r.alerted).length,
    lastPrunedChecks: pruned,
  });
  return { pruned, due: due.length, scanned: results.length, alertsSent: results.filter((r) => r.alerted).length, ms: Date.now() - start, results };
}
