'use client';

import React, { useState } from 'react';
import { X } from 'lucide-react';
import { validateMonitorInput } from '@/lib/monitor-store';
import {
  DEFAULT_REGIONS,
  GLOBAL_REGIONS,
  MIN_CONFIRM_REGIONS,
  type KeywordValidationMode,
  type Monitor,
  type RegionCode,
} from '@/lib/types';
import { ALERT_DELAY_OPTIONS_SEC, ensureMinRegions, formatDelay } from '@/lib/monitoring-core';

interface MonitorModalProps {
  initialMonitor: Monitor | null;
  onClose: () => void;
  onSave: (data: {
    name: string;
    url: string;
    normalIntervalSec: number;
    timeoutMs: number;
    isPublic: boolean;
    regions: RegionCode[];
    sslWarnDays: number;
    keywordMode: KeywordValidationMode;
    keywordRule: string;
    alertDelaySec: number;
  }) => Promise<void>;
}

export function MonitorModal({ initialMonitor, onClose, onSave }: MonitorModalProps) {
  const [name, setName] = useState(initialMonitor?.name ?? '');
  const [url, setUrl] = useState(initialMonitor?.url ?? 'https://');
  const [normalIntervalSec, setNormalIntervalSec] = useState(
    initialMonitor?.normalIntervalSec ?? 60
  );
  const [timeoutMs, setTimeoutMs] = useState(initialMonitor?.timeoutMs ?? 8000);
  const [isPublic, setIsPublic] = useState(initialMonitor?.isPublic ?? true);
  const [regions, setRegions] = useState<RegionCode[]>(() => ensureMinRegions(initialMonitor?.regions));
  const [sslWarnDays, setSslWarnDays] = useState(Math.max(30, initialMonitor?.sslWarnDays ?? 30));
  const [keywordMode, setKeywordMode] = useState<KeywordValidationMode>(
    initialMonitor?.keywordMode ?? 'none'
  );
  const [keywordRule, setKeywordRule] = useState(initialMonitor?.keywordRule ?? '');
  const [alertDelaySec, setAlertDelaySec] = useState(initialMonitor?.alertDelaySec ?? 0);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  function toggleRegion(code: RegionCode) {
    setRegions((prev) => {
      if (prev.includes(code)) {
        // Never drop below the confirmation quorum.
        return prev.length > MIN_CONFIRM_REGIONS ? prev.filter((r) => r !== code) : prev;
      }
      return [...prev, code];
    });
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    const validationErr = validateMonitorInput(name, url);
    if (validationErr) {
      setError(validationErr);
      return;
    }
    if (regions.length < MIN_CONFIRM_REGIONS) {
      setError(`Select at least ${MIN_CONFIRM_REGIONS} regions — downtime is only confirmed when ${MIN_CONFIRM_REGIONS} regions fail at once.`);
      return;
    }
    if (keywordMode !== 'none' && !keywordRule.trim()) {
      setError('Enter a JSON key path or substring to validate in the HTTP response body.');
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await onSave({
        name,
        url,
        normalIntervalSec,
        timeoutMs,
        isPublic,
        regions,
        sslWarnDays,
        keywordMode,
        keywordRule: keywordMode === 'none' ? '' : keywordRule.trim(),
        alertDelaySec,
      });
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save monitor');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 backdrop-blur-[1px] p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="monitor-modal-title"
    >
      <div className="w-full max-w-lg max-h-[90vh] overflow-y-auto bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl shadow-lg p-6">
        <div className="flex items-center justify-between mb-5">
          <h2 id="monitor-modal-title" className="text-base font-semibold text-slate-900 dark:text-slate-100">
            {initialMonitor ? 'Edit Endpoint Monitor' : 'Add Website Monitor'}
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="p-2 rounded-lg text-slate-500 hover:text-slate-900 hover:bg-slate-100 dark:hover:text-slate-100 dark:hover:bg-slate-800 transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label htmlFor="mon-name" className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
              Service Name
            </label>
            <input
              id="mon-name"
              type="text"
              required
              maxLength={100}
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. Production Storefront"
              className="w-full px-3 py-2 text-sm bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-slate-900 dark:focus:ring-slate-200"
            />
          </div>

          <div>
            <label htmlFor="mon-url" className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
              Target Endpoint URL
            </label>
            <input
              id="mon-url"
              type="url"
              required
              maxLength={500}
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder="https://yourwebsite.com/health"
              className="w-full px-3 py-2 text-sm font-mono bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-slate-900 dark:focus:ring-slate-200"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label htmlFor="mon-interval" className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                Check Interval
              </label>
              <select
                id="mon-interval"
                value={normalIntervalSec}
                onChange={(e) => setNormalIntervalSec(Number(e.target.value))}
                className="w-full px-3 py-2 text-sm bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-slate-900 dark:focus:ring-slate-200"
              >
                <option value={30}>Every 30s</option>
                <option value={60}>Every 60s</option>
                <option value={180}>Every 3m</option>
                <option value={300}>Every 5m</option>
              </select>
            </div>

            <div>
              <label htmlFor="mon-timeout" className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                Timeout
              </label>
              <select
                id="mon-timeout"
                value={timeoutMs}
                onChange={(e) => setTimeoutMs(Number(e.target.value))}
                className="w-full px-3 py-2 text-sm bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-slate-900 dark:focus:ring-slate-200"
              >
                <option value={5000}>5,000 ms</option>
                <option value={8000}>8,000 ms</option>
                <option value={12000}>12,000 ms</option>
                <option value={15000}>15,000 ms</option>
              </select>
            </div>

            <div>
              <label htmlFor="mon-ssl-warn" className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                Flag SSL as expiring
              </label>
              <select
                id="mon-ssl-warn"
                value={sslWarnDays}
                onChange={(e) => setSslWarnDays(Number(e.target.value))}
                className="w-full px-3 py-2 text-sm bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-slate-900 dark:focus:ring-slate-200"
              >
                <option value={30}>30 days before (alerts at 30/15/7)</option>
                <option value={45}>45 days before</option>
                <option value={60}>60 days before</option>
                <option value={90}>90 days before</option>
              </select>
            </div>
          </div>

          <div>
            <div className="flex flex-wrap items-center justify-between gap-2 mb-1.5">
              <span className="text-xs font-medium text-slate-700 dark:text-slate-300">
                Global Probe Locations ({regions.length} selected · min {MIN_CONFIRM_REGIONS})
              </span>
              <button
                type="button"
                onClick={() => setRegions([...DEFAULT_REGIONS])}
                className="text-[11px] font-medium text-slate-700 dark:text-slate-300 hover:underline"
              >
                Select US + Europe + Asia
              </button>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              {GLOBAL_REGIONS.map((reg) => {
                const checked = regions.includes(reg.code);
                return (
                  <label
                    key={reg.code}
                    className={`flex items-center justify-between px-3 py-2 rounded-lg border text-xs cursor-pointer transition-colors ${
                      checked
                        ? 'border-slate-900 bg-slate-50 text-slate-900 dark:border-slate-200 dark:bg-slate-800/70 dark:text-slate-100'
                        : 'border-slate-200 bg-white text-slate-600 dark:border-slate-800 dark:bg-slate-950 dark:text-slate-400'
                    }`}
                  >
                    <span className="flex items-center gap-2">
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggleRegion(reg.code)}
                        className="w-3.5 h-3.5 rounded border-slate-300 dark:border-slate-700"
                      />
                      <span className="font-medium">{reg.label}</span>
                    </span>
                    <span className="text-[11px] text-slate-500 dark:text-slate-400">
                      {reg.city}
                    </span>
                  </label>
                );
              })}
            </div>
          </div>

          {/* JSON & Keyword Response Validation */}
          <div className="space-y-2.5">
            <span className="block text-xs font-medium text-slate-700 dark:text-slate-300">
              HTTP Response Body Validation
            </span>
            <div className="grid grid-cols-3 gap-1 p-1 bg-slate-100 dark:bg-slate-800 rounded-lg">
              {(
                [
                  { id: 'none', label: 'Status Code Only' },
                  { id: 'json_key', label: 'JSON Key' },
                  { id: 'substring', label: 'Substring' },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setKeywordMode(opt.id)}
                  className={`px-2 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                    keywordMode === opt.id
                      ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>

            {keywordMode !== 'none' && (
              <div className="space-y-1.5">
                <input
                  id="mon-keyword-rule"
                  type="text"
                  maxLength={200}
                  value={keywordRule}
                  onChange={(e) => setKeywordRule(e.target.value)}
                  placeholder={
                    keywordMode === 'json_key'
                      ? 'e.g. status=ok or data.userId'
                      : 'e.g. Service Healthy'
                  }
                  className="w-full px-3 py-2 text-xs font-mono bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-slate-900 dark:focus:ring-slate-200"
                />
                <p className="text-[11px] text-slate-500 dark:text-slate-400">
                  {keywordMode === 'json_key'
                    ? 'Verifies that the JSON dot-path key exists (e.g. meta.ok) or matches an expected value (e.g. status=healthy).'
                    : 'Verifies that the exact text substring appears inside the HTTP 2xx–3xx response body.'}
                </p>
              </div>
            )}
          </div>

          <div>
            <label htmlFor="mon-alert-delay" className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
              Send the DOWN alert
            </label>
            <select
              id="mon-alert-delay"
              value={alertDelaySec}
              onChange={(e) => setAlertDelaySec(Number(e.target.value))}
              className="w-full px-3 py-2 text-base sm:text-sm bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-slate-900 dark:focus:ring-slate-200"
            >
              {ALERT_DELAY_OPTIONS_SEC.map((sec) => (
                <option key={sec} value={sec}>
                  {sec === 0 ? 'Immediately when downtime is confirmed' : `Only if still down after ${formatDelay(sec)}`}
                </option>
              ))}
            </select>
            <p className="mt-1.5 text-[11px] text-slate-500 dark:text-slate-400">
              Short blips that recover within the delay are logged in History but send no alerts at all. Mute or maintenance windows can silence alerts entirely.
            </p>
          </div>

          <div className="rounded-lg bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-800 p-3 text-xs text-slate-600 dark:text-slate-300">
            Downtime is confirmed only when the site is unreachable from <span className="font-semibold text-slate-900 dark:text-slate-100">at least {MIN_CONFIRM_REGIONS} regions in the same probe round</span>; fewer failing regions are reported as degraded. Auto-pings every <span className="font-semibold text-slate-900 dark:text-slate-100">30 seconds</span> on outages, and checks SSL daily with SMS &amp; Slack alerts at <span className="font-semibold text-slate-900 dark:text-slate-100">30, 15, and 7 days</span> before expiration.
          </div>

          <label className="flex items-center gap-2.5 text-sm text-slate-700 dark:text-slate-300 cursor-pointer">
            <input
              type="checkbox"
              checked={isPublic}
              onChange={(e) => setIsPublic(e.target.checked)}
              className="w-4 h-4 rounded border-slate-300 dark:border-slate-700"
            />
            <span>Publish live status on public status page</span>
          </label>

          {error && (
            <p className="text-xs text-red-600 dark:text-red-400 font-medium">{error}</p>
          )}

          <div className="flex items-center justify-end gap-3 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 text-sm font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving}
              className="px-4 py-2 text-sm font-medium rounded-lg bg-slate-900 text-white hover:bg-slate-800 dark:bg-slate-100 dark:text-slate-900 dark:hover:bg-slate-200 disabled:opacity-50 transition-colors"
            >
              {saving ? 'Saving...' : initialMonitor ? 'Save Changes' : 'Create Monitor'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
