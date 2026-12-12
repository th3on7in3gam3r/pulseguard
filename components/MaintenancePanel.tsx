'use client';

import React, { useState } from 'react';
import { CalendarClock, CheckCircle2, Plus, Trash2, Wrench, XCircle } from 'lucide-react';
import {
  cancelMaintenanceWindow,
  createMaintenanceWindow,
  endMaintenanceWindow,
  isWindowActiveAt,
  removeMaintenanceWindow,
} from '@/lib/monitor-store';
import type { MaintenanceWindow, Monitor } from '@/lib/types';

interface MaintenancePanelProps {
  ownerId: string;
  monitors: Monitor[];
  windows: MaintenanceWindow[];
  nowMs: number;
}

function toLocalDateTimeInput(epochMs: number): string {
  const d = new Date(epochMs);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(
    d.getMinutes()
  )}`;
}

function formatDurationLeft(ms: number): string {
  if (ms <= 0) return '0m';
  const totalMin = Math.ceil(ms / 60000);
  if (totalMin < 60) return `${totalMin}m`;
  const hrs = Math.floor(totalMin / 60);
  const mins = totalMin % 60;
  return mins > 0 ? `${hrs}h ${mins}m` : `${hrs}h`;
}

export function MaintenancePanel({
  ownerId,
  monitors,
  windows,
  nowMs,
}: MaintenancePanelProps) {
  const [showForm, setShowForm] = useState(false);
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [scopeAll, setScopeAll] = useState(true);
  const [selectedMonitorIds, setSelectedMonitorIds] = useState<string[]>([]);
  const [startLocal, setStartLocal] = useState(() => toLocalDateTimeInput(nowMs));
  const [endLocal, setEndLocal] = useState(() => toLocalDateTimeInput(nowMs + 60 * 60 * 1000));
  const [suppressAlerts, setSuppressAlerts] = useState(true);
  const [isPublic, setIsPublic] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const activeWindows = windows.filter((w) => isWindowActiveAt(w, nowMs));
  const upcomingWindows = windows.filter(
    (w) => w.status !== 'completed' && w.status !== 'cancelled' && nowMs < w.startsAtMs
  );
  const pastWindows = windows.filter(
    (w) =>
      w.status === 'completed' ||
      w.status === 'cancelled' ||
      nowMs > w.endsAtMs
  );

  function openNewWindowForm(startImmediate: boolean) {
    const startMs = startImmediate ? nowMs : nowMs + 60 * 60 * 1000;
    const endMs = startMs + 60 * 60 * 1000;
    setTitle('');
    setDescription('');
    setScopeAll(true);
    setSelectedMonitorIds([]);
    setStartLocal(toLocalDateTimeInput(startMs));
    setEndLocal(toLocalDateTimeInput(endMs));
    setSuppressAlerts(true);
    setIsPublic(true);
    setError(null);
    setShowForm(true);
  }

  function applyDurationPreset(minutes: number, fromNow: boolean) {
    const base = fromNow ? nowMs : new Date(startLocal).getTime() || nowMs;
    if (fromNow) {
      setStartLocal(toLocalDateTimeInput(base));
    }
    setEndLocal(toLocalDateTimeInput(base + minutes * 60 * 1000));
  }

  function toggleMonitorSelection(id: string) {
    setSelectedMonitorIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);

    const cleanTitle = title.trim();
    if (!cleanTitle) {
      setError('Enter a maintenance window title.');
      return;
    }

    const startsAtMs = new Date(startLocal).getTime();
    const endsAtMs = new Date(endLocal).getTime();
    if (!Number.isFinite(startsAtMs) || !Number.isFinite(endsAtMs) || endsAtMs <= startsAtMs) {
      setError('End time must be after the start time.');
      return;
    }

    if (!scopeAll && selectedMonitorIds.length === 0) {
      setError('Select at least one monitor or switch scope to All Monitors.');
      return;
    }

    setSaving(true);
    try {
      await createMaintenanceWindow({
        ownerId,
        title: cleanTitle,
        description: description.trim(),
        monitorIds: scopeAll ? [] : selectedMonitorIds,
        startsAtMs,
        endsAtMs,
        suppressAlerts,
        isPublic,
      });
      setShowForm(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to schedule maintenance window');
    } finally {
      setSaving(false);
    }
  }

  function resolveScopeText(win: MaintenanceWindow): string {
    if (win.monitorIds.length === 0) return 'All workspace monitors';
    const names = win.monitorIds
      .map((id) => monitors.find((m) => m.id === id)?.name || id)
      .slice(0, 3);
    const extra = win.monitorIds.length > 3 ? ` +${win.monitorIds.length - 3} more` : '';
    return `${names.join(', ')}${extra}`;
  }

  return (
    <div className="space-y-6">
      <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
            Scheduled Maintenance Windows
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            Pause SMS, Slack, PagerDuty, and webhook alerts during planned deployments and publish a live banner on your status page.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          <button
            type="button"
            onClick={() => openNewWindowForm(true)}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors whitespace-nowrap"
          >
            <Wrench className="w-3.5 h-3.5" />
            <span>Start Immediate Maintenance</span>
          </button>

          <button
            type="button"
            onClick={() => openNewWindowForm(false)}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium rounded-lg bg-slate-900 text-white hover:bg-slate-800 dark:bg-slate-100 dark:text-slate-900 dark:hover:bg-slate-200 transition-colors whitespace-nowrap"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Schedule Maintenance</span>
          </button>
        </div>
      </section>

      {showForm && (
        <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6">
          <form onSubmit={handleSubmit} className="space-y-5">
            <div className="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 pb-3">
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Configure Maintenance Window
              </h3>
              <button
                type="button"
                onClick={() => setShowForm(false)}
                className="text-xs text-slate-500 hover:text-slate-900 dark:hover:text-slate-100"
              >
                Cancel
              </button>
            </div>

            {error && (
              <div className="text-xs text-red-700 dark:text-red-300 bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 rounded-lg px-3 py-2">
                {error}
              </div>
            )}

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="md:col-span-2">
                <label
                  htmlFor="mnt-title"
                  className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5"
                >
                  Maintenance Title
                </label>
                <input
                  id="mnt-title"
                  type="text"
                  maxLength={120}
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="e.g., Production API v2.8 Deployment & DB Migration"
                  className="w-full px-3 py-2 text-sm bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100"
                  required
                />
              </div>

              <div className="md:col-span-2">
                <label
                  htmlFor="mnt-desc"
                  className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5"
                >
                  Public Status Notice (Optional)
                </label>
                <textarea
                  id="mnt-desc"
                  rows={2}
                  maxLength={500}
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder="Brief note shown to visitors on the public status page during this deployment..."
                  className="w-full px-3 py-2 text-sm bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100"
                />
              </div>

              <div>
                <label
                  htmlFor="mnt-start"
                  className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5"
                >
                  Start Time (Local)
                </label>
                <input
                  id="mnt-start"
                  type="datetime-local"
                  value={startLocal}
                  onChange={(e) => setStartLocal(e.target.value)}
                  className="w-full px-3 py-2 text-xs font-mono bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100"
                  required
                />
              </div>

              <div>
                <label
                  htmlFor="mnt-end"
                  className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5"
                >
                  End Time (Local)
                </label>
                <input
                  id="mnt-end"
                  type="datetime-local"
                  value={endLocal}
                  onChange={(e) => setEndLocal(e.target.value)}
                  className="w-full px-3 py-2 text-xs font-mono bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100"
                  required
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span className="text-slate-500 dark:text-slate-400">Quick duration:</span>
              {[15, 30, 60, 120].map((mins) => (
                <button
                  key={mins}
                  type="button"
                  onClick={() => applyDurationPreset(mins, false)}
                  className="px-2.5 py-1 rounded-md border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 font-mono tabular-nums"
                >
                  {mins < 60 ? `${mins}m` : `${mins / 60}h`}
                </button>
              ))}
              <button
                type="button"
                onClick={() => applyDurationPreset(30, true)}
                className="px-2.5 py-1 rounded-md border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800"
              >
                Start Now (30m)
              </button>
            </div>

            {/* Affected Monitors Scope */}
            <div className="space-y-2.5">
              <div className="text-xs font-medium text-slate-700 dark:text-slate-300">
                Covered Monitors
              </div>
              <div className="inline-flex items-center gap-1 p-1 bg-slate-100 dark:bg-slate-800 rounded-lg">
                <button
                  type="button"
                  onClick={() => setScopeAll(true)}
                  className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors ${
                    scopeAll
                      ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-sm'
                      : 'text-slate-600 dark:text-slate-400'
                  }`}
                >
                  All Monitors
                </button>
                <button
                  type="button"
                  onClick={() => setScopeAll(false)}
                  className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors ${
                    !scopeAll
                      ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-sm'
                      : 'text-slate-600 dark:text-slate-400'
                  }`}
                >
                  Specific Monitors
                </button>
              </div>

              {!scopeAll && (
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2 pt-1">
                  {monitors.length === 0 ? (
                    <span className="text-xs text-slate-500">No monitors configured yet.</span>
                  ) : (
                    monitors.map((m) => {
                      const checked = selectedMonitorIds.includes(m.id);
                      return (
                        <label
                          key={m.id}
                          className={`flex items-center gap-2 px-3 py-2 rounded-lg border text-xs cursor-pointer ${
                            checked
                              ? 'border-slate-900 bg-slate-50 dark:border-slate-200 dark:bg-slate-800/60'
                              : 'border-slate-200 dark:border-slate-700'
                          }`}
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => toggleMonitorSelection(m.id)}
                          />
                          <span className="truncate font-medium text-slate-900 dark:text-slate-100">
                            {m.name}
                          </span>
                        </label>
                      );
                    })
                  )}
                </div>
              )}
            </div>

            <div className="space-y-2 pt-1">
              <label className="flex items-center gap-2.5 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={suppressAlerts}
                  onChange={(e) => setSuppressAlerts(e.target.checked)}
                />
                <span>
                  Pause monitoring alerts (SMS, Slack, PagerDuty, webhooks) during this window
                </span>
              </label>

              <label className="flex items-center gap-2.5 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={isPublic}
                  onChange={(e) => setIsPublic(e.target.checked)}
                />
                <span>Display maintenance banner on public status page and embed card</span>
              </label>
            </div>

            <div className="flex items-center justify-end gap-3 pt-2 border-t border-slate-200 dark:border-slate-800">
              <button
                type="button"
                onClick={() => setShowForm(false)}
                className="px-4 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={saving}
                className="px-4 py-2 text-xs font-medium rounded-lg bg-slate-900 text-white hover:bg-slate-800 dark:bg-slate-100 dark:text-slate-900 disabled:opacity-50"
              >
                {saving ? 'Saving...' : 'Save Maintenance Window'}
              </button>
            </div>
          </form>
        </section>
      )}

      {/* Active Maintenance Windows */}
      {activeWindows.length > 0 && (
        <section className="bg-amber-50/70 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900/70 rounded-xl overflow-hidden">
          <div className="px-5 py-3.5 border-b border-amber-200/80 dark:border-amber-900/60 flex items-center justify-between gap-3">
            <div className="flex items-center gap-2 text-sm font-semibold text-amber-900 dark:text-amber-300">
              <Wrench className="w-4 h-4 shrink-0" aria-hidden="true" />
              <span>Active Maintenance Windows ({activeWindows.length})</span>
            </div>
            <span className="text-xs font-mono tabular-nums text-amber-800 dark:text-amber-300">
              Alerts paused where enabled
            </span>
          </div>

          <div className="divide-y divide-amber-200/70 dark:divide-amber-900/50">
            {activeWindows.map((win) => (
              <div key={win.id} className="p-5 flex flex-wrap items-start justify-between gap-4">
                <div className="space-y-1.5 max-w-2xl">
                  <div className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                    {win.title}
                  </div>
                  {win.description && (
                    <p className="text-xs text-slate-700 dark:text-slate-300">{win.description}</p>
                  )}
                  <div className="flex flex-wrap items-center gap-2 text-xs text-amber-900 dark:text-amber-300 font-mono tabular-nums">
                    <span>Ends in {formatDurationLeft(win.endsAtMs - nowMs)}</span>
                    <span aria-hidden="true">·</span>
                    <span>Scope: {resolveScopeText(win)}</span>
                    <span aria-hidden="true">·</span>
                    <span>{win.suppressAlerts ? 'Alerts paused' : 'Alerts active'}</span>
                    <span aria-hidden="true">·</span>
                    <span>{win.isPublic ? 'Public banner on' : 'Internal only'}</span>
                  </div>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => endMaintenanceWindow(win)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg bg-slate-900 text-white hover:bg-slate-800 dark:bg-slate-100 dark:text-slate-900"
                  >
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    <span>End Early & Resume Alerts</span>
                  </button>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Upcoming Scheduled Windows */}
      <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <CalendarClock className="w-4 h-4 text-slate-700 dark:text-slate-300" aria-hidden="true" />
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Upcoming Planned Windows
            </h3>
          </div>
          <span className="text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400">
            {upcomingWindows.length} scheduled
          </span>
        </div>

        {upcomingWindows.length === 0 ? (
          <div className="p-8 text-center text-xs text-slate-500 dark:text-slate-400">
            No upcoming maintenance windows scheduled. Schedule one before your next deployment to suppress false outage alerts.
          </div>
        ) : (
          <div className="divide-y divide-slate-100 dark:divide-slate-800">
            {upcomingWindows.map((win) => (
              <div key={win.id} className="p-5 flex flex-wrap items-center justify-between gap-4">
                <div className="space-y-1">
                  <div className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                    {win.title}
                  </div>
                  {win.description && (
                    <p className="text-xs text-slate-600 dark:text-slate-400">{win.description}</p>
                  )}
                  <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums">
                    <span>Starts in {formatDurationLeft(win.startsAtMs - nowMs)}</span>
                    <span aria-hidden="true">·</span>
                    <span>
                      {new Date(win.startsAtMs).toLocaleString()} →{' '}
                      {new Date(win.endsAtMs).toLocaleString()}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span>{resolveScopeText(win)}</span>
                    <span aria-hidden="true">·</span>
                    <span>{win.suppressAlerts ? 'Alerts paused' : 'Alerts active'}</span>
                  </div>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => cancelMaintenanceWindow(win)}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium rounded-md border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800"
                  >
                    <XCircle className="w-3.5 h-3.5" />
                    <span>Cancel</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => removeMaintenanceWindow(win.id)}
                    aria-label={`Delete ${win.title}`}
                    className="p-1.5 rounded-md text-slate-400 hover:text-red-600 hover:bg-red-50 dark:hover:bg-red-950/40"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Past / Completed Maintenance History */}
      {pastWindows.length > 0 && (
        <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800">
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Completed & Cancelled History
            </h3>
          </div>
          <div className="divide-y divide-slate-100 dark:divide-slate-800">
            {pastWindows.slice(0, 15).map((win) => (
              <div
                key={win.id}
                className="px-5 py-3 flex flex-wrap items-center justify-between gap-3 text-xs"
              >
                <div className="space-y-0.5">
                  <div className="font-medium text-slate-900 dark:text-slate-100">{win.title}</div>
                  <div className="font-mono tabular-nums text-slate-500 dark:text-slate-400">
                    {win.status === 'cancelled' ? 'Cancelled' : 'Completed'} ·{' '}
                    {new Date(win.startsAtMs).toLocaleString()} →{' '}
                    {new Date(win.endsAtMs).toLocaleString()} · {resolveScopeText(win)}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => removeMaintenanceWindow(win.id)}
                  aria-label={`Delete ${win.title}`}
                  className="p-1.5 rounded-md text-slate-400 hover:text-red-600 hover:bg-red-50 dark:hover:bg-red-950/40"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
