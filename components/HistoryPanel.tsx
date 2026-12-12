'use client';

import React, { useMemo, useState } from 'react';
import { AlertTriangle, BellRing, CheckCircle2, Download, XCircle } from 'lucide-react';
import { downloadIncidentsCsv, formatDuration } from '@/lib/csv';
import { EVENT_SEVERITY, type AlertSeverity } from '@/lib/monitoring-core';
import type { AlertLog, Incident, Monitor } from '@/lib/types';

type Range = '24h' | '7d' | '30d' | 'all';
type Kind = 'all' | 'incidents' | 'alerts' | 'failed';

const RANGE_MS: Record<Range, number> = { '24h': 86_400_000, '7d': 7 * 86_400_000, '30d': 30 * 86_400_000, all: Infinity };

type Item =
  | { kind: 'incident'; at: number; id: string; inc: Incident }
  | { kind: 'alert'; at: number; id: string; log: AlertLog };

const SEVERITY_STYLE: Record<AlertSeverity, string> = {
  critical: 'bg-red-100 text-red-800 dark:bg-red-950/50 dark:text-red-300',
  warning: 'bg-amber-100 text-amber-800 dark:bg-amber-950/50 dark:text-amber-300',
  info: 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300',
};

const EVENT_LABEL: Record<string, string> = {
  down: 'Down alert',
  recovery: 'Recovery alert',
  degraded: 'Degraded alert',
  ssl_expiry: 'SSL alert',
  test: 'Test alert',
};

function dayLabel(ms: number, now: number) {
  const d = new Date(ms);
  const today = new Date(now);
  const yest = new Date(now - 86_400_000);
  if (d.toDateString() === today.toDateString()) return 'Today';
  if (d.toDateString() === yest.toDateString()) return 'Yesterday';
  return d.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', year: d.getFullYear() === today.getFullYear() ? undefined : 'numeric' });
}

const timeOf = (ms: number) => new Date(ms).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });

