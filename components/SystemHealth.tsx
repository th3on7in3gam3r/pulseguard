'use client';

import React, { useEffect, useState } from 'react';
import type { User } from 'firebase/auth';
import { Clock, HeartPulse, Server } from 'lucide-react';
import type { SystemStatus } from '@/lib/server/system-status';

export type { SystemStatus };

/** Polls /api/system/status every minute (and when the tab becomes visible). */
export function useSystemStatus(user: User | null) {
  const [status, setStatus] = useState<SystemStatus | null>(null);
  const [notAllowed, setNotAllowed] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!user) return;
    let cancelled = false;
    const u = user;
    async function load() {
      try {
        const token = await u.getIdToken();
        const res = await fetch('/api/system/status', { headers: { Authorization: `Bearer ${token}` }, cache: 'no-store' });
        if (cancelled) return;
        if (res.status === 403) {
          setNotAllowed(true);
          return;
        }
        if (!res.ok) throw new Error(`Status API HTTP ${res.status}`);
        setStatus((await res.json()) as SystemStatus);
        setError(null);
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : 'Status unavailable');
      }
    }
    void load();
    const timer = setInterval(load, 60_000);
    const onVisible = () => document.visibilityState === 'visible' && void load();
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      cancelled = true;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [user]);

  return { status, notAllowed, error };
}

function ago(ms: number, now: number) {
  if (!ms) return 'never';
  const s = Math.max(0, Math.round((now - ms) / 1000));
  if (s < 90) return `${s}s ago`;
  if (s < 5400) return `${Math.round(s / 60)}m ago`;
  if (s < 172800) return `${Math.round(s / 3600)}h ago`;
  return `${Math.round(s / 86400)}d ago`;
}

function Dot({ tone }: { tone: 'ok' | 'warn' | 'bad' | 'off' }) {
  const cls =
    tone === 'ok' ? 'bg-emerald-500' : tone === 'warn' ? 'bg-amber-500' : tone === 'bad' ? 'bg-red-500' : 'bg-slate-400';
  return <span className={`inline-block w-2 h-2 rounded-full shrink-0 ${cls}`} aria-hidden="true" />;
}

/**
 * One-line "is my monitoring actually running?" strip: scheduler heartbeat,
 * probe agents, dead-man's switch. `browserFallback` = the open tab is checking
 * because the server scheduler is off or stalled.
 */
export function SystemHealthStrip({
  status,
  error,
  serverSchedulerEnabled,
  browserFallback,
  nowMs,
}: {
  status: SystemStatus | null;
  error: string | null;
  serverSchedulerEnabled: boolean;
  browserFallback: boolean;
  nowMs: number;
}) {
  const sch = status?.scheduler;
  const agents = status?.probes.agents ?? [];
  const healthyAgents = agents.filter((a) => a.ok).length;

  let schedTone: 'ok' | 'warn' | 'bad' | 'off' = 'off';
  let schedText = 'Checking from this browser tab';
  if (serverSchedulerEnabled) {
    if (!sch) {
      schedTone = error ? 'warn' : 'off';
      schedText = error ? 'Scheduler status unavailable' : 'Loading…';
    } else if (!sch.configured) {
      schedTone = 'bad';
      schedText = 'Scheduler not configured (FIREBASE_SERVICE_ACCOUNT)';
    } else if (sch.stale) {
      schedTone = 'bad';
      schedText = `Scheduler stalled · last run ${ago(sch.lastTickAtMs, nowMs)}`;
    } else {
      schedTone = sch.lastTickErrors > 0 ? 'warn' : 'ok';
      schedText = `Scheduler running · ${ago(sch.lastTickAtMs, nowMs)}${sch.lastTickErrors ? ` · ${sch.lastTickErrors} error(s)` : ''}`;
    }
  }

  const probeTone: 'ok' | 'warn' | 'bad' | 'off' =
    agents.length === 0 ? 'warn' : healthyAgents === agents.length ? 'ok' : healthyAgents >= 3 ? 'warn' : 'bad';
  const probeText =
    agents.length === 0
      ? 'No probe agents · regions checked from app server'
      : `Probe agents ${healthyAgents}/${agents.length} healthy`;
  const unhealthy = agents.filter((a) => !a.ok);

  return (
    <section
      aria-label="Monitoring system health"
      className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl px-4 py-3 text-xs flex flex-col sm:flex-row sm:flex-wrap sm:items-center gap-x-5 gap-y-2"
    >
      <span className="inline-flex items-center gap-2 text-slate-700 dark:text-slate-300">
        <Clock className="w-3.5 h-3.5 text-slate-400" aria-hidden="true" />
        <Dot tone={schedTone} />
        <span>{schedText}</span>
      </span>
      <span
        className="inline-flex items-center gap-2 text-slate-700 dark:text-slate-300"
        title={unhealthy.map((a) => `${a.region}: ${a.error}`).join('\n') || undefined}
      >
        <Server className="w-3.5 h-3.5 text-slate-400" aria-hidden="true" />
        <Dot tone={probeTone} />
        <span>{probeText}</span>
        {unhealthy.length > 0 && (
          <span className="text-red-600 dark:text-red-400">({unhealthy.map((a) => a.region).join(', ')})</span>
        )}
      </span>
      {status && (
        <span className="inline-flex items-center gap-2 text-slate-700 dark:text-slate-300">
          <HeartPulse className="w-3.5 h-3.5 text-slate-400" aria-hidden="true" />
          <Dot tone={status.heartbeatConfigured ? 'ok' : 'off'} />
          <span>{status.heartbeatConfigured ? "Dead-man's switch on" : "Dead-man's switch off"}</span>
        </span>
      )}
      {browserFallback && serverSchedulerEnabled && (
        <span className="sm:ml-auto font-medium text-amber-700 dark:text-amber-400">
          This tab is running checks until the scheduler recovers
        </span>
      )}
    </section>
  );
}
