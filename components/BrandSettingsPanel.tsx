'use client';

import React, { useRef, useState } from 'react';
import Image from 'next/image';
import {
  Check,
  Copy,
  ExternalLink,
  ImagePlus,
  RotateCcw,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { auth } from '@/lib/firebase';
import { updateWorkspaceBranding } from '@/lib/monitor-store';
import { StatusIndicator } from '@/components/StatusBadge';
import {
  BLUEPRINT_LIMITS,
  BRAND_ACCENT_PRESETS,
  DEFAULT_STATUS_COLORS,
  type PublicWorkspace,
} from '@/lib/types';

interface BrandSettingsPanelProps {
  ownerId: string;
  pageTitle: string;
  isPublic: boolean;
  logoUrl: string;
  accentColor: string;
  operationalColor: string;
  degradedColor: string;
  outageColor: string;
  onDraftChange: (next: Partial<PublicWorkspace>) => void;
  onSaved: (saved: PublicWorkspace) => void;
}

function sanitizeSvgFileText(rawSvg: string): string | null {
  const startIdx = rawSvg.indexOf('<svg');
  const endIdx = rawSvg.lastIndexOf('</svg>');
  if (startIdx === -1 || endIdx === -1 || endIdx <= startIdx) return null;
  const cleaned = rawSvg
    .slice(startIdx, endIdx + '</svg>'.length)
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<foreignObject[\s\S]*?<\/foreignObject>/gi, '')
    .replace(/<iframe[\s\S]*?<\/iframe>/gi, '')
    .replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/javascript:/gi, '');
  const base64 =
    typeof window !== 'undefined'
      ? window.btoa(unescape(encodeURIComponent(cleaned)))
      : '';
  return base64 ? `data:image/svg+xml;base64,${base64}` : null;
}

async function compressRasterLogo(file: File): Promise<string> {
  const dataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Failed to read image file'));
    reader.readAsDataURL(file);
  });

  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new window.Image();
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error('Unsupported or corrupted image file'));
    el.src = dataUrl;
  });

  const maxSize = 128;
  const scale = Math.min(1, maxSize / Math.max(img.width || maxSize, img.height || maxSize));
  const targetW = Math.max(16, Math.round((img.width || maxSize) * scale));
  const targetH = Math.max(16, Math.round((img.height || maxSize) * scale));

  const canvas = document.createElement('canvas');
  canvas.width = targetW;
  canvas.height = targetH;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas image processing unavailable');
  ctx.drawImage(img, 0, 0, targetW, targetH);

  let encoded = canvas.toDataURL('image/png');
  if (encoded.length > BLUEPRINT_LIMITS.MAX_LOGO_URL_LEN) {
    encoded = canvas.toDataURL('image/webp', 0.85);
  }
  if (encoded.length > BLUEPRINT_LIMITS.MAX_LOGO_URL_LEN) {
    encoded = canvas.toDataURL('image/jpeg', 0.82);
  }
  if (encoded.length > BLUEPRINT_LIMITS.MAX_LOGO_URL_LEN) {
    throw new Error('Image is still too large after compression. Choose a simpler icon under 64 KB.');
  }
  return encoded;
}

