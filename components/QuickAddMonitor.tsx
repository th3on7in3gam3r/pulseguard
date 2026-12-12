'use client';

import React, { useState } from 'react';
import { Plus, SlidersHorizontal } from 'lucide-react';
import { parseQuickUrl } from '@/lib/quick-add';

/** One-field "paste a URL → monitored" flow. Advanced settings stay in the full modal. */
export function QuickAddMonitor({
  onQuickAdd,
  onOpenAdvanced,
  existingUrls,
}: {
  onQuickAdd: (url: string, name: string) => Promise<void>;
  onOpenAdvanced: () => void;
  existingUrls: string[];
}) {
  const [value, setValue] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [added, setAdded] = useState<string | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const parsed = parseQuickUrl(value);
    if ('error' in parsed) {
      setError(parsed.error);
      return;
    }
    if (existingUrls.some((u) => u.replace(/\/+$/, '') === parsed.url.replace(/\/+$/, ''))) {
      setError('You already monitor that URL.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await onQuickAdd(parsed.url, parsed.name);
      setValue('');
      setAdded(parsed.name);
      setTimeout(() => setAdded(null), 4000);
    } catch (err) {
      setError(err instanceof Error ? err.message.slice(0, 200) : 'Could not add monitor');
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-3 space-y-2">
      <div className="flex gap-2">
        <label htmlFor="quick-add-url" className="sr-only">
          Website to monitor
        </label>
        <input
          id="quick-add-url"
          type="text"
          inputMode="url"
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
          value={value}
          onChange={(e) => {
            setValue(e.target.value);
            setError(null);
          }}
          placeholder="Paste a URL, e.g. mysite.com"
          className="flex-1 min-w-0 px-3 py-2.5 text-base sm:text-sm bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-slate-900 dark:focus:ring-slate-200"
        />
        <button
          type="submit"
          disabled={busy}
          className="inline-flex items-center gap-1.5 px-4 py-2.5 text-sm sm:text-xs font-semibold rounded-lg bg-slate-900 text-white hover:bg-slate-800 dark:bg-slate-100 dark:text-slate-900 dark:hover:bg-slate-200 disabled:opacity-60 shrink-0"
        >
          <Plus className="w-4 h-4 sm:w-3.5 sm:h-3.5" />
          <span>{busy ? 'Adding…' : 'Add'}</span>
        </button>
        <button
          type="button"
          onClick={onOpenAdvanced}
          aria-label="Add with advanced settings"
          title="Advanced settings"
          className="inline-flex items-center justify-center w-11 sm:w-9 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 shrink-0"
        >
          <SlidersHorizontal className="w-4 h-4 sm:w-3.5 sm:h-3.5" />
        </button>
      </div>
      {error ? (
        <p className="text-xs text-red-600 dark:text-red-400 px-1">{error}</p>
      ) : added ? (
        <p className="text-xs text-emerald-700 dark:text-emerald-400 px-1">Added {added} — first check running from 3 regions.</p>
      ) : (
        <p className="text-[11px] text-slate-500 dark:text-slate-400 px-1">
          Checks every 60s from US East, EU Central and AP Northeast · SSL scanned daily · tweak later in Edit.
        </p>
      )}
    </form>
  );
}
