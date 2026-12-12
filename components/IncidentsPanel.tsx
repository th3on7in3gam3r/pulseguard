'use client';

import React, { useMemo, useState } from 'react';
import { Download, Search } from 'lucide-react';
import { downloadIncidentsCsv, formatDuration } from '@/lib/csv';
import { StatusIndicator } from '@/components/StatusBadge';
import type { Incident, Monitor } from '@/lib/types';

interface IncidentsPanelProps {
  incidents: Incident[];
  monitors: Monitor[];
  nowMs: number;
}

export function IncidentsPanel({ incidents, monitors, nowMs }: IncidentsPanelProps) {
  const [statusFilter, setStatusFilter] = useState<'all' | 'down' | 'resolved'>('all');
  const [monitorFilter, setMonitorFilter] = useState<string>('all');
  const [searchQuery, setSearchQuery] = useState('');

  const filtered = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return incidents.filter((inc) => {
      if (statusFilter !== 'all' && inc.status !== statusFilter) return false;
      if (monitorFilter !== 'all' && inc.monitorId !== monitorFilter) return false;
      if (q) {
        const hay = `${inc.monitorName} ${inc.monitorUrl} ${inc.cause} ${inc.notificationsSummary}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [incidents, statusFilter, monitorFilter, searchQuery]);

  return (
    <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
      <div className="p-5 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
            Downtime Incident Ledger
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            Every outage, 30-second recovery probe count, and alert summary logged for CSV export.
          </p>
        </div>

        <button
          type="button"
          onClick={() => downloadIncidentsCsv(filtered)}
          disabled={filtered.length === 0}
          className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium rounded-lg bg-slate-900 text-white hover:bg-slate-800 dark:bg-slate-100 dark:text-slate-900 dark:hover:bg-slate-200 disabled:opacity-40 transition-colors whitespace-nowrap shrink-0"
        >
          <Download className="w-3.5 h-3.5" />
          <span>Download CSV Report ({filtered.length})</span>
        </button>
      </div>

      {/* Filters Toolbar */}
      <div className="px-5 py-3 bg-slate-50 dark:bg-slate-950/60 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex items-center gap-1 p-1 bg-slate-200/70 dark:bg-slate-800 rounded-lg">
            {(['all', 'down', 'resolved'] as const).map((st) => (
              <button
                key={st}
                type="button"
                onClick={() => setStatusFilter(st)}
                className={`px-3 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                  statusFilter === st
                    ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-sm'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                }`}
              >
                {st === 'all' ? 'All Incidents' : st === 'down' ? 'Active Down' : 'Resolved'}
              </button>
            ))}
          </div>

          <select
            aria-label="Filter by monitor"
            value={monitorFilter}
            onChange={(e) => setMonitorFilter(e.target.value)}
            className="px-3 py-1.5 text-xs bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-700 dark:text-slate-300"
          >
            <option value="all">All Monitors</option>
            {monitors.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name}
              </option>
            ))}
          </select>
        </div>

        <div className="relative w-full sm:w-64">
          <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="search"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search cause, URL, channel..."
            className="w-full pl-8 pr-3 py-1.5 text-xs bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-slate-900 dark:focus:ring-slate-200"
          />
        </div>
      </div>

      {filtered.length === 0 ? (
        <div className="p-10 text-center">
          <p className="text-sm font-medium text-slate-700 dark:text-slate-300">
            No downtime incidents recorded
          </p>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
            When an endpoint fails a check or outage simulation runs, every incident is logged here with recovery duration and CSV export.
          </p>
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 dark:border-slate-800 text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                <th className="py-3 px-4">State</th>
                <th className="py-3 px-4">Service</th>
                <th className="py-3 px-4">Failure Cause</th>
                <th className="py-3 px-4">Started</th>
                <th className="py-3 px-4 text-right">Duration</th>
                <th className="py-3 px-4 text-right">30s Pings</th>
                <th className="py-3 px-4">Alerts Dispatched</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800 text-xs">
              {filtered.map((inc) => (
                <tr key={inc.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                  <td className="py-3 px-4 whitespace-nowrap">
                    <StatusIndicator status={inc.status} />
                  </td>
                  <td className="py-3 px-4">
                    <div className="font-medium text-slate-900 dark:text-slate-100">
                      {inc.monitorName}
                    </div>
                    <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400 truncate max-w-[200px]">
                      {inc.monitorUrl}
                    </div>
                  </td>
                  <td className="py-3 px-4 text-slate-700 dark:text-slate-300 max-w-xs">
                    <span className="font-mono text-[11px] text-slate-500 mr-1.5">
                      {inc.httpCode ? `HTTP ${inc.httpCode}` : 'NET'}
                    </span>
                    <span>{inc.cause}</span>
                  </td>
                  <td className="py-3 px-4 font-mono tabular-nums text-slate-600 dark:text-slate-400 whitespace-nowrap">
                    {new Date(inc.startedAtMs).toLocaleString()}
                  </td>
                  <td className="py-3 px-4 font-mono tabular-nums text-right text-slate-900 dark:text-slate-100 whitespace-nowrap">
                    {inc.status === 'resolved'
                      ? formatDuration(inc.durationSec)
                      : `${formatDuration(Math.max(1, Math.round((nowMs - inc.startedAtMs) / 1000)))} (live)`}
                  </td>
                  <td className="py-3 px-4 font-mono tabular-nums text-right text-slate-700 dark:text-slate-300 whitespace-nowrap">
                    {inc.retryCount}
                  </td>
                  <td className="py-3 px-4 text-slate-600 dark:text-slate-400 max-w-[200px] truncate">
                    {inc.notificationsSummary || 'None'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