export function BrandSettingsPanel({
  ownerId,
  pageTitle,
  isPublic,
  logoUrl,
  accentColor,
  operationalColor,
  degradedColor,
  outageColor,
  onDraftChange,
  onSaved,
}: BrandSettingsPanelProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [logoPrompt, setLogoPrompt] = useState('');
  const [generatingLogo, setGeneratingLogo] = useState(false);
  const [saving, setSaving] = useState(false);
  const [savedNotice, setSavedNotice] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const normalizeHex = (val: string, fallback: string) =>
    BLUEPRINT_LIMITS.HEX_COLOR_REGEX.test(val.trim()) ? val.trim().toUpperCase() : fallback;

  const normalizedHex = normalizeHex(accentColor, '#0F172A');
  const normalizedOperational = normalizeHex(operationalColor, DEFAULT_STATUS_COLORS.operational);
  const normalizedDegraded = normalizeHex(degradedColor, DEFAULT_STATUS_COLORS.degraded);
  const normalizedOutage = normalizeHex(outageColor, DEFAULT_STATUS_COLORS.outage);

  async function handleLogoUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setError(null);
    setSavedNotice(false);
    try {
      let nextLogo = '';
      if (file.type === 'image/svg+xml' || file.name.toLowerCase().endsWith('.svg')) {
        const text = await file.text();
        const svgUri = sanitizeSvgFileText(text);
        if (!svgUri || svgUri.length > BLUEPRINT_LIMITS.MAX_LOGO_URL_LEN) {
          throw new Error('SVG must be valid markup under 64 KB.');
        }
        nextLogo = svgUri;
      } else {
        nextLogo = await compressRasterLogo(file);
      }
      onDraftChange({ logoUrl: nextLogo });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Logo upload failed');
    }
  }

  async function handleGenerateLogo() {
    const user = auth.currentUser;
    if (!user) {
      setError('Sign in with a verified account to generate a logo.');
      return;
    }

    setGeneratingLogo(true);
    setError(null);
    setSavedNotice(false);
    try {
      const idToken = await user.getIdToken();
      const res = await fetch('/api/branding/logo', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({
          brandName: pageTitle || 'Service Status',
          prompt: logoPrompt,
          accentColor: normalizedHex,
        }),
      });
      const payload = (await res.json()) as { logoUrl?: string; error?: string };
      if (!res.ok || !payload.logoUrl) {
        throw new Error(payload.error || `Logo generator failed (${res.status})`);
      }
      onDraftChange({ logoUrl: payload.logoUrl });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to generate custom logo');
    } finally {
      setGeneratingLogo(false);
    }
  }

  async function handleSaveBrandSettings(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (!BLUEPRINT_LIMITS.HEX_COLOR_REGEX.test(accentColor.trim())) {
      setError('Accent color must be a valid 6-digit hex color (e.g. #2563EB).');
      return;
    }
    if (
      !BLUEPRINT_LIMITS.HEX_COLOR_REGEX.test(operationalColor.trim()) ||
      !BLUEPRINT_LIMITS.HEX_COLOR_REGEX.test(degradedColor.trim()) ||
      !BLUEPRINT_LIMITS.HEX_COLOR_REGEX.test(outageColor.trim())
    ) {
      setError('Operational, degraded, and outage colors must be valid 6-digit hex codes (e.g. #059669).');
      return;
    }
    const cleanTitle = pageTitle.trim().slice(0, BLUEPRINT_LIMITS.MAX_NAME_LEN) || 'System Status';

    setSaving(true);
    try {
      await updateWorkspaceBranding({
        ownerId,
        pageTitle: cleanTitle,
        isPublic,
        logoUrl,
        accentColor: normalizedHex,
        operationalColor: normalizedOperational,
        degradedColor: normalizedDegraded,
        outageColor: normalizedOutage,
      });
      onSaved({
        ownerId,
        pageTitle: cleanTitle,
        isPublic,
        logoUrl,
        accentColor: normalizedHex,
        operationalColor: normalizedOperational,
        degradedColor: normalizedDegraded,
        outageColor: normalizedOutage,
      });
      setSavedNotice(true);
      setTimeout(() => setSavedNotice(false), 2500);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save brand settings');
    } finally {
      setSaving(false);
    }
  }

  function handleCopyShareUrl() {
    const origin = typeof window !== 'undefined' ? window.location.origin : '';
    const shareUrl = `${origin}/status/${ownerId}`;
    if (typeof navigator !== 'undefined' && navigator.clipboard) {
      navigator.clipboard.writeText(shareUrl);
      setCopiedLink(true);
      setTimeout(() => setCopiedLink(false), 2000);
    }
  }

  return (
    <section
      aria-label="Brand Settings"
      className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-6"
    >
      <div className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-200 dark:border-slate-800 pb-4">
        <div>
          <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
            Brand Settings
          </h3>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
            Customize your public status page title, upload or generate a brand logo, and choose an accent color.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={handleCopyShareUrl}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors whitespace-nowrap"
          >
            {copiedLink ? (
              <Check className="w-3.5 h-3.5 text-emerald-600" aria-hidden="true" />
            ) : (
              <Copy className="w-3.5 h-3.5" aria-hidden="true" />
            )}
            <span>{copiedLink ? 'Copied Share URL' : 'Copy Public Link'}</span>
          </button>

          <a
            href={`/status/${ownerId}`}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors whitespace-nowrap"
          >
            <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Open Standalone Page</span>
          </a>
        </div>
      </div>

      <form onSubmit={handleSaveBrandSettings} className="space-y-6">
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* Title & Visibility */}
          <div className="lg:col-span-5 space-y-4">
            <div>
              <label
                htmlFor="status-page-title"
                className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5"
              >
                Public Status Page Title
              </label>
              <input
                id="status-page-title"
                type="text"
                maxLength={100}
                value={pageTitle}
                onChange={(e) => {
                  setSavedNotice(false);
                  onDraftChange({ pageTitle: e.target.value });
                }}
                placeholder="Your Service Status"
                className="w-full px-3 py-2 text-sm bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100"
              />
            </div>

            <div>
              <span className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-2">
                Accent Color
              </span>
              <div className="flex flex-wrap items-center gap-2">
                {BRAND_ACCENT_PRESETS.map((preset) => {
                  const active = normalizedHex === preset.hex;
                  return (
                    <button
                      key={preset.hex}
                      type="button"
                      onClick={() => {
                        setSavedNotice(false);
                        onDraftChange({ accentColor: preset.hex });
                      }}
                      title={`${preset.label} (${preset.hex})`}
                      aria-label={`Select ${preset.label} accent color`}
                      style={{ backgroundColor: preset.hex }}
                      className={`w-7 h-7 rounded-md border transition-transform ${
                        active
                          ? 'ring-2 ring-offset-2 ring-slate-900 dark:ring-slate-100 dark:ring-offset-slate-900 scale-105 border-white'
                          : 'border-black/15 hover:scale-105'
                      }`}
                    />
                  );
                })}

                <div className="flex items-center gap-1.5 pl-1">
                  <input
                    type="color"
                    aria-label="Custom accent color picker"
                    value={normalizedHex}
                    onChange={(e) => {
                      setSavedNotice(false);
                      onDraftChange({ accentColor: e.target.value.toUpperCase() });
                    }}
                    className="w-7 h-7 p-0 border border-slate-200 dark:border-slate-700 rounded cursor-pointer bg-transparent"
                  />
                  <input
                    type="text"
                    aria-label="Accent color hex code"
                    maxLength={7}
                    value={accentColor}
                    onChange={(e) => {
                      setSavedNotice(false);
                      onDraftChange({ accentColor: e.target.value.toUpperCase() });
                    }}
                    className="w-22 px-2 py-1 text-xs font-mono tabular-nums bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-700 rounded-md text-slate-900 dark:text-slate-100"
                  />
                </div>
              </div>
            </div>

            <label className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer pt-1">
              <input
                type="checkbox"
                checked={isPublic}
                onChange={(e) => {
                  setSavedNotice(false);
                  onDraftChange({ isPublic: e.target.checked });
                }}
                className="rounded border-slate-300 dark:border-slate-700"
              />
              <span>Publish public status page &amp; embeds</span>
            </label>
          </div>

          {/* Logo Upload or AI Generation */}
          <div className="lg:col-span-7 space-y-4">
            <span className="block text-xs font-medium text-slate-700 dark:text-slate-300">
              Brand Logo (Upload or Generate)
            </span>

            <div className="flex flex-wrap items-center gap-4">
              <div className="w-16 h-16 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 flex items-center justify-center overflow-hidden shrink-0">
                {logoUrl ? (
                  <Image
                    src={logoUrl}
                    alt={`${pageTitle || 'Brand'} custom logo`}
                    width={48}
                    height={48}
                    referrerPolicy="no-referrer"
                    className="w-12 h-12 object-contain"
                  />
                ) : (
                  <span
                    style={{ backgroundColor: normalizedHex }}
                    className="w-10 h-10 rounded-lg text-white font-bold text-sm flex items-center justify-center"
                  >
                    {(pageTitle || 'S').trim().slice(0, 2).toUpperCase()}
                  </span>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="image/png,image/jpeg,image/webp,image/svg+xml"
                  onChange={handleLogoUpload}
                  className="hidden"
                />
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors"
                >
                  <ImagePlus className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Upload Logo</span>
                </button>

                {logoUrl && (
                  <button
                    type="button"
                    onClick={() => {
                      setSavedNotice(false);
                      onDraftChange({ logoUrl: '' });
                    }}
                    className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-400 hover:text-red-600 hover:bg-red-50 dark:hover:bg-red-950/30 transition-colors"
                  >
                    <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>Remove</span>
                  </button>
                )}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <input
                type="text"
                maxLength={200}
                value={logoPrompt}
                onChange={(e) => setLogoPrompt(e.target.value)}
                placeholder="Logo style prompt (e.g. Minimalist radar shield mark)"
                aria-label="Custom logo generation prompt"
                className="flex-1 min-w-[210px] px-3 py-2 text-xs bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100"
              />
              <button
                type="button"
                onClick={handleGenerateLogo}
                disabled={generatingLogo}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-800 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50 transition-colors whitespace-nowrap"
              >
                <Sparkles className="w-3.5 h-3.5" aria-hidden="true" />
                <span>{generatingLogo ? 'Generating...' : 'Generate Custom Logo'}</span>
              </button>
            </div>
            <p className="text-[11px] text-slate-500 dark:text-slate-400">
              Accepts PNG, JPEG, WebP, or SVG files (auto-resized under 64 KB), or generates a custom vector mark in your accent color.
            </p>
          </div>
        </div>

        {/* Custom Status Badge Colors */}
        <div className="pt-5 border-t border-slate-200 dark:border-slate-800 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <span className="block text-xs font-semibold text-slate-800 dark:text-slate-200">
                Status Badge Colors
              </span>
              <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                Pick custom hex codes for operational, degraded, and outage status indicators across your public page and embeds.
              </p>
            </div>
            <button
              type="button"
              onClick={() => {
                setSavedNotice(false);
                onDraftChange({
                  operationalColor: DEFAULT_STATUS_COLORS.operational,
                  degradedColor: DEFAULT_STATUS_COLORS.degraded,
                  outageColor: DEFAULT_STATUS_COLORS.outage,
                });
              }}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-[11px] font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors whitespace-nowrap"
            >
              <RotateCcw className="w-3 h-3" aria-hidden="true" />
              <span>Reset Status Colors</span>
            </button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            {(
              [
                {
                  key: 'operationalColor' as const,
                  label: 'Operational Badge',
                  status: 'up' as const,
                  raw: operationalColor,
                  normalized: normalizedOperational,
                  previewColors: { operational: normalizedOperational },
                },
                {
                  key: 'degradedColor' as const,
                  label: 'Degraded Badge',
                  status: 'degraded' as const,
                  raw: degradedColor,
                  normalized: normalizedDegraded,
                  previewColors: { degraded: normalizedDegraded },
                },
                {
                  key: 'outageColor' as const,
                  label: 'Outage Badge',
                  status: 'down' as const,
                  raw: outageColor,
                  normalized: normalizedOutage,
                  previewColors: { outage: normalizedOutage },
                },
              ] as const
            ).map((item) => (
              <div
                key={item.key}
                className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/50 p-3 space-y-2.5"
              >
                <div className="flex items-center justify-between gap-2">
                  <label
                    htmlFor={`status-color-${item.key}`}
                    className="text-xs font-medium text-slate-700 dark:text-slate-300"
                  >
                    {item.label}
                  </label>
                  <StatusIndicator
                    status={item.status}
                    customColors={item.previewColors}
                  />
                </div>

                <div className="flex items-center gap-2">
                  <input
                    type="color"
                    aria-label={`${item.label} color picker`}
                    value={item.normalized}
                    onChange={(e) => {
                      setSavedNotice(false);
                      onDraftChange({ [item.key]: e.target.value.toUpperCase() });
                    }}
                    className="w-8 h-8 p-0 border border-slate-200 dark:border-slate-700 rounded cursor-pointer bg-transparent shrink-0"
                  />
                  <input
                    id={`status-color-${item.key}`}
                    type="text"
                    maxLength={7}
                    value={item.raw}
                    onChange={(e) => {
                      setSavedNotice(false);
                      onDraftChange({ [item.key]: e.target.value.toUpperCase() });
                    }}
                    placeholder={item.normalized}
                    className="flex-1 min-w-0 px-2.5 py-1.5 text-xs font-mono tabular-nums bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-md text-slate-900 dark:text-slate-100"
                  />
                </div>
              </div>
            ))}
          </div>
        </div>

        {error && (
          <p className="text-xs text-red-600 dark:text-red-400 font-medium">{error}</p>
        )}

        <div className="flex flex-wrap items-center justify-between gap-3 pt-4 border-t border-slate-200 dark:border-slate-800">
          <span className="text-xs text-slate-500 dark:text-slate-400">
            {savedNotice
              ? 'Brand settings saved and live on public status page & embeds.'
              : 'Changes preview below immediately; save to publish publicly.'}
          </span>
          <button
            type="submit"
            disabled={saving}
            style={{ backgroundColor: normalizedHex }}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium rounded-lg text-white hover:opacity-90 disabled:opacity-50 transition-opacity whitespace-nowrap"
          >
            {savedNotice && <Check className="w-3.5 h-3.5" aria-hidden="true" />}
            <span>{saving ? 'Saving...' : savedNotice ? 'Brand Saved' : 'Save Brand Settings'}</span>
          </button>
        </div>
      </form>
    </section>
  );
}
