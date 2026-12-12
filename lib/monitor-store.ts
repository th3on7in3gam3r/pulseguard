'use client';

import {
  collection,
  doc,
  setDoc,
  updateDoc,
  deleteDoc,
  getDoc,
  getDocs,
  query,
  where,
  limit,
  limitToLast,
  orderBy,
  documentId,
  serverTimestamp,
} from 'firebase/firestore';
import { db, auth, handleFirestoreError, OperationType } from '@/lib/firebase';
import {
  BLUEPRINT_LIMITS,
  DEFAULT_STATUS_COLORS,
  type AlertEventType,
  type AlertLogEvent,
  type ApiToken,
  type CheckStatus,
  type Integration,
  type IntegrationType,
  type KeywordValidationMode,
  type MaintenanceStatus,
  type MaintenanceWindow,
  type Monitor,
  type MonitorCheck,
  type MonitorStatus,
  type RegionCode,
  type RegionProbeResult,
  type ScrapeMonitorMetric,
  type SslAlertMilestone,
  type SslStatus,
} from '@/lib/types';
import {
  MAX_ALERT_DELAY_SEC,
  alertSuppression,
  decideDownAlert,
  describeRecoveryWithoutAlert,
  downAlertWasSent,
  decideSslAlert,
  getActiveMaintenanceForMonitor,
  isWindowActiveAt,
  describeSslAlert,
  ensureMinRegions,
  formatRegionDetail,
  formatRegionSummary,
  isSslCheckDue,
} from '@/lib/monitoring-core';

function generateId(prefix: string): string {
  const random =
    typeof crypto !== 'undefined' && crypto.randomUUID
      ? crypto.randomUUID().replace(/-/g, '').slice(0, 14)
      : Math.random().toString(36).slice(2, 12);
  return `${prefix}_${Date.now().toString(36)}_${random}`.slice(0, BLUEPRINT_LIMITS.MAX_ID_LEN);
}

function safeHost(url: string): string {
  try {
    return new URL(url).hostname.slice(0, 200) || 'service';
  } catch {
    return 'service';
  }
}

