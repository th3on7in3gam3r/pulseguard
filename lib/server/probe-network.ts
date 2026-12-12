// Fans a probe out to every configured region at the same moment and applies the
// 3-region confirmation quorum. Server-only.

import crypto from 'node:crypto';
import { probeTarget, signPayload, REGION_FLY_MAP } from '@/probe-agent/probe-core.mjs';
import { evaluateRegionQuorum, simultaneityWindowMs } from '@/lib/monitoring-core';
import {
  MIN_CONFIRM_REGIONS,
  type KeywordValidationMode,
  type QuorumVerdict,
  type RegionCode,
  type RegionProbeResult,
} from '@/lib/types';

interface AgentEndpoint {
  url: string;
  headers: Record<string, string>;
}

export interface ProbeNetworkConfig {
  secret: string;
  agents: Partial<Record<RegionCode, AgentEndpoint>>;
  /** When false, regions without an agent are reported inconclusive instead of probed locally. */
  allowLocalFallback: boolean;
}

function trimSlash(u: string) {
  return u.replace(/\/+$/, '');
}

/**
 * Reads probe agent configuration from env:
 *  - PROBE_AGENT_SECRET   shared HMAC secret (required to use agents)
 *  - PROBE_AGENT_URL      one multi-region Fly.io app; requests are pinned with fly-force-region
 *  - PROBE_AGENTS         JSON map of region -> base URL (any host), overrides PROBE_AGENT_URL per region
 *  - PROBE_REQUIRE_AGENTS "true" to never count the app server as a region
 */
export function readProbeNetworkConfig(env: NodeJS.ProcessEnv = process.env): ProbeNetworkConfig {
  const secret = (env.PROBE_AGENT_SECRET || '').trim();
  const agents: ProbeNetworkConfig['agents'] = {};

  const flyUrl = (env.PROBE_AGENT_URL || '').trim();
  if (flyUrl) {
    for (const [region, flyCode] of Object.entries(REGION_FLY_MAP)) {
      agents[region as RegionCode] = {
        url: trimSlash(flyUrl),
        headers: { 'fly-force-region': flyCode, 'fly-prefer-region': flyCode },
      };
    }
  }

  const raw = (env.PROBE_AGENTS || '').trim();
  if (raw) {
    try {
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      for (const [region, value] of Object.entries(parsed)) {
        if (!(region in REGION_FLY_MAP)) continue;
        if (typeof value === 'string' && /^https?:\/\//.test(value)) {
          agents[region as RegionCode] = { url: trimSlash(value), headers: {} };
        } else if (value && typeof value === 'object' && typeof (value as { url?: unknown }).url === 'string') {
          const v = value as { url: string; headers?: Record<string, string> };
          agents[region as RegionCode] = { url: trimSlash(v.url), headers: { ...(v.headers || {}) } };
        }
      }
    } catch {
      console.error('[probe-network] PROBE_AGENTS is not valid JSON; ignoring it');
    }
  }

  return {
    secret,
    agents: secret ? agents : {},
    allowLocalFallback: (env.PROBE_REQUIRE_AGENTS || '').trim().toLowerCase() !== 'true',
  };
}

export function describeProbeNetwork(cfg = readProbeNetworkConfig()) {
  const withAgents = Object.keys(cfg.agents) as RegionCode[];
  return {
    agentRegions: withAgents,
    localFallback: cfg.allowLocalFallback,
    quorum: MIN_CONFIRM_REGIONS,
    mode: withAgents.length >= MIN_CONFIRM_REGIONS ? 'distributed' : withAgents.length > 0 ? 'partial' : 'local',
  } as const;
}

interface RoundInput {
  url: string;
  regions: RegionCode[];
  timeoutMs: number;
  keywordMode: KeywordValidationMode;
  keywordRule: string;
  simulatedDown?: boolean;
}