/** One private timeline of incidents and alert deliveries, grouped by day. */
export function HistoryPanel({
  incidents,
  alertLogs,
  monitors,
  nowMs,
}: {
  incidents: Incident[];
  alertLogs: AlertLog[];
  monitors: Monitor[];
  nowMs: number;
}) {
  const [range, setRange] = useState<Range>('7d');
  const [kind, setKind] = useState<Kind>('all');
  const [monitorId, setMonitorId] = useState('all');

  const since = range === 'all' ? 0 : nowMs - RANGE_MS[range];

  const scopedIncidents = useMemo(
    () => incidents.filter((i) => i.startedAtMs >= since && (monitorId === 'all' || i.monitorId === monitorId)),
    [incidents, since, monitorId]
  );
  const scopedLogs = useMemo(
    () => alertLogs.filter((l) => l.dispatchedAtMs >= since && (monitorId === 'all' || l.monitorId === monitorId)),
    [alertLogs, since, monitorId]
  );

  const stats = useMemo(() => {
    const downtimeSec = scopedIncidents.reduce(
      (acc, i) => acc + (i.status === 'resolved' ? i.durationSec : Math.max(0, Math.round((nowMs - i.startedAtMs) / 1000))),
      0
    );
    return {
      incidents: scopedIncidents.length,
      open: scopedIncidents.filter((i) => i.status === 'down').length,
      downtimeSec,
      sent: scopedLogs.filter((l) => l.deliveryStatus === 'sent').length,
      failed: scopedLogs.filter((l) => l.deliveryStatus === 'failed').length,
    };
  }, [scopedIncidents, scopedLogs, nowMs]);

  const groups = useMemo(() => {
    const items: Item[] = [];
    if (kind === 'all' || kind === 'incidents') {
      for (const inc of scopedIncidents) items.push({ kind: 'incident', at: inc.startedAtMs, id: inc.id, inc });
    }
    if (kind === 'all' || kind === 'alerts' || kind === 'failed') {
      for (const log of scopedLogs) {
        if (kind === 'failed' && log.deliveryStatus !== 'failed') continue;
        items.push({ kind: 'alert', at: log.dispatchedAtMs, id: log.id, log });
      }
    }
    items.sort((a, b) => b.at - a.at);
    const out: Array<{ label: string; items: Item[] }> = [];
    for (const it of items) {
      const label = dayLabel(it.at, nowMs);
      const last = out[out.length - 1];
      if (last && last.label === label) last.items.push(it);
      else out.push({ label, items: [it] });
    }
    return out;
  }, [scopedIncidents, scopedLogs, kind, nowMs]);

  const seg = <T extends string>(value: T, current: T, set: (v: T) => void, label: string) => (
    <button
      key={value}
      type="button"
      onClick={() => set(value)}
      aria-pressed={current === value}
      className={`px-3 py-1.5 text-xs font-medium rounded-md whitespace-nowrap ${
        current === value ? 'bg-white text-slate-900 shadow-sm dark:bg-slate-700 dark:text-white' : 'text-slate-600 dark:text-slate-300'
      }`}
    >
      {label}
    </button>
  );

  return (
    <div className="space-y-4">
      <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4 space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex p-1 bg-slate-100 dark:bg-slate-800 rounded-lg">
            {seg('24h', range, setRange, '24h')}
            {seg('7d', range, setRange, '7 days')}
            {seg('30d', range, setRange, '30 days')}
            {seg('all', range, setRange, 'All')}
          </div>
          <select
            value={monitorId}
            onChange={(e) => setMonitorId(e.target.value)}
            aria-label="Filter by monitor"
            className="px-3 py-2 text-base sm:text-xs bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-700 rounded-lg"
          >
            <option value="all">All monitors</option>
            {monitors.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name}
              </option>
            ))}
          </select>
          <button
            type="button"
            onClick={() => downloadIncidentsCsv(scopedIncidents)}
            disabled={scopedIncidents.length === 0}
            className="sm:ml-auto inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-40"
          >
            <Download className="w-3.5 h-3.5" /> CSV ({scopedIncidents.length})
          </button>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
          {[
            { label: 'Incidents', value: String(stats.incidents), sub: stats.open ? `${stats.open} open` : 'none open' },
            { label: 'Total downtime', value: stats.downtimeSec ? formatDuration(stats.downtimeSec) : '0s', sub: range === 'all' ? 'all time' : `last ${range}` },
            { label: 'Alerts delivered', value: String(stats.sent), sub: 'sent' },
            { label: 'Failed deliveries', value: String(stats.failed), sub: stats.failed ? 'check channel settings' : 'none', bad: stats.failed > 0 },
          ].map((s) => (
            <div key={s.label} className="rounded-lg bg-slate-50 dark:bg-slate-950/60 border border-slate-200 dark:border-slate-800 p-3">
              <div className="text-slate-500 dark:text-slate-400">{s.label}</div>
              <div className={`text-lg font-bold font-mono tabular-nums ${s.bad ? 'text-red-600 dark:text-red-400' : ''}`}>{s.value}</div>
              <div className="text-[11px] text-slate-400">{s.sub}</div>
            </div>
          ))}
        </div>

        <div className="flex p-1 bg-slate-100 dark:bg-slate-800 rounded-lg w-fit max-w-full overflow-x-auto">
          {seg('all', kind, setKind, 'Everything')}
          {seg('incidents', kind, setKind, 'Incidents')}
          {seg('alerts', kind, setKind, 'Alerts')}
          {seg('failed', kind, setKind, 'Failed')}
        </div>
      </section>

      {groups.length === 0 ? (
        <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-10 text-center text-sm text-slate-500 dark:text-slate-400">
          Nothing happened in this period. Quiet is good.
        </section>
      ) : (
        groups.map((g) => (
          <section key={g.label} className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
            <h3 className="px-4 py-2.5 text-xs font-semibold text-slate-500 dark:text-slate-400 bg-slate-50 dark:bg-slate-950/50 border-b border-slate-200 dark:border-slate-800">
              {g.label}
            </h3>
            <ul className="divide-y divide-slate-100 dark:divide-slate-800">
              {g.items.map((it) =>
                it.kind === 'incident' ? (
                  <li key={`i-${it.id}`} className="px-4 py-3 flex gap-3">
                    {it.inc.status === 'down' ? (
                      <XCircle className="w-4 h-4 mt-0.5 text-red-600 shrink-0" aria-hidden="true" />
                    ) : (
                      <CheckCircle2 className="w-4 h-4 mt-0.5 text-emerald-600 shrink-0" aria-hidden="true" />
                    )}
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <div className="flex flex-wrap items-baseline gap-x-2 text-sm">
                        <span className="font-semibold text-slate-900 dark:text-slate-100">{it.inc.monitorName}</span>
                        <span className="text-slate-600 dark:text-slate-300">
                          {it.inc.status === 'down'
                            ? `down for ${formatDuration(Math.max(1, Math.round((nowMs - it.inc.startedAtMs) / 1000)))} (ongoing)`
                            : `was down ${formatDuration(it.inc.durationSec)}`}
                        </span>
                        <span className="ml-auto text-xs font-mono tabular-nums text-slate-400">{timeOf(it.at)}</span>
                      </div>
                      <div className="text-xs text-slate-500 dark:text-slate-400 break-words">{it.inc.cause}</div>
                      {it.inc.notificationsSummary && (
                        <div className="text-[11px] text-slate-400 break-words">Alerts: {it.inc.notificationsSummary}</div>
                      )}
                    </div>
                  </li>
                ) : (
                  <li key={`a-${it.id}`} className="px-4 py-3 flex gap-3">
                    {it.log.deliveryStatus === 'failed' ? (
                      <AlertTriangle className="w-4 h-4 mt-0.5 text-red-600 shrink-0" aria-hidden="true" />
                    ) : (
                      <BellRing className="w-4 h-4 mt-0.5 text-slate-400 shrink-0" aria-hidden="true" />
                    )}
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
                        <span
                          className={`px-1.5 py-0.5 rounded text-[10px] font-semibold uppercase tracking-wide ${
                            SEVERITY_STYLE[EVENT_SEVERITY[it.log.event] ?? 'info']
                          }`}
                        >
                          {EVENT_SEVERITY[it.log.event] ?? 'info'}
                        </span>
                        <span className="font-medium text-slate-900 dark:text-slate-100">{EVENT_LABEL[it.log.event] ?? it.log.event}</span>
                        <span className="text-slate-500 dark:text-slate-400">
                          {it.log.monitorName} → {it.log.channelName} ({it.log.channelType})
                        </span>
                        <span className="ml-auto text-xs font-mono tabular-nums text-slate-400">{timeOf(it.at)}</span>
                      </div>
                      <div
                        className={`text-xs break-words ${
                          it.log.deliveryStatus === 'failed' ? 'text-red-600 dark:text-red-400' : 'text-slate-500 dark:text-slate-400'
                        }`}
                      >
                        {it.log.deliveryStatus}: {it.log.detail}
                      </div>
                    </div>
                  </li>
                )
              )}
            </ul>
          </section>
        ))
      )}
    </div>
  );
}
