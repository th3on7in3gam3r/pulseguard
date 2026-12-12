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
