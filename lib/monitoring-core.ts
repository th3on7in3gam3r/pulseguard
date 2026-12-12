// Pure, isomorphic monitoring rules shared by the browser, the check API and the
// server-side scheduler. No I/O here — everything is unit-testable.

import {
  DEFAULT_REGIONS,
  GLOBAL_REGIONS,
  MIN_CONFIRM_REGIONS,
  SSL_ALERT_MILESTONES,
  type MaintenanceWindow,
  type QuorumVerdict,
  type RegionCode,
  type RegionProbeResult,
  type SslAlertMilestone,
  type SslStatus,
} from '@/lib/types';

const VALID_REGIONS = new Set<RegionCode>(GLOBAL_REGIONS.map((r) => r.code));
const MAX_REGIONS = GLOBAL_REGIONS.length;

/**
 * Normalise a monitor's region list: valid codes only, no duplicates, and padded
 * with defaults so there are always at least MIN_CONFIRM_REGIONS regions —
 * otherwise an outage could never be confirmed.
 */
export function ensureMinRegions(input: readonly string[] | undefined | null): RegionCode[] {
  const out: RegionCode[] = [];
  for (const r of input ?? []) {
    if (VALID_REGIONS.has(r as RegionCode) && !out.includes(r as RegionCode)) {
      out.push(r as RegionCode);
    }
  }
  const fillers: RegionCode[] = [...DEFAULT_REGIONS, ...GLOBAL_REGIONS.map((g) => g.code)];
  for (const r of fillers) {
    if (out.length >= MIN_CONFIRM_REGIONS) break;
    if (!out.includes(r)) out.push(r);
  }
  return out.slice(0, MAX_REGIONS);
}

/**
 * How long a probe round may take and still count as "simultaneous". Each region
 * may retry once, so allow two full timeouts plus network slack.
 */
export function simultaneityWindowMs(timeoutMs: number): number {
  return timeoutMs * 2 + 5_000;
}

/**
 * Decide the overall status of one probe round.
 *
 *  - DOWN only when >= quorum distinct regions failed inside the same time window.
 *  - 1..quorum-1 failing regions => DEGRADED ("unconfirmed regional failure").
 *  - Regions whose agent was unreachable/misrouted/late are inconclusive: they
 *    neither confirm nor refute an outage.
 */