async function probeViaAgent(
  cfg: ProbeNetworkConfig,
  endpoint: AgentEndpoint,
  region: RegionCode,
  input: RoundInput,
  roundId: string
): Promise<RegionProbeResult> {
  const startedAtMs = Date.now();
  const body = JSON.stringify({
    url: input.url,
    timeoutMs: input.timeoutMs,
    keywordMode: input.keywordMode,
    keywordRule: input.keywordRule,
    region,
    roundId,
  });
  const ts = String(Date.now());
  // Agent may retry once internally, so allow two timeouts plus transit.
  const budgetMs = input.timeoutMs * 2 + 4_000;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), budgetMs);

  const inconclusive = (error: string): RegionProbeResult => ({
    region,
    status: 'down',
    httpCode: 0,
    latencyMs: 0,
    error: error.slice(0, 150),
    source: 'agent',
    inconclusive: true,
    startedAtMs,
    finishedAtMs: Date.now(),
  });

  try {
    const res = await fetch(`${endpoint.url}/probe`, {
      method: 'POST',
      signal: controller.signal,
      cache: 'no-store',
      headers: {
        ...endpoint.headers,
        'Content-Type': 'application/json',
        'X-PulseGuard-Timestamp': ts,
        'X-PulseGuard-Signature': `sha256=${signPayload(cfg.secret, ts, body)}`,
      },
      body,
    });
    if (!res.ok) {
      return inconclusive(`Probe agent HTTP ${res.status}`);
    }
    const data = (await res.json()) as {
      status?: string;
      httpCode?: number;
      latencyMs?: number;
      error?: string;
      region?: string;
    };
    // Attestation: the agent must have actually run in the region we asked for.
    if (data.region !== region) {
      return { ...inconclusive(`Probe routed to ${data.region || 'unknown region'} instead of ${region}`), servedFrom: data.region };
    }
    const status = data.status === 'up' || data.status === 'degraded' || data.status === 'down' ? data.status : 'down';
    return {
      region,
      status,
      httpCode: Math.max(0, Math.min(599, Math.round(Number(data.httpCode) || 0))),
      latencyMs: Math.max(0, Math.min(60_000, Math.round(Number(data.latencyMs) || 0))),
      error: String(data.error || '').slice(0, 150),
      source: 'agent',
      servedFrom: data.region,
      startedAtMs,
      finishedAtMs: Date.now(),
    };
  } catch (err) {
    const msg = err instanceof Error ? (err.name === 'AbortError' ? 'agent timed out' : err.message) : 'agent unreachable';
    return inconclusive(`Probe agent unreachable (${msg})`);
  } finally {
    clearTimeout(timer);
  }
}

export interface ProbeRound {
  roundId: string;
  roundStartedAtMs: number;
  results: RegionProbeResult[];
  verdict: QuorumVerdict;
}

/** Probe all regions simultaneously and apply the confirmation quorum. */
export async function runProbeRound(input: RoundInput, cfg = readProbeNetworkConfig()): Promise<ProbeRound> {
  const roundId = crypto.randomUUID();
  const roundStartedAtMs = Date.now();

  let results: RegionProbeResult[];
  if (input.simulatedDown) {
    results = input.regions.map((region) => ({
      region,
      status: 'down',
      httpCode: 503,
      latencyMs: 0,
      error: 'Simulated outage active (503)',
      source: 'simulated',
      startedAtMs: roundStartedAtMs,
      finishedAtMs: roundStartedAtMs,
    }));
  } else {
    // The local fallback probes once and reuses that verdict for every agent-less
    // region, so the label "local" is honest: it is one vantage point, not several.
    let localProbe: ReturnType<typeof probeTarget> | null = null;
    const getLocal = () =>
      (localProbe ??= probeTarget({
        url: input.url,
        timeoutMs: input.timeoutMs,
        keywordMode: input.keywordMode,
        keywordRule: input.keywordRule,
        region: 'local',
      }));

    results = await Promise.all(
      input.regions.map(async (region): Promise<RegionProbeResult> => {
        const endpoint = cfg.agents[region];
        if (endpoint) return probeViaAgent(cfg, endpoint, region, input, roundId);
        if (!cfg.allowLocalFallback) {
          const now = Date.now();
          return {
            region,
            status: 'down',
            httpCode: 0,
            latencyMs: 0,
            error: 'No probe agent configured for this region',
            source: 'agent',
            inconclusive: true,
            startedAtMs: now,
            finishedAtMs: now,
          };
        }
        const r = await getLocal();
        return {
          region,
          status: r.status,
          httpCode: r.httpCode,
          latencyMs: r.latencyMs,
          error: r.error,
          source: 'local',
          startedAtMs: r.startedAtMs,
          finishedAtMs: r.finishedAtMs,
        };
      })
    );
  }

  const verdict = evaluateRegionQuorum(results, {
    roundStartedAtMs,
    windowMs: simultaneityWindowMs(input.timeoutMs),
    quorum: MIN_CONFIRM_REGIONS,
  });

  return { roundId, roundStartedAtMs, results, verdict };
}
