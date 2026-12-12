import { adminDb, isAdminConfigured } from '@/lib/server/firebase-admin';
import { describeProbeNetwork, readProbeNetworkConfig } from '@/lib/server/probe-network';
import { allowedEmails } from '@/lib/server/allowlist';
import type { RegionCode } from '@/lib/types';

/** Scheduler is considered stalled when the minute tick hasn't run for this long. */
export const SCHEDULER_STALE_MS = 3 * 60_000;

export interface AgentHealth {
  region: RegionCode;
  ok: boolean;
  latencyMs: number;
  servedFrom: string;
  error: string;
}

export interface SystemStatus {
  checkedAtMs: number;
  scheduler: {
    configured: boolean;
    lastTickAtMs: number;
    lastTickDurationMs: number;
    lastTickRan: number;
    lastTickErrors: number;
    lastSslSweepAtMs: number;
    lastPrunedChecks: number;
    stale: boolean;
    error: string;
  };
  probes: ReturnType<typeof describeProbeNetwork> & { agents: AgentHealth[] };
  privateInstance: boolean;
  heartbeatConfigured: boolean;
}

let agentCache: { at: number; agents: AgentHealth[] } | null = null;

async function checkAgents(): Promise<AgentHealth[]> {
  if (agentCache && Date.now() - agentCache.at < 30_000) return agentCache.agents;
  const cfg = readProbeNetworkConfig();
  const entries = Object.entries(cfg.agents) as Array<[RegionCode, { url: string; headers: Record<string, string> }]>;
  const agents = await Promise.all(
    entries.map(async ([region, ep]): Promise<AgentHealth> => {
      const t0 = Date.now();
      try {
        const res = await fetch(`${ep.url}/health`, {
          headers: ep.headers,
          cache: 'no-store',
          signal: AbortSignal.timeout(4000),
        });
        const data = (await res.json().catch(() => ({}))) as { region?: string };
        const servedFrom = String(data.region || '');
        const ok = res.ok && servedFrom === region;
        return {
          region,
          ok,
          latencyMs: Date.now() - t0,
          servedFrom,
          error: ok ? '' : res.ok ? `answered from ${servedFrom || 'unknown region'}` : `HTTP ${res.status}`,
        };
      } catch (err) {
        return { region, ok: false, latencyMs: Date.now() - t0, servedFrom: '', error: err instanceof Error ? err.message : 'unreachable' };
      }
    })
  );
  agentCache = { at: Date.now(), agents };
  return agents;
}

export async function getSystemStatus(): Promise<SystemStatus> {
  const now = Date.now();
  const scheduler: SystemStatus['scheduler'] = {
    configured: isAdminConfigured(),
    lastTickAtMs: 0,
    lastTickDurationMs: 0,
    lastTickRan: 0,
    lastTickErrors: 0,
    lastSslSweepAtMs: 0,
    lastPrunedChecks: 0,
    stale: true,
    error: '',
  };
  if (scheduler.configured) {
    try {
      const snap = await adminDb().collection('system').doc('scheduler').get();
      const d = (snap.exists ? snap.data() : {}) as Record<string, number>;
      scheduler.lastTickAtMs = Number(d.lastTickAtMs || 0);
      scheduler.lastTickDurationMs = Number(d.lastTickDurationMs || 0);
      scheduler.lastTickRan = Number(d.lastTickRan || 0);
      scheduler.lastTickErrors = Number(d.lastTickErrors || 0);
      scheduler.lastSslSweepAtMs = Number(d.lastSslSweepAtMs || 0);
      scheduler.lastPrunedChecks = Number(d.lastPrunedChecks || 0);
      scheduler.stale = now - scheduler.lastTickAtMs > SCHEDULER_STALE_MS;
    } catch (err) {
      scheduler.error = err instanceof Error ? err.message.slice(0, 200) : 'heartbeat read failed';
    }
  } else {
    scheduler.error = 'FIREBASE_SERVICE_ACCOUNT not set';
  }

  return {
    checkedAtMs: now,
    scheduler,
    probes: { ...describeProbeNetwork(), agents: await checkAgents() },
    privateInstance: allowedEmails().length > 0,
    heartbeatConfigured: /^https:\/\//.test((process.env.HEARTBEAT_URL || '').trim()),
  };
}