export function evaluateRegionQuorum(
  results: RegionProbeResult[],
  opts: { roundStartedAtMs: number; windowMs: number; quorum?: number }
): QuorumVerdict {
  const quorum = Math.max(1, opts.quorum ?? MIN_CONFIRM_REGIONS);
  const deadline = opts.roundStartedAtMs + opts.windowMs;

  const usable: RegionProbeResult[] = [];
  const inconclusive: RegionCode[] = [];
  const seen = new Set<RegionCode>();

  for (const r of results) {
    if (seen.has(r.region)) continue; // one vote per region
    seen.add(r.region);
    const late = typeof r.finishedAtMs === 'number' && r.finishedAtMs > deadline;
    if (r.inconclusive || late) {
      inconclusive.push(r.region);
    } else {
      usable.push(r);
    }
  }

  const down = usable.filter((r) => r.status === 'down');
  const degraded = usable.filter((r) => r.status === 'degraded');
  const healthy = usable.filter((r) => r.status !== 'down');
  const coverageOk = usable.length >= quorum;

  const latencies = usable.filter((r) => r.status !== 'down' && r.latencyMs > 0).map((r) => r.latencyMs);
  const fallbackLatencies = usable.filter((r) => r.latencyMs > 0).map((r) => r.latencyMs);
  const pool = latencies.length ? latencies : fallbackLatencies;
  const latencyMs = pool.length ? Math.round(pool.reduce((a, b) => a + b, 0) / pool.length) : 0;

  const base = {
    quorum,
    latencyMs,
    confirmedDownRegions: [] as RegionCode[],
    healthyRegions: healthy.map((r) => r.region),
    inconclusiveRegions: inconclusive,
    coverageOk,
  };

  const coverageNote =
    inconclusive.length > 0 ? ` · ${inconclusive.length} region(s) inconclusive (${inconclusive.join(', ')})` : '';

  if (down.length >= quorum) {
    return {
      ...base,
      status: 'down',
      httpCode: down[0].httpCode,
      confirmedDownRegions: down.map((r) => r.region),
      error: `Confirmed down from ${down.length} regions simultaneously (${down
        .map((r) => r.region)
        .join(', ')}): ${down[0].error || `HTTP ${down[0].httpCode}`}`.slice(0, 300),
    };
  }

  if (down.length > 0) {
    return {
      ...base,
      status: 'degraded',
      httpCode: healthy[0]?.httpCode ?? down[0].httpCode,
      error: `Unconfirmed: ${down.length}/${usable.length} region(s) failing (${down
        .map((r) => `${r.region}: ${r.error || r.httpCode}`)
        .join('; ')}) — ${quorum} needed to confirm downtime${coverageNote}`.slice(0, 300),
    };
  }

  if (usable.length === 0) {
    return {
      ...base,
      status: 'degraded',
      httpCode: 0,
      error: `No region produced a usable result${coverageNote}`.slice(0, 300),
    };
  }

  if (degraded.length > 0) {
    return {
      ...base,
      status: 'degraded',
      httpCode: healthy[0].httpCode,
      error: `${degraded[0].error || 'Elevated latency'} (${degraded[0].region})${coverageNote}`.slice(0, 300),
    };
  }

  return {
    ...base,
    status: 'up',
    httpCode: healthy[0].httpCode,
    error: coverageOk ? '' : `Only ${usable.length} region(s) reporting; ${quorum} needed to confirm downtime${coverageNote}`.slice(0, 300),
  };
}

/** One-line per-region summary stored on the monitor (`regionSummary`, max 300 chars). */
export function formatRegionSummary(results: RegionProbeResult[]): string {
  return results
    .map((r) => {
      const tag = r.source === 'local' ? ' [local]' : '';
      if (r.inconclusive) return `${r.region}: N/A${tag}`;
      if (r.status === 'down') return `${r.region}: DOWN${r.httpCode ? ` ${r.httpCode}` : ''}${tag}`;
      return `${r.region}: ${r.httpCode} (${r.latencyMs}ms)${tag}`;
    })
    .join(' · ')
    .slice(0, 300);
}

/** Compact per-region detail stored on each check document (`regionDetail`, max 500 chars). */
export function formatRegionDetail(results: RegionProbeResult[]): string {
  return results
    .map((r) => `${r.region}:${r.inconclusive ? 'n/a' : r.status === 'down' ? 'down' : r.httpCode}:${r.latencyMs}ms:${r.source ?? 'local'}`)
    .join(' | ')
    .slice(0, 500);
}

// ---------------------------------------------------------------------------
// SSL
// ---------------------------------------------------------------------------

export const SSL_CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000;

/** Alert milestone for a certificate: 30, 15, 7 days out, -1 = expired/invalid, 0 = nothing due. */
export function computeSslMilestone(sslStatus: SslStatus, daysRemaining: number): SslAlertMilestone {
  if (sslStatus === 'expired' || sslStatus === 'invalid') return -1;
  if (sslStatus === 'not_https' || sslStatus === 'unknown') return 0;
  // Last <24h of a still-valid cert is covered by the 7-day alert; "expired" means actually expired.
  if (daysRemaining < 0) return -1;
  for (const m of [...SSL_ALERT_MILESTONES].sort((a, b) => a - b)) {
    if (daysRemaining <= m) return m;
  }
  return 0;
}

export function isSslCheckDue(lastCheckedAtMs: number | undefined, nowMs: number): boolean {
  return !lastCheckedAtMs || nowMs - lastCheckedAtMs >= SSL_CHECK_INTERVAL_MS;
}