export function normalizeMonitor(id: string, raw: Partial<Monitor>): Monitor {
  return {
    id,
    ownerId: raw.ownerId ?? '',
    name: raw.name ?? 'Monitor',
    url: raw.url ?? 'https://example.com',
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
    sslWarnDays: typeof raw.sslWarnDays === 'number' ? raw.sslWarnDays : 30,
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

export function validateMonitorInput(name: string, url: string): string | null {
  const trimmedName = name.trim();
  const trimmedUrl = url.trim();
  if (trimmedName.length < 1 || trimmedName.length > BLUEPRINT_LIMITS.MAX_NAME_LEN) {
    return 'Monitor name must be between 1 and 100 characters.';
  }
  if (
    trimmedUrl.length < 8 ||
    trimmedUrl.length > BLUEPRINT_LIMITS.MAX_URL_LEN ||
    !BLUEPRINT_LIMITS.URL_REGEX.test(trimmedUrl)
  ) {
    return 'URL must start with http:// or https:// and be under 500 characters.';
  }
  try {
    new URL(trimmedUrl);
  } catch {
    return 'Please enter a valid URL.';
  }
  return null;
}

export async function createMonitor(params: {
  ownerId: string;
  name: string;
  url: string;
  normalIntervalSec: number;
  timeoutMs: number;
  isPublic: boolean;
  regions: RegionCode[];
  sslWarnDays: number;
  keywordMode?: KeywordValidationMode;
  keywordRule?: string;
  alertDelaySec?: number;
}): Promise<Monitor> {
  const monitorId = generateId('mon');
  const nowMs = Date.now();
  const cleanName = params.name.trim().slice(0, BLUEPRINT_LIMITS.MAX_NAME_LEN);
  const cleanUrl = params.url.trim().slice(0, BLUEPRINT_LIMITS.MAX_URL_LEN);
  const normalIntervalSec = Math.min(Math.max(Math.round(params.normalIntervalSec), 30), 3600);
  const timeoutMs = Math.min(Math.max(Math.round(params.timeoutMs), 1000), 30000);
  const regions: RegionCode[] = ensureMinRegions(params.regions);
  const sslWarnDays = Math.min(Math.max(Math.round(params.sslWarnDays), 1), 90);
  const keywordMode: KeywordValidationMode =
    params.keywordMode === 'substring' || params.keywordMode === 'json_key'
      ? params.keywordMode
      : 'none';
  const keywordRule =
    keywordMode === 'none'
      ? ''
      : (params.keywordRule ?? '').trim().slice(0, BLUEPRINT_LIMITS.MAX_KEYWORD_RULE_LEN);
  const isHttps = cleanUrl.toLowerCase().startsWith('https://');

  const monitorDoc = {
    ownerId: params.ownerId,
    name: cleanName,
    url: cleanUrl,
    status: 'up' as MonitorStatus,
    normalIntervalSec,
    downRetrySec: 30,
    timeoutMs,
    lastStatusCode: 0,
    lastLatencyMs: 0,
    lastError: '',
    uptime24h: 100,
    uptime30d: 100,
    isPublic: params.isPublic,
    simulatedDown: false,
    activeIncidentId: '',
    lastCheckedAtMs: nowMs,
    regions,
    regionSummary: '',
    sslWarnDays,
    sslStatus: (isHttps ? 'unknown' : 'not_https') as SslStatus,
    sslExpiresAtMs: 0,
    sslDaysRemaining: 0,
    sslIssuer: '',
    sslSubject: safeHost(cleanUrl),
    sslError: '',
    sslLastAlertedAtMs: 0,
    sslLastCheckedAtMs: 0,
    sslLastAlertMilestone: 0 as SslAlertMilestone,
    keywordMode,
    keywordRule,
    // Optional fields are only written when used, so creating monitors keeps working
    // even before the updated firestore.rules are deployed.
    ...(clampDelay(params.alertDelaySec) > 0 ? { alertDelaySec: clampDelay(params.alertDelaySec) } : {}),
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };

  try {
    await setDoc(doc(db, 'monitors', monitorId), monitorDoc);
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `monitors/${monitorId}`);
  }

  try {
    await setDoc(doc(db, 'public_status', monitorId), {
      ownerId: params.ownerId,
      displayName: cleanName,
      displayHost: safeHost(cleanUrl),
      status: 'up',
      uptime30d: 100,
      lastLatencyMs: 0,
      lastCheckedAtMs: nowMs,
      activeIncidentMessage: '',
      sslStatus: isHttps ? 'unknown' : 'not_https',
      sslDaysRemaining: 0,
      regionCount: regions.length,
      isPublic: params.isPublic,
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `public_status/${monitorId}`);
  }

  const createdMonitor: Monitor = { id: monitorId, mutedUntilMs: 0, alertDelaySec: 0, ...monitorDoc };
  void syncScrapeFeedsForOwner(params.ownerId);
  return createdMonitor;
}

export async function updateMonitorSettings(
  monitor: Monitor,
  updates: {
    name: string;
    url: string;
    normalIntervalSec: number;
    timeoutMs: number;
    isPublic: boolean;
    regions: RegionCode[];
    sslWarnDays: number;
    keywordMode?: KeywordValidationMode;
    keywordRule?: string;
    alertDelaySec?: number;
    status?: MonitorStatus;
  }
) {
  const cleanName = updates.name.trim().slice(0, BLUEPRINT_LIMITS.MAX_NAME_LEN);
  const cleanUrl = updates.url.trim().slice(0, BLUEPRINT_LIMITS.MAX_URL_LEN);
  const normalIntervalSec = Math.min(Math.max(Math.round(updates.normalIntervalSec), 30), 3600);
  const timeoutMs = Math.min(Math.max(Math.round(updates.timeoutMs), 1000), 30000);
  const regions: RegionCode[] = ensureMinRegions(updates.regions);
  const sslWarnDays = Math.min(Math.max(Math.round(updates.sslWarnDays), 1), 90);
  const keywordMode: KeywordValidationMode =
    updates.keywordMode === 'substring' || updates.keywordMode === 'json_key'
      ? updates.keywordMode
      : 'none';
  const keywordRule =
    keywordMode === 'none'
      ? ''
      : (updates.keywordRule ?? '').trim().slice(0, BLUEPRINT_LIMITS.MAX_KEYWORD_RULE_LEN);
  const nextStatus = updates.status ?? monitor.status;

  try {
    await updateDoc(doc(db, 'monitors', monitor.id), {
      name: cleanName,
      url: cleanUrl,
      normalIntervalSec,
      downRetrySec: 30,
      timeoutMs,
      isPublic: updates.isPublic,
      status: nextStatus,
      regions,
      sslWarnDays,
      keywordMode,
      keywordRule,
      ...(clampDelay(updates.alertDelaySec ?? monitor.alertDelaySec) !== (monitor.alertDelaySec ?? 0)
        ? { alertDelaySec: clampDelay(updates.alertDelaySec ?? monitor.alertDelaySec) }
        : {}),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `monitors/${monitor.id}`);
  }

  try {
    await setDoc(
      doc(db, 'public_status', monitor.id),
      {
        ownerId: monitor.ownerId,
        displayName: cleanName,
        displayHost: safeHost(cleanUrl),
        status: nextStatus,
        uptime30d: monitor.uptime30d,
        lastLatencyMs: monitor.lastLatencyMs,
        lastCheckedAtMs: monitor.lastCheckedAtMs,
        activeIncidentMessage:
          nextStatus === 'down'
            ? (monitor.lastError || 'Service disruption detected. Probing every 30s.').slice(0, 300)
            : '',
        sslStatus: monitor.sslStatus,
        sslDaysRemaining: monitor.sslDaysRemaining,
        regionCount: regions.length,
        isPublic: updates.isPublic,
        updatedAt: serverTimestamp(),
      },
      { merge: true }
    );
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `public_status/${monitor.id}`);
  }

  void syncScrapeFeedsForOwner(monitor.ownerId);
}

function clampDelay(sec: number | undefined): number {
  return Math.min(Math.max(Math.round(Number(sec) || 0), 0), MAX_ALERT_DELAY_SEC);
}

/** Mute alerts for a monitor until `untilMs` (0 = unmute). Checks and incidents continue. */
export async function setMonitorMute(monitor: Monitor, untilMs: number) {
  try {
    await updateDoc(doc(db, 'monitors', monitor.id), {
      mutedUntilMs: Math.max(0, Math.round(untilMs)),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `monitors/${monitor.id}`);
  }
}

/** Pause or resume all checking for a monitor. */
export async function setMonitorPaused(monitor: Monitor, paused: boolean) {
  try {
    await updateDoc(doc(db, 'monitors', monitor.id), {
      status: paused ? 'paused' : 'up',
      updatedAt: serverTimestamp(),
    });
    await setDoc(
      doc(db, 'public_status', monitor.id),
      { status: paused ? 'paused' : 'up', updatedAt: serverTimestamp() },
      { merge: true }
    ).catch(() => undefined);
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `monitors/${monitor.id}`);
  }
}

export async function toggleSimulateOutage(monitor: Monitor, simulatedDown: boolean) {
  try {
    await updateDoc(doc(db, 'monitors', monitor.id), {
      simulatedDown,
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `monitors/${monitor.id}`);
  }
}

export async function removeMonitor(monitorId: string, ownerId?: string) {
  try {
    await deleteDoc(doc(db, 'public_status', monitorId));
  } catch {
    // Ignore if public_status projection was not created
  }
  try {
    await deleteDoc(doc(db, 'monitors', monitorId));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `monitors/${monitorId}`);
  }
  if (ownerId) {
    void syncScrapeFeedsForOwner(ownerId);
  }
}

function sanitizeHexColor(raw: string | undefined, fallback: string): string {
  const trimmed = (raw ?? fallback).trim();
  return BLUEPRINT_LIMITS.HEX_COLOR_REGEX.test(trimmed) ? trimmed.toUpperCase() : fallback;
}

export async function updateWorkspaceBranding(params: {
  ownerId: string;
  pageTitle: string;
  isPublic: boolean;
  logoUrl?: string;
  accentColor?: string;
  operationalColor?: string;
  degradedColor?: string;
  outageColor?: string;
}) {
  const cleanTitle =
    params.pageTitle.trim().slice(0, BLUEPRINT_LIMITS.MAX_NAME_LEN) || 'System Status';
  const rawLogo = (params.logoUrl ?? '').trim();
  const safeLogo =
    rawLogo.length <= BLUEPRINT_LIMITS.MAX_LOGO_URL_LEN &&
    (rawLogo === '' ||
      /^data:image\/(png|jpeg|webp|svg\+xml);base64,[a-zA-Z0-9+/=]+$/.test(rawLogo))
      ? rawLogo
      : '';
  const safeAccent = sanitizeHexColor(params.accentColor, '#0F172A');
  const safeOperational = sanitizeHexColor(
    params.operationalColor,
    DEFAULT_STATUS_COLORS.operational
  );
  const safeDegraded = sanitizeHexColor(params.degradedColor, DEFAULT_STATUS_COLORS.degraded);
  const safeOutage = sanitizeHexColor(params.outageColor, DEFAULT_STATUS_COLORS.outage);

  try {
    await updateDoc(doc(db, 'users', params.ownerId), {
      pageTitle: cleanTitle,
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `users/${params.ownerId}`);
  }
  try {
    await setDoc(
      doc(db, 'public_workspaces', params.ownerId),
      {
        ownerId: params.ownerId,
        pageTitle: cleanTitle,
        isPublic: params.isPublic,
        logoUrl: safeLogo,
        accentColor: safeAccent,
        operationalColor: safeOperational,
        degradedColor: safeDegraded,
        outageColor: safeOutage,
        updatedAt: serverTimestamp(),
      },
      { merge: true }
    );
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `public_workspaces/${params.ownerId}`);
  }
  void syncScrapeFeedsForOwner(params.ownerId, undefined, cleanTitle);
}

export async function updateWorkspacePageTitle(
  ownerId: string,
  pageTitle: string,
  isPublic: boolean,
  logoUrl?: string,
  accentColor?: string
) {
  return updateWorkspaceBranding({
    ownerId,
    pageTitle,
    isPublic,
    logoUrl,
    accentColor,
  });
}

export function buildScrapeMonitorMetrics(monitors: Monitor[]): ScrapeMonitorMetric[] {
  return monitors.slice(0, 50).map((m) => ({
    id: m.id,
    name: m.name.slice(0, BLUEPRINT_LIMITS.MAX_NAME_LEN),
    host: safeHost(m.url),
    status: m.status,
    uptime24h: Number(Number(m.uptime24h ?? 100).toFixed(2)),
    uptime30d: Number(Number(m.uptime30d ?? 100).toFixed(2)),
    lastStatusCode: Math.round(m.lastStatusCode ?? 0),
    lastLatencyMs: Math.round(m.lastLatencyMs ?? 0),
    sslStatus: m.sslStatus ?? 'unknown',
    sslDaysRemaining: Math.round(m.sslDaysRemaining ?? 0),
    regionCount: Math.max(1, Math.min(BLUEPRINT_LIMITS.MAX_REGIONS_COUNT, Array.isArray(m.regions) ? m.regions.length : 1)),
    lastCheckedAtMs: Math.round(m.lastCheckedAtMs ?? 0),
  }));
}

export async function syncScrapeFeedsForOwner(
  ownerId: string,
  monitorsOverride?: Monitor[],
  workspaceTitleOverride?: string
) {
  if (!ownerId || !auth.currentUser || auth.currentUser.uid !== ownerId) return;
  try {
    const tokQ = query(
      collection(db, 'api_tokens'),
      where('ownerId', '==', ownerId),
      where('status', '==', 'active'),
      limit(BLUEPRINT_LIMITS.MAX_API_TOKENS_PER_USER)
    );
    const tokSnap = await getDocs(tokQ);
    if (tokSnap.empty) return;

    let monitorsList = monitorsOverride;
    if (!monitorsList) {
      const monQ = query(collection(db, 'monitors'), where('ownerId', '==', ownerId), limit(50));
      const monSnap = await getDocs(monQ);
      monitorsList = monSnap.docs.map((d) =>
        normalizeMonitor(d.id, d.data() as Partial<Monitor>)
      );
    }

    let workspaceTitle = workspaceTitleOverride;
    if (!workspaceTitle) {
      const wsSnap = await getDoc(doc(db, 'public_workspaces', ownerId));
      workspaceTitle = wsSnap.exists()
        ? String(wsSnap.data().pageTitle || 'PulseGuard Workspace')
        : 'PulseGuard Workspace';
    }

    const metrics = buildScrapeMonitorMetrics(monitorsList);
    const nowMs = Date.now();
    const safeTitle = workspaceTitle.trim().slice(0, BLUEPRINT_LIMITS.MAX_NAME_LEN) || 'PulseGuard Workspace';

    await Promise.all(
      tokSnap.docs.map(async (tokDoc) => {
        const tok = tokDoc.data() as Omit<ApiToken, 'id'>;
        if (!BLUEPRINT_LIMITS.TOKEN_HASH_REGEX.test(tok.tokenHash)) return;
        try {
          await updateDoc(doc(db, 'scrape_feeds', tok.tokenHash), {
            workspaceTitle: safeTitle,
            monitors: metrics,
            updatedAtMs: nowMs,
            updatedAt: serverTimestamp(),
          });
        } catch {
          // Ignore individual feed sync failure if feed doc was concurrently deleted
        }
      })
    );
  } catch {
    // Non-critical background feed projection sync
  }
}

export async function createReadOnlyApiToken(params: {
  ownerId: string;
  name: string;
  monitors: Monitor[];
  existingTokensCount: number;
}): Promise<{
  tokenId: string;
  plaintextToken: string;
  tokenPrefix: string;
}> {
  const user = auth.currentUser;
  if (!user) throw new Error('Sign in with a verified account to generate an API token.');
  if (params.existingTokensCount >= BLUEPRINT_LIMITS.MAX_API_TOKENS_PER_USER) {
    throw new Error(
      `Maximum ${BLUEPRINT_LIMITS.MAX_API_TOKENS_PER_USER} active API tokens allowed per workspace. Revoke or delete an unused token first.`
    );
  }

  const cleanName = params.name.trim().slice(0, BLUEPRINT_LIMITS.MAX_NAME_LEN);
  if (!cleanName) {
    throw new Error('Token name is required.');
  }

  const idToken = await user.getIdToken();
  const res = await fetch('/api/tokens', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${idToken}`,
    },
    body: JSON.stringify({ name: cleanName }),
  });

  const minted = (await res.json()) as {
    tokenId?: string;
    token?: string;
    tokenPrefix?: string;
    tokenHash?: string;
    name?: string;
    error?: string;
  };
  if (!res.ok || !minted.tokenId || !minted.token || !minted.tokenPrefix || !minted.tokenHash) {
    throw new Error(minted.error || `Failed to generate API token (${res.status})`);
  }

  let workspaceTitle = 'PulseGuard Workspace';
  try {
    const wsSnap = await getDoc(doc(db, 'public_workspaces', params.ownerId));
    if (wsSnap.exists() && wsSnap.data().pageTitle) {
      workspaceTitle = String(wsSnap.data().pageTitle).slice(0, BLUEPRINT_LIMITS.MAX_NAME_LEN);
    }
  } catch {
    // Fallback title
  }

  try {
    await setDoc(doc(db, 'api_tokens', minted.tokenId), {
      ownerId: params.ownerId,
      name: cleanName,
      tokenPrefix: minted.tokenPrefix.slice(0, 24),
      tokenHash: minted.tokenHash,
      scope: 'read:metrics',
      status: 'active',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `api_tokens/${minted.tokenId}`);
  }

  try {
    await setDoc(doc(db, 'scrape_feeds', minted.tokenHash), {
      ownerId: params.ownerId,
      tokenId: minted.tokenId,
      revoked: false,
      workspaceTitle,
      monitors: buildScrapeMonitorMetrics(params.monitors),
      updatedAtMs: Date.now(),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `scrape_feeds/${minted.tokenHash}`);
  }

  return {
    tokenId: minted.tokenId,
    plaintextToken: minted.token,
    tokenPrefix: minted.tokenPrefix,
  };
}

export async function revokeReadOnlyApiToken(token: ApiToken) {
  if (token.status === 'revoked') return;
  try {
    await updateDoc(doc(db, 'api_tokens', token.id), {
      status: 'revoked',
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `api_tokens/${token.id}`);
  }

  try {
    await updateDoc(doc(db, 'scrape_feeds', token.tokenHash), {
      revoked: true,
      monitors: [],
      updatedAtMs: Date.now(),
      updatedAt: serverTimestamp(),
    });
  } catch {
    // Ignore if feed doc was already deleted
  }
}

export async function deleteApiTokenRecord(token: ApiToken) {
  try {
    await deleteDoc(doc(db, 'scrape_feeds', token.tokenHash));
  } catch {
    // Ignore if feed doc does not exist
  }
  try {
    await deleteDoc(doc(db, 'api_tokens', token.id));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `api_tokens/${token.id}`);
  }
}

export async function createIntegration(params: {
  ownerId: string;
  type: IntegrationType;
  name: string;
  target: string;
  events: AlertEventType[];
  secretHeader: string;
}) {
  const id = generateId('int');
  const events: AlertEventType[] =
    params.events.length > 0 ? params.events.slice(0, 4) : ['down', 'recovery', 'ssl_expiry'];
  try {
    await setDoc(doc(db, 'integrations', id), {
      ownerId: params.ownerId,
      type: params.type,
      name: params.name.trim().slice(0, BLUEPRINT_LIMITS.MAX_NAME_LEN),
      target: params.target.trim().slice(0, BLUEPRINT_LIMITS.MAX_TARGET_LEN),
      enabled: true,
      events,
      secretHeader: params.secretHeader.trim().slice(0, BLUEPRINT_LIMITS.MAX_SECRET_LEN),
      lastTriggeredAtMs: 0,
      lastStatus: 'Ready',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `integrations/${id}`);
  }
}

export async function updateIntegration(
  integration: Integration,
  updates: {
    type: IntegrationType;
    name: string;
    target: string;
    enabled: boolean;
    events: AlertEventType[];
    secretHeader: string;
  }
) {
  const events: AlertEventType[] =
    updates.events.length > 0 ? updates.events.slice(0, 4) : ['down', 'recovery', 'ssl_expiry'];
  try {
    await updateDoc(doc(db, 'integrations', integration.id), {
      type: updates.type,
      name: updates.name.trim().slice(0, BLUEPRINT_LIMITS.MAX_NAME_LEN),
      target: updates.target.trim().slice(0, BLUEPRINT_LIMITS.MAX_TARGET_LEN),
      enabled: updates.enabled,
      events,
      secretHeader: updates.secretHeader.trim().slice(0, BLUEPRINT_LIMITS.MAX_SECRET_LEN),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `integrations/${integration.id}`);
  }
}

export async function removeIntegration(id: string) {
  try {
    await deleteDoc(doc(db, 'integrations', id));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `integrations/${id}`);
  }
}

export async function dispatchChannelAlerts(params: {
  ownerId: string;
  event: AlertLogEvent;
  monitorId: string;
  monitorName: string;
  monitorUrl: string;
  httpCode: number;
  latencyMs: number;
  cause: string;
  incidentId: string;
  integrations: Integration[];
}): Promise<string> {
  const user = auth.currentUser;
  if (!user) return 'Not signed in';

  const matching =
    params.event === 'test'
      ? params.integrations
      : params.integrations.filter(
          (i) => i.enabled && i.events.includes(params.event as AlertEventType)
        );

  if (matching.length === 0) {
    return 'No active channels subscribed';
  }

  const idToken = await user.getIdToken();
  const res = await fetch('/api/alerts/dispatch', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${idToken}`,
    },
    body: JSON.stringify({
      event: params.event,
      monitorId: params.monitorId,
      monitorName: params.monitorName,
      monitorUrl: params.monitorUrl,
      httpCode: params.httpCode,
      latencyMs: params.latencyMs,
      cause: params.cause,
      incidentId: params.incidentId,
      channels: matching.map((m) => ({
        id: m.id,
        type: m.type,
        name: m.name,
        target: m.target,
        secretHeader: m.secretHeader,
      })),
    }),
  });

  if (!res.ok) {
    return `Dispatch HTTP ${res.status}`;
  }

  const data = (await res.json()) as {
    results: Array<{
      channelId: string;
      channelType: IntegrationType;
      channelName: string;
      deliveryStatus: 'sent' | 'simulated' | 'failed';
      detail: string;
      dispatchedAtMs: number;
    }>;
  };

  const summaryParts: string[] = [];
  for (const r of data.results || []) {
    summaryParts.push(`${r.channelType.toUpperCase()} (${r.deliveryStatus})`);
    const logId = generateId('log');
    try {
      await setDoc(doc(db, 'alert_logs', logId), {
        ownerId: params.ownerId,
        incidentId: params.incidentId.slice(0, BLUEPRINT_LIMITS.MAX_ID_LEN),
        monitorId: params.monitorId,
        monitorName: params.monitorName.slice(0, BLUEPRINT_LIMITS.MAX_NAME_LEN),
        channelType: r.channelType,
        channelName: r.channelName.slice(0, BLUEPRINT_LIMITS.MAX_NAME_LEN),
        event: params.event,
        deliveryStatus: r.deliveryStatus,
        detail: r.detail.slice(0, BLUEPRINT_LIMITS.MAX_ERROR_LEN),
        dispatchedAtMs: r.dispatchedAtMs,
        createdAt: serverTimestamp(),
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, `alert_logs/${logId}`);
    }

    try {
      await updateDoc(doc(db, 'integrations', r.channelId), {
        lastTriggeredAtMs: r.dispatchedAtMs,
        lastStatus: `${r.deliveryStatus}: ${r.detail}`.slice(0, 100),
        updatedAt: serverTimestamp(),
      });
    } catch {
      // Non-critical telemetry update
    }
  }

  return summaryParts.join(', ').slice(0, BLUEPRINT_LIMITS.MAX_SUMMARY_LEN);
}

export { isWindowActiveAt, getActiveMaintenanceForMonitor };

export async function createMaintenanceWindow(params: {
  ownerId: string;
  title: string;
  description: string;
  monitorIds: string[];
  startsAtMs: number;
  endsAtMs: number;
  suppressAlerts: boolean;
  isPublic: boolean;
}) {
  const id = generateId('mnt');
  const nowMs = Date.now();
  const startsAtMs = Math.max(0, Math.round(params.startsAtMs));
  const endsAtMs = Math.max(startsAtMs + 60_000, Math.round(params.endsAtMs));
  const status: MaintenanceStatus =
    nowMs >= startsAtMs && nowMs <= endsAtMs ? 'active' : 'scheduled';
  const cleanIds = params.monitorIds
    .filter((mId) => BLUEPRINT_LIMITS.ID_REGEX.test(mId))
    .slice(0, 25);

  try {
    await setDoc(doc(db, 'maintenance_windows', id), {
      ownerId: params.ownerId,
      title: params.title.trim().slice(0, 120),
      description: params.description.trim().slice(0, 500),
      monitorIds: cleanIds,
      startsAtMs,
      endsAtMs,
      status,
      suppressAlerts: params.suppressAlerts,
      isPublic: params.isPublic,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `maintenance_windows/${id}`);
  }
}

export async function endMaintenanceWindow(win: MaintenanceWindow) {
  const safeEnd = Math.max(win.startsAtMs + 1000, Math.min(win.endsAtMs, Date.now()));
  try {
    await updateDoc(doc(db, 'maintenance_windows', win.id), {
      status: 'completed',
      endsAtMs: safeEnd,
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `maintenance_windows/${win.id}`);
  }
}

export async function cancelMaintenanceWindow(win: MaintenanceWindow) {
  try {
    await updateDoc(doc(db, 'maintenance_windows', win.id), {
      status: 'cancelled',
      endsAtMs: win.endsAtMs,
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `maintenance_windows/${win.id}`);
  }
}

export async function removeMaintenanceWindow(id: string) {
  try {
    await deleteDoc(doc(db, 'maintenance_windows', id));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `maintenance_windows/${id}`);
  }
}

export async function runHealthCheckForMonitor(params: {
  monitor: Monitor;
  integrations: Integration[];
  recentChecks: MonitorCheck[];
  isRecoveryProbe: boolean;
  maintenanceWindows?: MaintenanceWindow[];
  forceSslCheck?: boolean;
}): Promise<{
  status: CheckStatus;
  httpCode: number;
  latencyMs: number;
  error: string;
  checkedAtMs: number;
  regionResults: RegionProbeResult[];
}> {
  const user = auth.currentUser;
  if (!user) throw new Error('User must be signed in');

  const regions: RegionCode[] = ensureMinRegions(params.monitor.regions);
  const shouldCheckSsl =
    Boolean(params.forceSslCheck) || isSslCheckDue(params.monitor.sslLastCheckedAtMs, Date.now());

  const idToken = await user.getIdToken();
  const res = await fetch('/api/monitors/check', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${idToken}`,
    },
    body: JSON.stringify({
      url: params.monitor.url,
      timeoutMs: params.monitor.timeoutMs,
      simulatedDown: params.monitor.simulatedDown,
      regions,
      sslWarnDays: params.monitor.sslWarnDays,
      checkSsl: shouldCheckSsl,
      keywordMode: params.monitor.keywordMode ?? 'none',
      keywordRule: params.monitor.keywordRule ?? '',
    }),
  });

  if (!res.ok) {
    const errPayload = await res.json().catch(() => ({}));
    throw new Error(errPayload.error || `Health check API failed (${res.status})`);
  }

  const probe = (await res.json()) as {
    status: CheckStatus;
    httpCode: number;
    latencyMs: number;
    error: string;
    checkedAtMs: number;
    regionResults: RegionProbeResult[];
    ssl: {
      skipped?: boolean;
      sslStatus?: SslStatus;
      sslExpiresAtMs?: number;
      sslDaysRemaining?: number;
      sslIssuer?: string;
      sslSubject?: string;
      sslError?: string;
      milestone?: SslAlertMilestone;
    };
  };

  const regionDetail = formatRegionDetail(probe.regionResults || []);
  const regionSummary = formatRegionSummary(probe.regionResults || []);

  // Record check sample
  const checkId = generateId('chk');
  const checkPath = `monitors/${params.monitor.id}/checks/${checkId}`;
  try {
    await setDoc(doc(db, 'monitors', params.monitor.id, 'checks', checkId), {
      ownerId: params.monitor.ownerId,
      monitorId: params.monitor.id,
      status: probe.status,
      httpCode: probe.httpCode,
      latencyMs: probe.latencyMs,
      checkedAtMs: probe.checkedAtMs,
      error: (probe.error || '').slice(0, BLUEPRINT_LIMITS.MAX_CHECK_ERROR_LEN),
      isRecoveryProbe: params.isRecoveryProbe,
      regionsChecked: regions.join(',').slice(0, 200),
      regionDetail,
      createdAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, checkPath);
  }

  // Recompute uptime percentage using recent checks + latest check
  const samplePool = [
    ...params.recentChecks.slice(0, 99).map((c) => c.status),
    probe.status,
  ];
  const healthyCount = samplePool.filter((s) => s !== 'down').length;
  const computedUptime = Number(((healthyCount / samplePool.length) * 100).toFixed(2));

  const activeMaintenance = getActiveMaintenanceForMonitor(
    params.monitor.id,
    params.maintenanceWindows ?? [],
    probe.checkedAtMs
  );
  const maintenancePaused = Boolean(activeMaintenance?.suppressAlerts);
  // Maintenance windows and per-monitor mute both hold alerts; incidents are still recorded.
  const suppression = alertSuppression({
    nowMs: probe.checkedAtMs,
    mutedUntilMs: params.monitor.mutedUntilMs,
    maintenance: activeMaintenance,
  });
  const alertsPaused = suppression !== null;
  const pausedPublicMsg = `Scheduled maintenance in progress (${activeMaintenance?.title}). Monitoring alerts paused.`;

  let nextIncidentId = params.monitor.activeIncidentId;
  let publicMessage = activeMaintenance
    ? `Scheduled maintenance in progress: ${activeMaintenance.title}.`.slice(0, 300)
    : '';

  const sendDown = (incId: string, cause: string) =>
    dispatchChannelAlerts({
      ownerId: params.monitor.ownerId,
      event: 'down',
      monitorId: params.monitor.id,
      monitorName: params.monitor.name,
      monitorUrl: params.monitor.url,
      httpCode: probe.httpCode,
      latencyMs: probe.latencyMs,
      cause,
      incidentId: incId,
      integrations: params.integrations,
    });

  // State transition: UP/DEGRADED -> DOWN (confirmed by >= 3 regions)
  if (probe.status === 'down' && !params.monitor.activeIncidentId) {
    const incId = generateId('inc');
    const causeText = (probe.error || `HTTP ${probe.httpCode} failure`).slice(0, 500);
    const decision = decideDownAlert({
      isNewIncident: true,
      startedAtMs: probe.checkedAtMs,
      nowMs: probe.checkedAtMs,
      alertDelaySec: params.monitor.alertDelaySec,
      suppression,
    });
    const alertSummary =
      decision.action === 'send' ? await sendDown(incId, causeText) : decision.action === 'hold' ? decision.summary : '';

    try {
      await setDoc(doc(db, 'incidents', incId), {
        ownerId: params.monitor.ownerId,
        monitorId: params.monitor.id,
        monitorName: params.monitor.name,
        monitorUrl: params.monitor.url,
        status: 'down',
        cause: causeText,
        httpCode: probe.httpCode,
        startedAtMs: probe.checkedAtMs,
        resolvedAtMs: 0,
        durationSec: 0,
        retryCount: 1,
        notificationsSummary: (alertSummary || 'No active channels').slice(0, 300),
        isPublic: params.monitor.isPublic,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, `incidents/${incId}`);
    }

    nextIncidentId = incId;
    publicMessage = maintenancePaused
      ? pausedPublicMsg.slice(0, 300)
      : `Outage detected (${causeText}). Auto-pinging every 30s until recovery.`.slice(0, 300);
  }
  // Ongoing outage: increment recovery probe counter, release a delayed/held alert when due
  else if (probe.status === 'down' && params.monitor.activeIncidentId) {
    const incRef = doc(db, 'incidents', params.monitor.activeIncidentId);
    try {
      const incSnap = await getDoc(incRef);
      if (incSnap.exists() && incSnap.data().status === 'down') {
        const data = incSnap.data();
        const currentRetries = Number(data.retryCount || 1);
        let summary = String(data.notificationsSummary || '');
        const decision = decideDownAlert({
          isNewIncident: false,
          currentSummary: summary,
          startedAtMs: Number(data.startedAtMs || probe.checkedAtMs),
          nowMs: probe.checkedAtMs,
          alertDelaySec: params.monitor.alertDelaySec,
          suppression,
        });
        if (decision.action === 'send') {
          summary = (await sendDown(incRef.id, (probe.error || String(data.cause)).slice(0, 500))) || summary;
        }
        await updateDoc(incRef, {
          retryCount: currentRetries + 1,
          cause: (probe.error || data.cause).slice(0, 500),
          httpCode: probe.httpCode,
          notificationsSummary: summary.slice(0, 300),
          updatedAt: serverTimestamp(),
        });
      }
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `incidents/${params.monitor.activeIncidentId}`);
    }
    publicMessage = maintenancePaused
      ? pausedPublicMsg.slice(0, 300)
      : `Outage ongoing (${probe.error || 'Unreachable'}). Auto-pinging every 30s.`.slice(0, 300);
  }
  // State transition: DOWN -> UP / DEGRADED (Recovery!)
  else if (probe.status !== 'down' && params.monitor.activeIncidentId) {
    const incId = params.monitor.activeIncidentId;
    const incRef = doc(db, 'incidents', incId);
    try {
      const incSnap = await getDoc(incRef);
      if (incSnap.exists() && incSnap.data().status === 'down') {
        const startedAtMs = Number(incSnap.data().startedAtMs || probe.checkedAtMs);
        const resolvedAtMs = Math.max(probe.checkedAtMs, startedAtMs);
        const durationSec = Math.max(1, Math.round((resolvedAtMs - startedAtMs) / 1000));
        const currentRetries = Number(incSnap.data().retryCount || 1);
        const existingSummary = String(incSnap.data().notificationsSummary || '');

        let combinedSummary: string;
        if (!downAlertWasSent(existingSummary)) {
          // Nobody was told it was down, so don't announce a recovery either.
          combinedSummary = describeRecoveryWithoutAlert(existingSummary, durationSec);
        } else if (alertsPaused) {
          combinedSummary = `${existingSummary} | Recovery: ${suppression}`.slice(0, 300);
        } else {
          const recoverySummary = await dispatchChannelAlerts({
            ownerId: params.monitor.ownerId,
            event: 'recovery',
            monitorId: params.monitor.id,
            monitorName: params.monitor.name,
            monitorUrl: params.monitor.url,
            httpCode: probe.httpCode,
            latencyMs: probe.latencyMs,
            cause: `Recovered in ${durationSec}s (HTTP ${probe.httpCode})`,
            incidentId: incId,
            integrations: params.integrations,
          });
          combinedSummary = `${existingSummary} | Recovery: ${recoverySummary}`.slice(0, 300);
        }

        await updateDoc(incRef, {
          status: 'resolved',
          resolvedAtMs,
          durationSec,
          retryCount: currentRetries + 1,
          notificationsSummary: combinedSummary.slice(0, 300),
          updatedAt: serverTimestamp(),
        });
      }
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `incidents/${incId}`);
    }
    nextIncidentId = '';
    publicMessage = activeMaintenance
      ? `Scheduled maintenance in progress: ${activeMaintenance.title}.`.slice(0, 300)
      : '';
  }
  // Degraded spike or partial (unconfirmed) regional disruption
  else if (probe.status === 'degraded' && params.monitor.status === 'up' && !alertsPaused) {
    await dispatchChannelAlerts({
      ownerId: params.monitor.ownerId,
      event: 'degraded',
      monitorId: params.monitor.id,
      monitorName: params.monitor.name,
      monitorUrl: params.monitor.url,
      httpCode: probe.httpCode,
      latencyMs: probe.latencyMs,
      cause: probe.error,
      incidentId: '',
      integrations: params.integrations,
    });
  }

  // Daily SSL expiration check & automated 30, 15, and 7-day milestone alerts (SMS, Slack, etc.)
  let nextSslStatus = params.monitor.sslStatus;
  let nextSslExpiresAtMs = params.monitor.sslExpiresAtMs;
  let nextSslDaysRemaining = params.monitor.sslDaysRemaining;
  let nextSslIssuer = params.monitor.sslIssuer;
  let nextSslSubject = params.monitor.sslSubject;
  let nextSslError = params.monitor.sslError;
  let nextSslLastCheckedAtMs = params.monitor.sslLastCheckedAtMs || 0;
  let nextSslLastAlertedAtMs = params.monitor.sslLastAlertedAtMs || 0;
  let nextSslMilestone: SslAlertMilestone = params.monitor.sslLastAlertMilestone ?? 0;

  // A timed-out / unreachable scan keeps the last known certificate details.
  if (probe.ssl && probe.ssl.sslStatus === 'unknown' && params.monitor.sslExpiresAtMs > 0) {
    nextSslError = `Last scan failed: ${probe.ssl.sslError ?? ''}`.slice(0, 300);
    nextSslLastCheckedAtMs = probe.checkedAtMs;
  } else if (probe.ssl && !probe.ssl.skipped && probe.ssl.sslStatus) {
    nextSslStatus = probe.ssl.sslStatus;
    nextSslExpiresAtMs = probe.ssl.sslExpiresAtMs ?? 0;
    nextSslDaysRemaining = probe.ssl.sslDaysRemaining ?? 0;
    nextSslIssuer = probe.ssl.sslIssuer ?? '';
    nextSslSubject = probe.ssl.sslSubject ?? '';
    nextSslError = probe.ssl.sslError ?? '';
    nextSslLastCheckedAtMs = probe.checkedAtMs;

    const decision = decideSslAlert(params.monitor.sslLastAlertMilestone ?? 0, {
      sslStatus: probe.ssl.sslStatus,
      milestone: probe.ssl.milestone ?? 0,
    });
    if (decision.sendAlert && !alertsPaused) {
      await dispatchChannelAlerts({
        ownerId: params.monitor.ownerId,
        event: 'ssl_expiry',
        monitorId: params.monitor.id,
        monitorName: params.monitor.name,
        monitorUrl: params.monitor.url,
        httpCode: probe.httpCode,
        latencyMs: probe.latencyMs,
        cause: describeSslAlert({
          milestone: decision.nextMilestone,
          daysRemaining: nextSslDaysRemaining,
          expiresAtMs: nextSslExpiresAtMs,
          issuer: nextSslIssuer,
          error: nextSslError,
        }),
        incidentId: '',
        integrations: params.integrations,
      });
      nextSslLastAlertedAtMs = probe.checkedAtMs;
      nextSslMilestone = decision.nextMilestone;
    } else if (!decision.sendAlert) {
      nextSslMilestone = decision.nextMilestone;
    }
  }

  // Update monitor status + multi-region + SSL fields
  try {
    await updateDoc(doc(db, 'monitors', params.monitor.id), {
      status: probe.status,
      lastStatusCode: probe.httpCode,
      lastLatencyMs: probe.latencyMs,
      lastError: (probe.error || '').slice(0, BLUEPRINT_LIMITS.MAX_ERROR_LEN),
      uptime24h: computedUptime,
      uptime30d: computedUptime,
      activeIncidentId: nextIncidentId,
      lastCheckedAtMs: probe.checkedAtMs,
      regions,
      regionSummary,
      sslWarnDays: params.monitor.sslWarnDays || 30,
      sslStatus: nextSslStatus,
      sslExpiresAtMs: nextSslExpiresAtMs,
      sslDaysRemaining: nextSslDaysRemaining,
      sslIssuer: nextSslIssuer.slice(0, 150),
      sslSubject: nextSslSubject.slice(0, 200),
      sslError: nextSslError.slice(0, 300),
      sslLastAlertedAtMs: nextSslLastAlertedAtMs,
      sslLastCheckedAtMs: nextSslLastCheckedAtMs,
      sslLastAlertMilestone: nextSslMilestone,
      keywordMode: params.monitor.keywordMode ?? 'none',
      keywordRule: params.monitor.keywordRule ?? '',
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `monitors/${params.monitor.id}`);
  }

  // Sync public status projection
  try {
    await setDoc(
      doc(db, 'public_status', params.monitor.id),
      {
        ownerId: params.monitor.ownerId,
        displayName: params.monitor.name,
        displayHost: safeHost(params.monitor.url),
        status: probe.status,
        uptime30d: computedUptime,
        lastLatencyMs: probe.latencyMs,
        lastCheckedAtMs: probe.checkedAtMs,
        activeIncidentMessage: publicMessage,
        sslStatus: nextSslStatus,
        sslDaysRemaining: nextSslDaysRemaining,
        regionCount: regions.length,
        isPublic: params.monitor.isPublic,
        updatedAt: serverTimestamp(),
      },
      { merge: true }
    );
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `public_status/${params.monitor.id}`);
  }

  void syncScrapeFeedsForOwner(params.monitor.ownerId);

  return probe;
}

/** Firestore reports a missing composite index as `failed-precondition`. */
export function isMissingIndexError(err: unknown): boolean {
  const code = (err as { code?: string } | null)?.code ?? '';
  return code === 'failed-precondition' || /requires an index/i.test(String((err as Error)?.message ?? ''));
}

/**
 * Newest checks first. Uses the (ownerId, checkedAtMs desc) index from
 * firestore.indexes.json; until that index is deployed, falls back to document-ID
 * order (check IDs embed a timestamp, so the last page is the newest).
 */
export async function fetchMonitorChecks(monitorId: string, ownerId: string, max = 300): Promise<MonitorCheck[]> {
  const col = collection(db, 'monitors', monitorId, 'checks');
  const toList = (docs: Array<{ id: string; data: () => unknown }>) =>
    docs
      .map((d) => ({ id: d.id, ...(d.data() as Omit<MonitorCheck, 'id'>) }))
      .sort((a, b) => b.checkedAtMs - a.checkedAtMs);
  try {
    const snap = await getDocs(query(col, where('ownerId', '==', ownerId), orderBy('checkedAtMs', 'desc'), limit(max)));
    return toList(snap.docs);
  } catch (err) {
    if (!isMissingIndexError(err)) {
      handleFirestoreError(err, OperationType.LIST, `monitors/${monitorId}/checks`);
    }
    console.warn('[PulseGuard] checks index not deployed yet — run: npx firebase deploy --only firestore');
    try {
      const snap = await getDocs(query(col, where('ownerId', '==', ownerId), orderBy(documentId()), limitToLast(max)));
      return toList(snap.docs);
    } catch {
      try {
        const snap = await getDocs(query(col, where('ownerId', '==', ownerId), limit(max)));
        return toList(snap.docs);
      } catch (err3) {
        handleFirestoreError(err3, OperationType.LIST, `monitors/${monitorId}/checks`);
      }
    }
  }
}

export async function seedSampleWorkspace(ownerId: string) {
  const now = Date.now();

  const m1 = await createMonitor({
    ownerId,
    name: 'Production Web App',
    url: 'https://example.com',
    normalIntervalSec: 60,
    timeoutMs: 8000,
    isPublic: true,
    regions: ['us-east', 'eu-central', 'ap-northeast'],
    sslWarnDays: 14,
  });

  const m2 = await createMonitor({
    ownerId,
    name: 'Public JSON API',
    url: 'https://jsonplaceholder.typicode.com/posts/1',
    normalIntervalSec: 60,
    timeoutMs: 8000,
    isPublic: true,
    regions: ['us-east', 'us-west', 'eu-west'],
    sslWarnDays: 30,
    keywordMode: 'json_key',
    keywordRule: 'userId=1',
  });

  const sampleSslExp = now + 78 * 86400000;

  await updateDoc(doc(db, 'monitors', m1.id), {
    status: 'up',
    lastStatusCode: 200,
    lastLatencyMs: 142,
    lastError: '',
    uptime24h: 99.94,
    uptime30d: 99.94,
    activeIncidentId: '',
    lastCheckedAtMs: now - 15000,
    regions: ['us-east', 'eu-central', 'ap-northeast'],
    regionSummary: 'us-east: 200 (118ms) · eu-central: 200 (154ms) · ap-northeast: 200 (154ms)',
    sslWarnDays: 30,
    sslStatus: 'valid',
    sslExpiresAtMs: sampleSslExp,
    sslDaysRemaining: 78,
    sslIssuer: 'DigiCert Inc',
    sslSubject: 'example.com',
    sslError: '',
    sslLastAlertedAtMs: 0,
    sslLastCheckedAtMs: now - 3600000,
    sslLastAlertMilestone: 0,
    keywordMode: 'none',
    keywordRule: '',
    updatedAt: serverTimestamp(),
  });

  await updateDoc(doc(db, 'monitors', m2.id), {
    status: 'up',
    lastStatusCode: 200,
    lastLatencyMs: 186,
    lastError: '',
    uptime24h: 100,
    uptime30d: 100,
    activeIncidentId: '',
    lastCheckedAtMs: now - 22000,
    regions: ['us-east', 'us-west', 'eu-west'],
    regionSummary: 'us-east: 200 (178ms) · us-west: 200 (194ms) · eu-west: 200 (201ms)',
    sslWarnDays: 30,
    sslStatus: 'valid',
    sslExpiresAtMs: sampleSslExp,
    sslDaysRemaining: 78,
    sslIssuer: 'Google Trust Services',
    sslSubject: 'jsonplaceholder.typicode.com',
    sslError: '',
    sslLastAlertedAtMs: 0,
    sslLastCheckedAtMs: now - 3600000,
    sslLastAlertMilestone: 0,
    keywordMode: 'json_key',
    keywordRule: 'userId=1',
    updatedAt: serverTimestamp(),
  });

  const samplePoints = [
    { offsetHours: 15, latency: 134, status: 'up' as CheckStatus },
    { offsetHours: 9, latency: 418, status: 'degraded' as CheckStatus },
    { offsetHours: 4, latency: 218, status: 'up' as CheckStatus },
    { offsetHours: 1, latency: 142, status: 'up' as CheckStatus },
  ];
  for (const pt of samplePoints) {
    const cid = generateId('chk');
    await setDoc(doc(db, 'monitors', m1.id, 'checks', cid), {
      ownerId,
      monitorId: m1.id,
      status: pt.status,
      httpCode: 200,
      latencyMs: pt.latency,
      checkedAtMs: now - pt.offsetHours * 3600000,
      error: '',
      isRecoveryProbe: false,
      regionsChecked: 'us-east,eu-central,ap-northeast',
      regionDetail: `us-east:200:${pt.latency - 10}ms | eu-central:200:${pt.latency}ms | ap-northeast:200:${pt.latency + 10}ms`,
      createdAt: serverTimestamp(),
    });
  }

  const incId = generateId('inc');
  await setDoc(doc(db, 'incidents', incId), {
    ownerId,
    monitorId: m1.id,
    monitorName: m1.name,
    monitorUrl: m1.url,
    status: 'resolved',
    cause: 'Upstream TLS handshake timeout (sample historical incident)',
    httpCode: 504,
    startedAtMs: now - 86400000,
    resolvedAtMs: now - 86400000 + 90000,
    durationSec: 90,
    retryCount: 3,
    notificationsSummary: 'SMS (simulated), Slack (sent)',
    isPublic: true,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });
}
