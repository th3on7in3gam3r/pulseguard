'use client';

import React, { useEffect, useRef, useState } from 'react';
import { BellOff, BellRing, MoreHorizontal, Pause, Pencil, Play, Trash2, X, Zap } from 'lucide-react';
import { MUTE_FOREVER_MS, MUTE_OPTIONS, isMonitorMuted } from '@/lib/monitoring-core';
import type { Monitor } from '@/lib/types';

export interface MonitorActionHandlers {
  onCheck: (m: Monitor) => void;
  onToggleSimulate: (m: Monitor) => void;
  onMute: (m: Monitor, untilMs: number) => void;
  onTogglePause: (m: Monitor) => void;
  onEdit: (m: Monitor) => void;
  onDelete: (m: Monitor) => void;
}

/**
 * "⋯" menu with every per-monitor action. Renders as a dropdown on desktop and a
 * bottom sheet on phones. Delete needs a second tap.
 */
export function MonitorActionsMenu({
  monitor,
  nowMs,
  busy,
  handlers,
}: {
  monitor: Monitor;
  nowMs: number;
  busy: boolean;
  handlers: MonitorActionHandlers;
}) {
  const [open, setOpen] = useState(false);
  const [view, setView] = useState<'main' | 'mute' | 'confirmDelete'>('main');
  const ref = useRef<HTMLDivElement>(null);
  const btnRef = useRef<HTMLButtonElement>(null);
  // Desktop: pin the dropdown to the viewport so scrolling tables can't clip it.
  const [pos, setPos] = useState<React.CSSProperties | undefined>(undefined);
  const openMenu = () => {
    const r = btnRef.current?.getBoundingClientRect();
    if (r && window.matchMedia('(min-width: 640px)').matches) {
      const below = window.innerHeight - r.bottom > 340;
      setPos({
        position: 'fixed',
        right: Math.max(8, window.innerWidth - r.right),
        ...(below ? { top: r.bottom + 6 } : { bottom: window.innerHeight - r.top + 6 }),
      });
    } else {
      setPos(undefined);
    }
    setOpen(true);
  };
  const muted = isMonitorMuted(monitor.mutedUntilMs, nowMs);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const close = () => {
    setOpen(false);
    setView('main');
  };
  const run = (fn: () => void) => () => {
    fn();
    close();
  };

  const item =
    'w-full flex items-center gap-3 px-4 py-3 sm:py-2.5 text-sm sm:text-xs text-left text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-40';

  return (
    <div ref={ref} className="relative inline-block text-left" onClick={(e) => e.stopPropagation()}>
      <button
        ref={btnRef}
        type="button"
        onClick={() => (open ? close() : openMenu())}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`More actions for ${monitor.name}`}
        className="inline-flex items-center justify-center w-9 h-9 sm:w-8 sm:h-8 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
      >
        <MoreHorizontal className="w-4 h-4" />
      </button>

      {open && (
        <>
          <div className="fixed inset-0 z-40 bg-slate-950/40 sm:hidden" onClick={close} aria-hidden="true" />
          <div
            role="menu"
            style={pos}
            className="fixed inset-x-0 bottom-0 z-50 rounded-t-2xl pb-[max(env(safe-area-inset-bottom),12px)] sm:pb-1 sm:inset-x-auto sm:bottom-auto sm:w-60 sm:rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-xl overflow-hidden"
          >
            <div className="sm:hidden flex items-center justify-between px-4 pt-3 pb-2 border-b border-slate-100 dark:border-slate-800">
              <span className="text-sm font-semibold truncate">{monitor.name}</span>
              <button type="button" onClick={close} aria-label="Close" className="p-1.5 -mr-1.5">
                <X className="w-4 h-4" />
              </button>
            </div>

            {view === 'main' && (
              <div className="py-1">
                <button type="button" className={item} disabled={busy || monitor.status === 'paused'} onClick={run(() => handlers.onCheck(monitor))}>
                  <Play className="w-4 h-4 sm:w-3.5 sm:h-3.5" /> Check now
                </button>
                <button type="button" className={item} disabled={busy} onClick={run(() => handlers.onToggleSimulate(monitor))}>
                  <Zap className="w-4 h-4 sm:w-3.5 sm:h-3.5" /> {monitor.simulatedDown ? 'End test outage' : 'Test outage (fake down)'}
                </button>
                {muted ? (
                  <button type="button" className={item} onClick={run(() => handlers.onMute(monitor, 0))}>
                    <BellRing className="w-4 h-4 sm:w-3.5 sm:h-3.5" /> Unmute alerts
                  </button>
                ) : (
                  <button type="button" className={item} onClick={() => setView('mute')}>
                    <BellOff className="w-4 h-4 sm:w-3.5 sm:h-3.5" /> Mute alerts…
                  </button>
                )}
                <button type="button" className={item} onClick={run(() => handlers.onTogglePause(monitor))}>
                  {monitor.status === 'paused' ? (
                    <>
                      <Play className="w-4 h-4 sm:w-3.5 sm:h-3.5" /> Resume monitoring
                    </>
                  ) : (
                    <>
                      <Pause className="w-4 h-4 sm:w-3.5 sm:h-3.5" /> Pause monitoring
                    </>
                  )}
                </button>
                <button type="button" className={item} onClick={run(() => handlers.onEdit(monitor))}>
                  <Pencil className="w-4 h-4 sm:w-3.5 sm:h-3.5" /> Edit settings
                </button>
                <div className="my-1 border-t border-slate-100 dark:border-slate-800" />
                <button
                  type="button"
                  className={`${item} text-red-600 dark:text-red-400`}
                  onClick={() => setView('confirmDelete')}
                >
                  <Trash2 className="w-4 h-4 sm:w-3.5 sm:h-3.5" /> Delete monitor…
                </button>
              </div>
            )}

            {view === 'mute' && (
              <div className="py-1">
                <div className="px-4 py-2 text-[11px] text-slate-500 dark:text-slate-400">
                  Checks and incidents continue; no alerts are sent.
                </div>
                {MUTE_OPTIONS.map((opt) => (
                  <button
                    key={opt.label}
                    type="button"
                    className={item}
                    onClick={run(() => handlers.onMute(monitor, opt.ms === 'forever' ? MUTE_FOREVER_MS : Date.now() + opt.ms))}
                  >
                    <BellOff className="w-4 h-4 sm:w-3.5 sm:h-3.5" /> {opt.label}
                  </button>
                ))}
                <button type="button" className={`${item} text-slate-500`} onClick={() => setView('main')}>
                  Back
                </button>
              </div>
            )}

            {view === 'confirmDelete' && (
              <div className="p-4 space-y-3">
                <p className="text-sm sm:text-xs text-slate-700 dark:text-slate-300">
                  Delete <strong>{monitor.name}</strong>? Its check history stops being shown. This can&apos;t be undone.
                </p>
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => setView('main')}
                    className="flex-1 px-3 py-2.5 sm:py-2 text-sm sm:text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={run(() => handlers.onDelete(monitor))}
                    className="flex-1 px-3 py-2.5 sm:py-2 text-sm sm:text-xs font-semibold rounded-lg bg-red-600 text-white hover:bg-red-700"
                  >
                    Delete
                  </button>
                </div>
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}