/**
 * Should an SSL alert be sent for this scan? Each milestone fires once per
 * certificate lifetime; a renewal (milestone back to 0) re-arms them.
 * `unknown` scans (timeouts) never change alert state.
 */
export function decideSslAlert(
  previousMilestone: SslAlertMilestone,
  current: { sslStatus: SslStatus; milestone: SslAlertMilestone }
): { sendAlert: boolean; nextMilestone: SslAlertMilestone } {
  if (current.sslStatus === 'unknown') {
    return { sendAlert: false, nextMilestone: previousMilestone };
  }
  const m = current.milestone;
  if (m === 0) return { sendAlert: false, nextMilestone: 0 };
  if (m === -1) return { sendAlert: previousMilestone !== -1, nextMilestone: -1 };
  // prev -1 -> positive milestone means a replacement cert that is already close to expiry.
  const isNew = previousMilestone <= 0 || m < previousMilestone;
  return isNew ? { sendAlert: true, nextMilestone: m } : { sendAlert: false, nextMilestone: previousMilestone };
}

export function describeSslAlert(params: {
  milestone: SslAlertMilestone;
  daysRemaining: number;
  expiresAtMs: number;
  issuer: string;
  error: string;
}): string {
  const exp = params.expiresAtMs > 0 ? new Date(params.expiresAtMs).toISOString().slice(0, 10) : 'unknown date';
  const head =
    params.milestone === -1
      ? `SSL certificate expired or invalid (expiry ${exp})`
      : `${params.milestone}-day SSL warning: certificate expires in ${params.daysRemaining} day${
          params.daysRemaining === 1 ? '' : 's'
        } on ${exp}`;
  const issuer = params.issuer ? ` · issuer ${params.issuer}` : '';
  const err = params.error ? ` · ${params.error}` : '';
  return `${head}${issuer}${err}`.slice(0, 300);
}

// ---------------------------------------------------------------------------
// Maintenance windows
// ---------------------------------------------------------------------------

export function isWindowActiveAt(win: MaintenanceWindow, nowMs: number): boolean {
  if (win.status === 'completed' || win.status === 'cancelled') return false;
  return nowMs >= win.startsAtMs && nowMs <= win.endsAtMs;
}

export function getActiveMaintenanceForMonitor(
  monitorId: string,
  windows: MaintenanceWindow[],
  nowMs: number
): MaintenanceWindow | null {
  return (
    windows.find(
      (w) => isWindowActiveAt(w, nowMs) && (w.monitorIds.length === 0 || w.monitorIds.includes(monitorId))
    ) ?? null
  );
}

// ---------------------------------------------------------------------------
// Alert control: mute, maintenance, delayed down alerts, severity
// ---------------------------------------------------------------------------

/** "Muted until I unmute" is stored as a far-future timestamp (2100-01-01). */
export const MUTE_FOREVER_MS = 4_102_444_800_000;
export const MAX_ALERT_DELAY_SEC = 3600;
export const ALERT_DELAY_OPTIONS_SEC = [0, 60, 120, 300, 600, 900, 1800] as const;
export const MUTE_OPTIONS: ReadonlyArray<{ label: string; ms: number | 'forever' }> = [
  { label: '1 hour', ms: 60 * 60_000 },
  { label: '8 hours', ms: 8 * 60 * 60_000 },
  { label: '24 hours', ms: 24 * 60 * 60_000 },
  { label: '1 week', ms: 7 * 24 * 60 * 60_000 },
  { label: 'Until I unmute', ms: 'forever' },
];

export type AlertSeverity = 'critical' | 'warning' | 'info';
export const EVENT_SEVERITY: Record<
  'down' | 'degraded' | 'ssl_expiry' | 'recovery' | 'test' | 'unknown_device' | 'agent_offline',
  AlertSeverity
> = {
  down: 'critical',
  unknown_device: 'warning',
  agent_offline: 'warning',
  ssl_expiry: 'warning',
  degraded: 'warning',
  recovery: 'info',
  test: 'info',
};

