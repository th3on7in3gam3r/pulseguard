'use client';

import React, { useMemo, useState } from 'react';
import { BellOff, Play, Search, Wrench } from 'lucide-react';
import { SslStatusBadge, StatusIndicator } from '@/components/StatusBadge';
import { MonitorActionsMenu, type MonitorActionHandlers } from '@/components/MonitorActionsMenu';
import { describeMute, isMonitorMuted } from '@/lib/monitoring-core';
import type { Monitor } from '@/lib/types';

type Filter = 'all' | 'problems' | 'muted' | 'paused';

const STATUS_RANK: Record<Monitor['status'], number> = { down: 0, degraded: 1, up: 2, paused: 3 };

function host(url: string) {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

export function MonitorList({
  monitors,
  selectedId,
  onSelect,
  checkingIds,
  nowMs,
  getRemainingSec,
  isInMaintenance,
  handlers,
}: {
  monitors: Monitor[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  checkingIds: Record<string, boolean>;
  nowMs: number;
  getRemainingSec: (m: Monitor) => number;
  isInMaintenance: (m: Monitor) => boolean;
  handlers: MonitorActionHandlers;
}) {
  const [filter, setFilter] = useState<Filter>('all');
  const [q, setQ] = useState('');

  const counts = useMemo(
    () => ({
      all: monitors.length,
      problems: monitors.filter((m) => m.status === 'down' || m.status === 'degraded').length,
      muted: monitors.filter((m) => isMonitorMuted(m.mutedUntilMs, nowMs)).length,
      paused: monitors.filter((m) => m.status === 'paused').length,
    }),
    [monitors, nowMs]
  );

  const visible = useMemo(() => {
    const query = q.trim().toLowerCase();
    return monitors
      .filter((m) => {
        if (filter === 'problems' && m.status !== 'down' && m.status !== 'degraded') return false;
        if (filter === 'muted' && !isMonitorMuted(m.mutedUntilMs, nowMs)) return false;
        if (filter === 'paused' && m.status !== 'paused') return false;
        if (query && !`${m.name} ${m.url}`.toLowerCase().includes(query)) return false;
        return true;
      })
      .sort((a, b) => STATUS_RANK[a.status] - STATUS_RANK[b.status] || a.name.localeCompare(b.name));
  }, [monitors, filter, q, nowMs]);

  const nextCheckLabel = (m: Monitor) => {
    if (m.status === 'paused') return 'Paused';
    if (checkingIds[m.id]) return 'Checking…';
    const rem = getRemainingSec(m);
    return m.status === 'down' ? `Retry in ${rem}s` : `Next in ${rem}s`;
  };

  const badges = (m: Monitor) => (
    <>
      {isMonitorMuted(m.mutedUntilMs, nowMs) && (
        <span
          title={describeMute(m.mutedUntilMs)}
          className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md text-[10px] font-semibold bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300"
        >
          <BellOff className="w-3 h-3" /> Muted
        </span>
      )}
      {isInMaintenance(m) && (
        <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md text-[10px] font-semibold bg-amber-100 text-amber-800 dark:bg-amber-950/50 dark:text-amber-300">
          <Wrench className="w-3 h-3" /> Maintenance
        </span>
      )}
      {m.simulatedDown && (
        <span className="px-1.5 py-0.5 rounded-md text-[10px] font-semibold bg-amber-100 text-amber-800 dark:bg-amber-950/50 dark:text-amber-300">
          Test outage
        </span>
      )}
    </>
  );

  const chip = (id: Filter, label: string) => (
    <button
      key={id}
      type="button"
      onClick={() => setFilter(id)}
      aria-pressed={filter === id}
      className={`px-3 py-1.5 rounded-full text-xs font-medium whitespace-nowrap border transition-colors ${
        filter === id
          ? 'bg-slate-900 text-white border-slate-900 dark:bg-slate-100 dark:text-slate-900 dark:border-slate-100'
          : 'border-slate-200 text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800'
      }`}
    >
      {label}
      <span className="ml-1.5 font-mono tabular-nums opacity-70">{counts[id]}</span>
    </button>
  );

  return (
    <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl">
      <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex flex-col sm:flex-row sm:items-center gap-3">
        <div className="flex gap-2 overflow-x-auto -mx-1 px-1 pb-0.5">
          {chip('all', 'All')}
          {chip('problems', 'Problems')}
          {chip('muted', 'Muted')}
          {chip('paused', 'Paused')}
        </div>
        {monitors.length > 4 && (
          <div className="relative sm:ml-auto sm:w-56">
            <Search className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400" aria-hidden="true" />
            <input
              type="search"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="Search monitors"
              aria-label="Search monitors"
              className="w-full pl-8 pr-3 py-2 text-base sm:text-xs bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-slate-900 dark:focus:ring-slate-200"
            />
          </div>
        )}
      </div>

      {visible.length === 0 ? (
        <div className="px-4 py-8 text-center text-sm text-slate-500 dark:text-slate-400">
          {filter === 'problems' ? 'No problems right now. 🎉' : 'No monitors match.'}
        </div>
      ) : (
        <>
          {/* Phones: cards */}
          <ul className="md:hidden divide-y divide-slate-100 dark:divide-slate-800">
            {visible.map((m) => (
              <li
                key={m.id}
                className={`px-4 py-3.5 ${selectedId === m.id ? 'bg-slate-50 dark:bg-slate-800/50' : ''}`}
                onClick={() => onSelect(m.id)}
              >
                <div className="flex items-start gap-3">
                  <div className="flex-1 min-w-0 space-y-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">{m.name}</span>
                      {badges(m)}
                    </div>
                    <div className="text-xs font-mono text-slate-500 dark:text-slate-400 truncate">{host(m.url)}</div>
                    <div className="flex items-center gap-3 flex-wrap text-xs pt-0.5">
                      <StatusIndicator status={m.status} />
                      <span className="font-mono tabular-nums text-slate-600 dark:text-slate-400">
                        {m.lastLatencyMs > 0 ? `${m.lastLatencyMs} ms` : '—'}
                      </span>
                      <span className="font-mono tabular-nums text-slate-600 dark:text-slate-400">{m.uptime30d.toFixed(2)}%</span>
                      <SslStatusBadge sslStatus={m.sslStatus} daysRemaining={m.sslDaysRemaining} />
                    </div>
                    {m.lastError && m.status !== 'up' && (
                      <div className="text-xs text-red-600 dark:text-red-400 line-clamp-2">{m.lastError}</div>
                    )}
                    <div className="text-[11px] font-mono tabular-nums text-slate-400">{nextCheckLabel(m)}</div>
                  </div>
                  <div className="flex flex-col gap-2 shrink-0" onClick={(e) => e.stopPropagation()}>
                    <button
                      type="button"
                      onClick={() => handlers.onCheck(m)}
                      disabled={Boolean(checkingIds[m.id]) || m.status === 'paused'}
                      aria-label={`Check ${m.name} now`}
                      className="inline-flex items-center justify-center w-9 h-9 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 disabled:opacity-40"
                    >
                      <Play className="w-4 h-4" />
                    </button>
                    <MonitorActionsMenu monitor={m} nowMs={nowMs} busy={Boolean(checkingIds[m.id])} handlers={handlers} />
                  </div>
                </div>
              </li>
            ))}
          </ul>

          {/* Tablet / desktop: table */}
          <div className="hidden md:block overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                  <th className="py-2.5 px-4">Service</th>
                  <th className="py-2.5 px-4">Status</th>
                  <th className="py-2.5 px-4">SSL</th>
                  <th className="py-2.5 px-4 text-right">HTTP</th>
                  <th className="py-2.5 px-4 text-right">Latency</th>
                  <th className="py-2.5 px-4 text-right">30d</th>
                  <th className="py-2.5 px-4">Next check</th>
                  <th className="py-2.5 px-4 text-right">
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800 text-xs">
                {visible.map((m) => (
                  <tr
                    key={m.id}
                    onClick={() => onSelect(m.id)}
                    className={`cursor-pointer transition-colors ${
                      selectedId === m.id ? 'bg-slate-50 dark:bg-slate-800/60' : 'hover:bg-slate-50/70 dark:hover:bg-slate-800/30'
                    }`}
                  >
                    <td className="py-3 px-4 max-w-[280px]">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="font-semibold text-slate-900 dark:text-slate-100">{m.name}</span>
                        {badges(m)}
                      </div>
                      <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400 truncate">
                        {host(m.url)} · {m.regions.length} regions
                      </div>
                      {m.lastError && m.status !== 'up' && (
                        <div className="text-[11px] text-red-600 dark:text-red-400 truncate" title={m.lastError}>
                          {m.lastError}
                        </div>
                      )}
                    </td>
                    <td className="py-3 px-4 whitespace-nowrap">
                      <StatusIndicator status={m.status} />
                    </td>
                    <td className="py-3 px-4 whitespace-nowrap">
                      <SslStatusBadge sslStatus={m.sslStatus} daysRemaining={m.sslDaysRemaining} />
                    </td>
                    <td className="py-3 px-4 font-mono tabular-nums text-right text-slate-700 dark:text-slate-300">
                      {m.lastStatusCode > 0 ? m.lastStatusCode : '—'}
                    </td>
                    <td className="py-3 px-4 font-mono tabular-nums text-right text-slate-700 dark:text-slate-300 whitespace-nowrap">
                      {m.lastLatencyMs > 0 ? `${m.lastLatencyMs} ms` : '—'}
                    </td>
                    <td className="py-3 px-4 font-mono tabular-nums text-right font-semibold text-slate-900 dark:text-slate-100">
                      {m.uptime30d.toFixed(2)}%
                    </td>
                    <td className="py-3 px-4 font-mono tabular-nums text-slate-500 dark:text-slate-400 whitespace-nowrap">
                      {nextCheckLabel(m)}
                    </td>
                    <td className="py-3 px-4 text-right whitespace-nowrap" onClick={(e) => e.stopPropagation()}>
                      <div className="inline-flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => handlers.onCheck(m)}
                          disabled={Boolean(checkingIds[m.id]) || m.status === 'paused'}
                          className="inline-flex items-center gap-1 h-8 px-2.5 text-[11px] font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-40"
                        >
                          <Play className="w-3 h-3" />
                          <span>Check</span>
                        </button>
                        <MonitorActionsMenu monitor={m} nowMs={nowMs} busy={Boolean(checkingIds[m.id])} handlers={handlers} />
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </section>
  );
}
