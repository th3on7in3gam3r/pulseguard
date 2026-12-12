'use client';

import React, { useState, useSyncExternalStore } from 'react';
import {
  Ban,
  Check,
  Copy,
  KeyRound,
  Play,
  Plus,
  ShieldCheck,
  Trash2,
  X,
} from 'lucide-react';
import {
  createReadOnlyApiToken,
  deleteApiTokenRecord,
  revokeReadOnlyApiToken,
} from '@/lib/monitor-store';
import { BLUEPRINT_LIMITS, type ApiToken, type Monitor } from '@/lib/types';

interface ApiTokensPanelProps {
  ownerId: string;
  apiTokens: ApiToken[];
  monitors: Monitor[];
}

function subscribeOrigin() {
  return () => {};
}

export function ApiTokensPanel({
  ownerId,
  apiTokens,
  monitors,
}: ApiTokensPanelProps) {
  const [tokenName, setTokenName] = useState('');
  const [creating, setCreating] = useState(false);
  const [revokingId, setRevokingId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [revealedToken, setRevealedToken] = useState<{
    name: string;
    token: string;
  } | null>(null);
  const [copiedTarget, setCopiedTarget] = useState<'token' | 'prom' | 'curl' | null>(null);
  const [testingScrape, setTestingScrape] = useState(false);
  const [scrapePreview, setScrapePreview] = useState<{
    status: number;
    body: string;
  } | null>(null);

  const origin = useSyncExternalStore(
    subscribeOrigin,
    () => window.location.origin,
    () => ''
  );

  const activeTokensCount = apiTokens.filter((t) => t.status === 'active').length;
  const hostValue = origin ? origin.replace(/^https?:\/\//, '') : 'your-pulseguard-host';
  const schemeValue = origin.startsWith('http://') ? 'http' : 'https';

  async function handleGenerateToken(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setScrapePreview(null);

    const cleanName = tokenName.trim();
    if (!cleanName) {
      setError('Enter a descriptive token label (e.g. Prometheus Production).');
      return;
    }

    setCreating(true);
    try {
      const result = await createReadOnlyApiToken({
        ownerId,
        name: cleanName,
        monitors,
        existingTokensCount: activeTokensCount,
      });
      setRevealedToken({
        name: cleanName,
        token: result.plaintextToken,
      });
      setTokenName('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to generate API token');
    } finally {
      setCreating(false);
    }
  }

  async function handleRevoke(token: ApiToken) {
    setError(null);
    setRevokingId(token.id);
    try {
      await revokeReadOnlyApiToken(token);
      if (revealedToken && token.tokenPrefix && revealedToken.token.startsWith(token.tokenPrefix.replace('...', ''))) {
        setScrapePreview(null);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to revoke API token');
    } finally {
      setRevokingId(null);
    }
  }

  async function handleDelete(token: ApiToken) {
    setError(null);
    setDeletingId(token.id);
    try {
      await deleteApiTokenRecord(token);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete token record');
    } finally {
      setDeletingId(null);
    }
  }

  async function handleTestScrape() {
    if (!revealedToken) return;
    setTestingScrape(true);
    setError(null);
    try {
      const res = await fetch('/api/metrics', {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${revealedToken.token}`,
        },
        cache: 'no-store',
      });
      const text = await res.text();
      setScrapePreview({
        status: res.status,
        body: text,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to reach /api/metrics');
    } finally {
      setTestingScrape(false);
    }
  }

  function copyValue(text: string, target: 'token' | 'prom' | 'curl') {
    if (typeof navigator !== 'undefined' && navigator.clipboard) {
      navigator.clipboard.writeText(text);
      setCopiedTarget(target);
      setTimeout(() => setCopiedTarget(null), 2000);
    }
  }

  const promSnippet = revealedToken
    ? `scrape_configs:
  - job_name: "pulseguard_uptime"
    scrape_interval: 30s
    metrics_path: "/api/metrics"
    scheme: "${schemeValue}"
    authorization:
      type: "Bearer"
      credentials: "${revealedToken.token}"
    static_configs:
      - targets: ["${hostValue}"]`
    : '';

  const curlSnippet = revealedToken
    ? `curl -H "Authorization: Bearer ${revealedToken.token}" "${origin || ''}/api/metrics"`
    : '';

  return (
    <section
      aria-label="Prometheus and Grafana API Tokens"
      className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-5"
    >
      <div className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-200 dark:border-slate-800 pb-4">
        <div>
          <div className="flex items-center gap-2">
            <KeyRound className="w-4 h-4 text-slate-700 dark:text-slate-300 shrink-0" aria-hidden="true" />
            <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
              API Tokens (Prometheus &amp; Grafana Scraping)
            </h3>
          </div>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
            Generate read-only Bearer tokens to export live monitor status, response latency, 30-day uptime, and SSL expiry metrics to Prometheus (<code className="font-mono">/api/metrics</code>) or Grafana JSON (<code className="font-mono">/api/metrics?format=json</code>).
          </p>
        </div>

        <div className="text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400 whitespace-nowrap shrink-0">
          {activeTokensCount}/{BLUEPRINT_LIMITS.MAX_API_TOKENS_PER_USER} active · Scope: read:metrics
        </div>
      </div>

      {/* Create New Read-Only Token */}
      <form onSubmit={handleGenerateToken} className="flex flex-wrap items-end gap-3">
        <div className="flex-1 min-w-[220px]">
          <label
            htmlFor="api-token-name"
            className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5"
          >
            Scraper / Token Label
          </label>
          <input
            id="api-token-name"
            type="text"
            maxLength={100}
            value={tokenName}
            onChange={(e) => setTokenName(e.target.value)}
            placeholder="Production Prometheus · Grafana Cloud"
            className="w-full px-3 py-2 text-sm bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-slate-900 dark:focus:ring-slate-200"
          />
        </div>

        <button
          type="submit"
          disabled={creating || activeTokensCount >= BLUEPRINT_LIMITS.MAX_API_TOKENS_PER_USER}
          className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium rounded-lg bg-slate-900 text-white hover:bg-slate-800 dark:bg-slate-100 dark:text-slate-900 dark:hover:bg-slate-200 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
        >
          <Plus className="w-3.5 h-3.5" aria-hidden="true" />
          <span>{creating ? 'Generating...' : 'Generate Read-Only Token'}</span>
        </button>
      </form>

      {error && (
        <p className="text-xs font-medium text-red-600 dark:text-red-400">{error}</p>
      )}

      {/* One-Time Plaintext Token Reveal */}
      {revealedToken && (
        <div className="rounded-xl border border-emerald-200 dark:border-emerald-900/70 bg-emerald-50/70 dark:bg-emerald-950/25 p-4 space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="space-y-0.5">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-emerald-900 dark:text-emerald-300">
                <ShieldCheck className="w-4 h-4 shrink-0" aria-hidden="true" />
                <span>Token generated for &ldquo;{revealedToken.name}&rdquo; — copy it now</span>
              </div>
              <p className="text-[11px] text-emerald-800/90 dark:text-emerald-300/80">
                For security, the full Bearer token is only shown once and stored exclusively as a SHA-256 hash.
              </p>
            </div>
            <button
              type="button"
              onClick={() => {
                setRevealedToken(null);
                setScrapePreview(null);
              }}
              aria-label="Dismiss new token reveal"
              className="p-1 rounded-md text-emerald-800 dark:text-emerald-300 hover:bg-emerald-100 dark:hover:bg-emerald-900/40"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <code className="flex-1 min-w-[240px] px-3 py-2 text-xs font-mono bg-white dark:bg-slate-950 border border-emerald-200 dark:border-emerald-900 rounded-lg text-slate-900 dark:text-slate-100 break-all">
              {revealedToken.token}
            </code>
            <button
              type="button"
              onClick={() => copyValue(revealedToken.token, 'token')}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg bg-slate-900 text-white hover:bg-slate-800 dark:bg-slate-100 dark:text-slate-900 dark:hover:bg-slate-200 whitespace-nowrap shrink-0"
            >
              {copiedTarget === 'token' ? (
                <Check className="w-3.5 h-3.5" aria-hidden="true" />
              ) : (
                <Copy className="w-3.5 h-3.5" aria-hidden="true" />
              )}
              <span>{copiedTarget === 'token' ? 'Copied Token' : 'Copy Token'}</span>
            </button>
            <button
              type="button"
              onClick={handleTestScrape}
              disabled={testingScrape}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border border-emerald-300 dark:border-emerald-800 bg-white dark:bg-slate-900 text-emerald-900 dark:text-emerald-200 hover:bg-emerald-100/60 dark:hover:bg-emerald-950/60 disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              <Play className="w-3.5 h-3.5" aria-hidden="true" />
              <span>{testingScrape ? 'Scraping...' : 'Test Scrape'}</span>
            </button>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-[11px] font-medium text-slate-700 dark:text-slate-300">
                <span>prometheus.yml Scrape Config</span>
                <button
                  type="button"
                  onClick={() => copyValue(promSnippet, 'prom')}
                  className="inline-flex items-center gap-1 text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100"
                >
                  {copiedTarget === 'prom' ? (
                    <Check className="w-3 h-3" />
                  ) : (
                    <Copy className="w-3 h-3" />
                  )}
                  <span>{copiedTarget === 'prom' ? 'Copied' : 'Copy YAML'}</span>
                </button>
              </div>
              <pre className="p-2.5 text-[11px] font-mono leading-relaxed bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-lg overflow-x-auto text-slate-800 dark:text-slate-200">
                {promSnippet}
              </pre>
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-[11px] font-medium text-slate-700 dark:text-slate-300">
                <span>cURL Verification Command</span>
                <button
                  type="button"
                  onClick={() => copyValue(curlSnippet, 'curl')}
                  className="inline-flex items-center gap-1 text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100"
                >
                  {copiedTarget === 'curl' ? (
                    <Check className="w-3 h-3" />
                  ) : (
                    <Copy className="w-3 h-3" />
                  )}
                  <span>{copiedTarget === 'curl' ? 'Copied' : 'Copy cURL'}</span>
                </button>
              </div>
              <pre className="p-2.5 text-[11px] font-mono leading-relaxed bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-lg overflow-x-auto text-slate-800 dark:text-slate-200 whitespace-pre-wrap break-all">
                {curlSnippet}
              </pre>
            </div>
          </div>

          {scrapePreview && (
            <div className="space-y-1.5">
              <div className="text-[11px] font-mono font-semibold text-slate-700 dark:text-slate-300">
                Live /api/metrics Response · HTTP {scrapePreview.status}
              </div>
              <pre className="max-h-48 overflow-auto p-3 text-[11px] font-mono bg-slate-950 text-slate-100 rounded-lg border border-slate-800">
                {scrapePreview.body}
              </pre>
            </div>
          )}
        </div>
      )}

      {/* Existing Tokens List */}
      {apiTokens.length === 0 ? (
        <div className="border border-dashed border-slate-200 dark:border-slate-800 rounded-lg p-6 text-center text-xs text-slate-500 dark:text-slate-400">
          No read-only Bearer tokens generated yet. Create a token above to connect Prometheus or Grafana.
        </div>
      ) : (
        <div className="divide-y divide-slate-200 dark:divide-slate-800 border border-slate-200 dark:border-slate-800 rounded-lg">
          {apiTokens.map((tok) => {
            const isRevoked = tok.status === 'revoked';
            return (
              <div
                key={tok.id}
                className="px-4 py-3 flex flex-wrap items-center justify-between gap-3 hover:bg-slate-50 dark:hover:bg-slate-800/40 transition-colors"
              >
                <div className="min-w-0 space-y-0.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <span
                      className={`text-sm font-medium ${
                        isRevoked
                          ? 'line-through text-slate-400 dark:text-slate-500'
                          : 'text-slate-900 dark:text-slate-100'
                      }`}
                    >
                      {tok.name}
                    </span>
                    <span
                      className={`text-xs font-semibold ${
                        isRevoked
                          ? 'text-red-600 dark:text-red-400'
                          : 'text-emerald-700 dark:text-emerald-400'
                      }`}
                    >
                      · {isRevoked ? 'Revoked' : 'Active'}
                    </span>
                  </div>
                  <div className="text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400">
                    {tok.tokenPrefix} · Scope: {tok.scope}
                  </div>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  {!isRevoked && (
                    <button
                      type="button"
                      onClick={() => handleRevoke(tok)}
                      disabled={revokingId === tok.id}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-red-200 dark:border-red-900/70 text-red-700 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/30 disabled:opacity-50 transition-colors whitespace-nowrap"
                    >
                      <Ban className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>{revokingId === tok.id ? 'Revoking...' : 'Revoke Token'}</span>
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() => handleDelete(tok)}
                    disabled={deletingId === tok.id}
                    aria-label={`Delete ${tok.name}`}
                    className="p-2 rounded-lg text-slate-400 hover:text-red-600 hover:bg-red-50 dark:hover:bg-red-950/40 disabled:opacity-50 transition-colors"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