export const ALERT_PENDING_PREFIX = 'Alert pending';

export function isMonitorMuted(mutedUntilMs: number | undefined, nowMs: number): boolean {
  return (mutedUntilMs ?? 0) > nowMs;
}

function fmtUtc(ms: number) {
  return `${new Date(ms).toISOString().slice(0, 16).replace('T', ' ')} UTC`;
}

export function describeMute(mutedUntilMs: number): string {
  return mutedUntilMs >= MUTE_FOREVER_MS ? 'Muted (until unmuted)' : `Muted until ${fmtUtc(mutedUntilMs)}`;
}

export function formatDelay(sec: number): string {
  if (sec <= 0) return 'immediately';
  return sec % 60 === 0 ? `${sec / 60} min` : `${sec}s`;
}

/** Why alerts for this monitor are held right now, or null if they may be sent. */
export function alertSuppression(params: {
  nowMs: number;
  mutedUntilMs?: number;
  maintenance?: { title: string; suppressAlerts: boolean } | null;
}): string | null {
  if (params.maintenance?.suppressAlerts) return `Alerts paused (${params.maintenance.title || 'Maintenance'})`;
  if (isMonitorMuted(params.mutedUntilMs, params.nowMs)) return describeMute(params.mutedUntilMs!);
  return null;
}

export function pendingAlertSummary(delaySec: number): string {
  return `${ALERT_PENDING_PREFIX}: sends if still down after ${formatDelay(delaySec)}`;
}

export function isAlertPending(summary: string | undefined): boolean {
  return String(summary ?? '').startsWith(ALERT_PENDING_PREFIX);
}

/** A recovery alert is only worth sending if someone was told about the outage. */
export function downAlertWasSent(summary: string | undefined): boolean {
  const s = String(summary ?? '');
  return !(isAlertPending(s) || s.startsWith('Alerts paused') || s.startsWith('Muted') || s.startsWith('No active channels') || s === '');
}

export function isAlertDelayElapsed(startedAtMs: number, nowMs: number, delaySec: number): boolean {
  return nowMs - startedAtMs >= Math.max(0, delaySec) * 1000;
}

export type DownAlertDecision =
  | { action: 'send' }
  | { action: 'hold'; summary: string }
  | { action: 'none' };

/**
 * What to do about the DOWN alert on this probe round.
 *  - New incident: send now, hold as pending (delay), or record why it was suppressed.
 *  - Ongoing incident still pending: send once the delay has elapsed and nothing suppresses it.
 */
export function decideDownAlert(params: {
  isNewIncident: boolean;
  currentSummary?: string;
  startedAtMs: number;
  nowMs: number;
  alertDelaySec: number;
  suppression: string | null;
}): DownAlertDecision {
  const delay = Math.min(Math.max(0, params.alertDelaySec || 0), MAX_ALERT_DELAY_SEC);
  if (params.isNewIncident) {
    if (params.suppression) return { action: 'hold', summary: params.suppression };
    if (delay > 0 && !isAlertDelayElapsed(params.startedAtMs, params.nowMs, delay)) {
      return { action: 'hold', summary: pendingAlertSummary(delay) };
    }
    return { action: 'send' };
  }
  const s = params.currentSummary ?? '';
  const heldBefore = isAlertPending(s) || s.startsWith('Alerts paused') || s.startsWith('Muted');
  if (!heldBefore) return { action: 'none' };
  if (params.suppression) return { action: 'none' };
  if (isAlertDelayElapsed(params.startedAtMs, params.nowMs, delay)) return { action: 'send' };
  return { action: 'none' };
}

export function describeRecoveryWithoutAlert(summary: string, durationSec: number): string {
  if (isAlertPending(summary)) return `Recovered after ${durationSec}s, within alert delay — no alerts sent`;
  return `${summary} · recovered after ${durationSec}s`.slice(0, 300);
}
