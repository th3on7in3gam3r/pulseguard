'use client';

import React, { useState, useSyncExternalStore } from 'react';
import { Check, Code2, Copy, ExternalLink, Link2 } from 'lucide-react';
import { StatusEmbedCard, type EmbedMode, type EmbedTheme } from '@/components/StatusEmbedCard';
import type { MaintenanceWindow, PublicStatusItem, PublicWorkspace } from '@/lib/types';

interface IframeEmbedGeneratorProps {
  ownerId: string;
  workspace: PublicWorkspace | null;
  items: PublicStatusItem[];
  activeMaintenance: MaintenanceWindow[];
}

function subscribeOrigin() {
  return () => {};
}

export function IframeEmbedGenerator({
  ownerId,
  workspace,
  items,
  activeMaintenance,
}: IframeEmbedGeneratorProps) {
  const [mode, setMode] = useState<EmbedMode>('card');
  const [theme, setTheme] = useState<EmbedTheme>('auto');
  const [showServices, setShowServices] = useState(true);
  const [widthPx, setWidthPx] = useState(420);
  const [heightPx, setHeightPx] = useState(340);
  const [copiedType, setCopiedType] = useState<'iframe' | 'url' | null>(null);

  const origin = useSyncExternalStore(
    subscribeOrigin,
    () => window.location.origin,
    () => ''
  );

  function handleModeChange(nextMode: EmbedMode) {
    setMode(nextMode);
    if (nextMode === 'badge') {
      setWidthPx(340);
      setHeightPx(64);
    } else {
      setWidthPx(420);
      setHeightPx(showServices ? 340 : 210);
    }
  }

  function handleToggleServices(checked: boolean) {
    setShowServices(checked);
    if (mode === 'card') {
      setHeightPx(checked ? 340 : 210);
    }
  }

  const queryParams = new URLSearchParams();
  queryParams.set('mode', mode);
  if (theme !== 'auto') queryParams.set('theme', theme);
  if (mode === 'card' && !showServices) queryParams.set('compact', 'true');

  const relativeEmbedUrl = `/status/${ownerId}/embed?${queryParams.toString()}`;
  const fullEmbedUrl = origin ? `${origin}${relativeEmbedUrl}` : relativeEmbedUrl;

  const safeTitle = (workspace?.pageTitle || 'Service Status').replace(/"/g, '&quot;');
  const clampedW = Math.min(800, Math.max(240, Number(widthPx) || 340));
  const clampedH = Math.min(640, Math.max(48, Number(heightPx) || 64));

  const iframeCode = `<iframe\n  src="${fullEmbedUrl}"\n  width="${clampedW}"\n  height="${clampedH}"\n  style="border:0;border-radius:${mode === 'badge' ? 8 : 12}px;overflow:hidden;"\n  loading="lazy"\n  title="${safeTitle} — Live Uptime"\n></iframe>`;

  function copyText(value: string, type: 'iframe' | 'url') {
    if (typeof navigator !== 'undefined' && navigator.clipboard) {
      navigator.clipboard.writeText(value);
      setCopiedType(type);
      setTimeout(() => setCopiedType(null), 2000);
    }
  }

  return (
    <section
      aria-label="Iframe Embed Code Generator"
      className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6"
    >
      <div className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-200 dark:border-slate-800 pb-4 mb-6">
        <div>
          <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
            Iframe Embed Generator
          </h3>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
            Customize a live status badge or summary card and copy the HTML iframe snippet for your website, docs, or blog.
          </p>
        </div>

        <a
          href={relativeEmbedUrl}
          target="_blank"
          rel="noreferrer"
          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors whitespace-nowrap"
        >
          <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
          <span>Open Standalone Embed</span>
        </a>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
        {/* Configuration & Generated Snippet */}
        <div className="lg:col-span-6 space-y-5">
          {/* Style & Theme Controls */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <span className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                Embed Layout
              </span>
              <div className="grid grid-cols-2 gap-1 p-1 bg-slate-100 dark:bg-slate-800 rounded-lg">
                {(
                  [
                    { id: 'card', label: 'Summary Card' },
                    { id: 'badge', label: 'Status Badge' },
                  ] as const
                ).map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => handleModeChange(opt.id)}
                    className={`px-2.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                      mode === opt.id
                        ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                        : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            <div>
              <span className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                Color Theme
              </span>
              <div className="grid grid-cols-3 gap-1 p-1 bg-slate-100 dark:bg-slate-800 rounded-lg">
                {(
                  [
                    { id: 'auto', label: 'Auto' },
                    { id: 'light', label: 'Light' },
                    { id: 'dark', label: 'Dark' },
                  ] as const
                ).map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setTheme(opt.id)}
                    className={`px-2 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                      theme === opt.id
                        ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                        : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* Dimensions & Card Options */}
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 items-end">
            <div>
              <label
                htmlFor="embed-width-px"
                className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
              >
                Width (px)
              </label>
              <input
                id="embed-width-px"
                type="number"
                min={240}
                max={800}
                value={widthPx}
                onChange={(e) => setWidthPx(Number(e.target.value))}
                className="w-full px-3 py-1.5 text-xs font-mono tabular-nums bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100"
              />
            </div>

            <div>
              <label
                htmlFor="embed-height-px"
                className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
              >
                Height (px)
              </label>
              <input
                id="embed-height-px"
                type="number"
                min={48}
                max={640}
                value={heightPx}
                onChange={(e) => setHeightPx(Number(e.target.value))}
                className="w-full px-3 py-1.5 text-xs font-mono tabular-nums bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100"
              />
            </div>

            {mode === 'card' && (
              <label className="flex items-center gap-2 pb-1.5 text-xs text-slate-700 dark:text-slate-300 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={showServices}
                  onChange={(e) => handleToggleServices(e.target.checked)}
                  className="rounded border-slate-300 dark:border-slate-700"
                />
                <span>Show service list</span>
              </label>
            )}
          </div>

          {/* Generated HTML Snippet */}
          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-medium text-slate-700 dark:text-slate-300 inline-flex items-center gap-1.5">
                <Code2 className="w-3.5 h-3.5" aria-hidden="true" />
                <span>HTML Iframe Code</span>
              </span>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => copyText(fullEmbedUrl, 'url')}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium rounded-md border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors"
                >
                  {copiedType === 'url' ? (
                    <Check className="w-3 h-3 text-emerald-600" aria-hidden="true" />
                  ) : (
                    <Link2 className="w-3 h-3" aria-hidden="true" />
                  )}
                  <span>{copiedType === 'url' ? 'URL Copied' : 'Copy URL'}</span>
                </button>

                <button
                  type="button"
                  onClick={() => copyText(iframeCode, 'iframe')}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium rounded-md bg-slate-900 text-white hover:bg-slate-800 dark:bg-slate-100 dark:text-slate-900 dark:hover:bg-slate-200 transition-colors"
                >
                  {copiedType === 'iframe' ? (
                    <Check className="w-3 h-3 text-emerald-400 dark:text-emerald-700" aria-hidden="true" />
                  ) : (
                    <Copy className="w-3 h-3" aria-hidden="true" />
                  )}
                  <span>{copiedType === 'iframe' ? 'Snippet Copied' : 'Copy Iframe'}</span>
                </button>
              </div>
            </div>

            <pre className="p-3.5 text-[11px] font-mono leading-relaxed bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-lg overflow-x-auto text-slate-700 dark:text-slate-300">
              {iframeCode}
            </pre>
          </div>
        </div>

        {/* Live Interactive Embed Preview */}
        <div className="lg:col-span-6 space-y-2">
          <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
            <span className="font-medium text-slate-700 dark:text-slate-300">Live Preview</span>
            <span className="font-mono tabular-nums">
              {clampedW} × {clampedH} px · {mode === 'badge' ? 'Badge' : 'Card'}
            </span>
          </div>

          <div
            className={`min-h-[220px] rounded-xl border p-6 flex items-center justify-center transition-colors ${
              theme === 'dark'
                ? 'bg-slate-950 border-slate-800'
                : theme === 'light'
                  ? 'bg-slate-50 border-slate-200'
                  : 'bg-slate-50 dark:bg-slate-950/70 border-slate-200 dark:border-slate-800'
            }`}
          >
            <StatusEmbedCard
              ownerId={ownerId}
              preloadedWorkspace={workspace}
              preloadedItems={items}
              preloadedMaintenance={activeMaintenance}
              mode={mode}
              theme={theme}
              compact={mode === 'card' && !showServices}
            />
          </div>
        </div>
      </div>
    </section>
  );
}
