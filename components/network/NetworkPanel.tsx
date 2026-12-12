'use client';

import React, { useMemo, useState } from 'react';
import type { User } from 'firebase/auth';
import {
  AlertTriangle,
  CheckCircle2,
  Copy,
  Laptop,
  Network,
  OctagonX,
  Plus,
  Radar,
  ShieldCheck,
  Wifi,
} from 'lucide-react';
import { computeHealthScore, isAgentOffline } from '@/lib/network/core';
import type { Agent, Device, DeviceTrust, NetworkSample, SecurityEvent, Site, SiteType } from '@/lib/network/types';
import { netApi, useNetworkData, type NetworkData } from '@/components/network/useNetworkData';
import { DevicesTable } from '@/components/network/DevicesTable';

const card = 'bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl';
const btn =
  'inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50';
const btnPrimary =
  'inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-semibold rounded-lg bg-slate-900 text-white hover:bg-slate-800 dark:bg-slate-100 dark:text-slate-900 dark:hover:bg-slate-200 disabled:opacity-50';

function ago(ms: number, now: number) {
  if (!ms) return 'never';
  const s = Math.max(0, Math.round((now - ms) / 1000));
  if (s < 90) return `${s}s ago`;
  if (s < 5400) return `${Math.round(s / 60)} min ago`;
  if (s < 172800) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86400)} d ago`;
}

/** Network Intelligence workspace (Phase 1): setup, agents, health, devices, events. */
export function NetworkPanel({ user, nowMs, preview }: { user: User; nowMs: number; preview?: NetworkData }) {
  // `preview` renders supplied data instead of live listeners (design previews and tests only).
  const live = useNetworkData(preview ? null : user);
  const data = preview ?? live;
  const [siteId, setSiteId] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const site = data.sites.find((s) => s.id === siteId) ?? data.sites.slice().sort((a, b) => a.createdAtMs - b.createdAtMs)[0] ?? null;
  const siteAgents = data.agents.filter((a) => a.siteId === site?.id && a.status !== 'revoked');
  const siteDevices = data.devices.filter((d) => d.siteId === site?.id);
  const siteEvents = data.events
    .filter((e) => e.siteId === site?.id)
    .sort((a, b) => b.lastAtMs - a.lastAtMs);

  async function call(key: string, path: string, body: Record<string, unknown>) {
    setBusy(key);
    setError(null);
    try {
      return await netApi(user, path, body);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Request failed');
      return null;
    } finally {
      setBusy(null);
    }
  }

  if (data.loading) {
    return <div className={`${card} p-8 text-sm text-slate-500`}>Loading network data…</div>;
  }

  return (
    <div className="space-y-4 sm:space-y-6">
      {(error || data.error) && (
        <p role="alert" className="text-sm text-red-700 dark:text-red-400 bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 rounded-lg px-3 py-2">
          {error || data.error}
        </p>
      )}

      {!site ? (
        <CreateSiteCard busy={busy === 'site'} onCreate={(name, type) => call('site', '/api/net/sites', { name, type })} />
      ) : (
        <>
          <SiteHeader
            sites={data.sites}
            site={site}
            onSelect={setSiteId}
            busy={busy}
            onAdd={(name, type) => call('site', '/api/net/sites', { name, type })}
            onEmergency={(disabled) => call('emergency', `/api/net/sites/${site.id}`, { action: 'emergency', disabled })}
          />

          <AuthorizationCard
            site={site}
            busy={busy === 'auth'}
            onAuthorize={(cidr) => call('auth', `/api/net/sites/${site.id}`, { action: 'authorize', cidr, confirm: true })}
            onRevoke={(cidr) => call('auth', `/api/net/sites/${site.id}`, { action: 'unauthorize', cidr })}
            hasAgent={siteAgents.length > 0}
          />

          <HealthSection site={site} agents={siteAgents} devices={siteDevices} events={siteEvents} samples={data.samples.filter((s) => s.siteId === site.id)} nowMs={nowMs} />

          <EventsCard
            events={siteEvents}
            nowMs={nowMs}
            busy={busy}
            onAction={(id, action) => call(`evt-${id}`, `/api/net/events/${id}`, { action })}
          />

          <DevicesTable
            devices={siteDevices}
            nowMs={nowMs}
            busyId={busy?.startsWith('dev-') ? busy.slice(4) : null}
            onTrust={(d: Device, trust: DeviceTrust) => call(`dev-${d.id}`, `/api/net/devices/${d.id}`, { trust })}
            onLabel={(d: Device, label: string) => call(`dev-${d.id}`, `/api/net/devices/${d.id}`, { label })}
            emptyHint={
              siteAgents.length === 0
                ? 'Connect an agent below to discover devices.'
                : (site.authorizedCidrs ?? []).length === 0
                  ? 'Authorise your network range above to start discovery.'
                  : 'Waiting for the first scan (within 5 minutes of authorising).'
            }
          />

          <AgentsCard
            site={site}
            agents={siteAgents}
            nowMs={nowMs}
            busy={busy}
            onCreateCode={() => call('code', '/api/net/enrollments', { siteId: site.id })}
            onAgentAction={(a, action, extra) => call(`agent-${a.id}-${action}`, `/api/net/agents/${a.id}`, { action, ...extra })}
          />
        </>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------

const SITE_TYPES: Array<{ value: SiteType; label: string }> = [
  { value: 'home', label: 'Home' },
  { value: 'office', label: 'Office' },
  { value: 'church', label: 'Church' },
  { value: 'branch', label: 'Remote branch' },
  { value: 'datacenter', label: 'Data center' },
  { value: 'vps', label: 'VPS / cloud' },
];

function CreateSiteCard({ onCreate, busy }: { onCreate: (name: string, type: SiteType) => void; busy: boolean }) {
  const [name, setName] = useState('Home');
  const [type, setType] = useState<SiteType>('home');
  return (
    <section className={`${card} p-6 space-y-4`}>
      <div className="flex items-start gap-3">
        <span className="inline-flex items-center justify-center w-10 h-10 rounded-xl bg-slate-100 dark:bg-slate-800 shrink-0">
          <Network className="w-5 h-5 text-slate-700 dark:text-slate-200" aria-hidden="true" />
        </span>
        <div>
          <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">Set up Network Intelligence</h2>
          <p className="text-sm text-slate-600 dark:text-slate-400 mt-1">
            Add a network you own or administer. Next, you connect a computer on it as an agent and approve the range it may scan. Nothing is scanned before you approve.
          </p>
        </div>
      </div>
      <form
        className="flex flex-col sm:flex-row gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          onCreate(name, type);
        }}
      >
        <label className="sr-only" htmlFor="site-name">Network name</label>
        <input id="site-name" value={name} onChange={(e) => setName(e.target.value)} maxLength={80} required className="flex-1 px-3 py-2.5 text-base sm:text-sm bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-700 rounded-lg" />
        <label className="sr-only" htmlFor="site-type">Network type</label>
        <select id="site-type" value={type} onChange={(e) => setType(e.target.value as SiteType)} className="px-3 py-2.5 text-base sm:text-sm bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-700 rounded-lg">
          {SITE_TYPES.map((t) => (
            <option key={t.value} value={t.value}>{t.label}</option>
          ))}
        </select>
        <button type="submit" disabled={busy} className={`${btnPrimary} py-2.5`}>
          <Plus className="w-3.5 h-3.5" /> {busy ? 'Creating…' : 'Add network'}
        </button>
      </form>
    </section>
  );
}

function SiteHeader({
  sites,
  site,
  onSelect,
  onAdd,
  onEmergency,
  busy,
}: {
  sites: Site[];
  site: Site;
  onSelect: (id: string) => void;
  onAdd: (name: string, type: SiteType) => void;
  onEmergency: (disabled: boolean) => void;
  busy: string | null;
}) {
  const [adding, setAdding] = useState(false);
  const [confirmStop, setConfirmStop] = useState(false);
  return (
    <section className={`${card} p-4 flex flex-col sm:flex-row sm:items-center gap-3`}>
      <div className="flex items-center gap-2 min-w-0">
        <Network className="w-4 h-4 text-slate-500 shrink-0" aria-hidden="true" />
        {sites.length > 1 ? (
          <select value={site.id} onChange={(e) => onSelect(e.target.value)} aria-label="Network" className="px-2 py-1.5 text-base sm:text-sm font-semibold bg-transparent border border-slate-200 dark:border-slate-700 rounded-lg">
            {sites.map((s) => (
              <option key={s.id} value={s.id}>{s.name}</option>
            ))}
          </select>
        ) : (
          <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">{site.name}</h2>
        )}
        {site.type.toLowerCase() !== site.name.trim().toLowerCase() && (
          <span className="text-xs text-slate-500 dark:text-slate-400 capitalize">{site.type}</span>
        )}
        {site.emergencyDisabled && (
          <span className="px-2 py-0.5 rounded-md text-[11px] font-semibold bg-red-100 text-red-800 dark:bg-red-950/60 dark:text-red-300">Scanning stopped</span>
        )}
      </div>
      <div className="flex flex-wrap gap-2 sm:ml-auto">
        {adding ? (
          <form
            className="flex gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              const name = String(new FormData(e.currentTarget).get('n') || '').trim();
              if (name) onAdd(name, 'home');
              setAdding(false);
            }}
          >
            <input name="n" autoFocus placeholder="Network name" maxLength={80} className="px-2.5 py-1.5 text-base sm:text-xs border border-slate-200 dark:border-slate-700 rounded-lg bg-white dark:bg-slate-950" />
            <button type="submit" className={btnPrimary}>Add</button>
            <button type="button" onClick={() => setAdding(false)} className={btn}>Cancel</button>
          </form>
        ) : (
          <button type="button" onClick={() => setAdding(true)} className={btn}>
            <Plus className="w-3.5 h-3.5" /> Add network
          </button>
        )}
        {site.emergencyDisabled ? (
          <button type="button" disabled={busy === 'emergency'} onClick={() => onEmergency(false)} className={btn}>
            Resume scanning
          </button>
        ) : confirmStop ? (
          <>
            <button type="button" disabled={busy === 'emergency'} onClick={() => { onEmergency(true); setConfirmStop(false); }} className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold rounded-lg bg-red-600 text-white hover:bg-red-700">
              <OctagonX className="w-3.5 h-3.5" /> Stop all scanning now
            </button>
            <button type="button" onClick={() => setConfirmStop(false)} className={btn}>Cancel</button>
          </>
        ) : (
          <button type="button" onClick={() => setConfirmStop(true)} className={`${btn} text-red-700 dark:text-red-400`}>
            <OctagonX className="w-3.5 h-3.5" /> Emergency stop
          </button>
        )}
      </div>
    </section>
  );
}

function AuthorizationCard({
  site,
  busy,
  onAuthorize,
  onRevoke,
  hasAgent,
}: {
  site: Site;
  busy: boolean;
  onAuthorize: (cidr: string) => void;
  onRevoke: (cidr: string) => void;
  hasAgent: boolean;
}) {
  const authorized = site.authorizedCidrs ?? [];
  const offered = (site.detectedCidrs ?? []).filter((c) => !authorized.includes(c));
  const [confirmed, setConfirmed] = useState(false);
  const [manual, setManual] = useState('');
  if (!hasAgent && authorized.length === 0) return null;
  return (
    <section className={`${card} p-4 space-y-3`}>
      <div className="flex items-center gap-2">
        <ShieldCheck className="w-4 h-4 text-slate-500" aria-hidden="true" />
        <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">Scan authorisation</h3>
      </div>
      {authorized.length > 0 ? (
        <ul className="flex flex-wrap gap-2">
          {authorized.map((c) => (
            <li key={c} className="inline-flex items-center gap-2 px-2.5 py-1 rounded-lg bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-900 text-xs font-mono text-emerald-800 dark:text-emerald-300">
              {c}
              <button type="button" disabled={busy} onClick={() => onRevoke(c)} className="text-[11px] font-sans underline text-slate-600 dark:text-slate-400">
                Revoke
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-xs text-slate-600 dark:text-slate-400">Nothing is authorised yet, so the agent is not scanning anything.</p>
      )}
      {(offered.length > 0 || hasAgent) && (
        <div className="rounded-lg bg-slate-50 dark:bg-slate-950/50 border border-slate-200 dark:border-slate-800 p-3 space-y-2.5">
          {offered.length > 0 ? (
            <p className="text-xs text-slate-700 dark:text-slate-300">
              Your agent is on <span className="font-mono font-semibold">{offered.join(', ')}</span>. Approve a range to let it discover devices there.
            </p>
          ) : (
            <p className="text-xs text-slate-700 dark:text-slate-300">Add a range manually, e.g. 192.168.1.0/24 (private ranges, /22 or smaller).</p>
          )}
          <label className="flex items-start gap-2 text-xs text-slate-700 dark:text-slate-300">
            <input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} className="mt-0.5" />
            I own this network or have written permission from its administrator to scan it.
          </label>
          <div className="flex flex-wrap gap-2">
            {offered.map((c) => (
              <button key={c} type="button" disabled={!confirmed || busy} onClick={() => onAuthorize(c)} className={btnPrimary}>
                Authorise {c}
              </button>
            ))}
            <form
              className="flex gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                if (manual.trim()) onAuthorize(manual.trim());
              }}
            >
              <input value={manual} onChange={(e) => setManual(e.target.value)} placeholder="192.168.1.0/24" aria-label="Range to authorise" className="w-36 px-2.5 py-1.5 text-base sm:text-xs font-mono border border-slate-200 dark:border-slate-700 rounded-lg bg-white dark:bg-slate-950" />
              <button type="submit" disabled={!confirmed || busy || !manual.trim()} className={btn}>Authorise</button>
            </form>
          </div>
        </div>
      )}
    </section>
  );
}

function HealthSection({
  site,
  agents,
  devices,
  events,
  samples,
  nowMs,
}: {
  site: Site;
  agents: Agent[];
  devices: Device[];
  events: SecurityEvent[];
  samples: NetworkSample[];
  nowMs: number;
}) {
  const stats = useMemo(() => {
    const day = samples.filter((s) => s.hourStartMs >= nowMs - 24 * 3_600_000).sort((a, b) => a.hourStartMs - b.hourStartMs);
    const n = day.reduce((a, s) => a + s.samples, 0);
    const up = day.reduce((a, s) => a + s.internetUpSamples, 0);
    const availabilityPct = n ? (up / n) * 100 : null;
    const latencyP50 = n ? day.reduce((a, s) => a + s.latencyP50SumMs, 0) / n : null;
    const latencyP95 = n ? Math.max(...day.map((s) => s.latencyP95MaxMs)) : null;
    const lossPct = n ? day.reduce((a, s) => a + s.lossPctSum, 0) / n : null;
    const agentOnline = agents.some((a) => a.status === 'active' && !isAgentOffline(a.lastHeartbeatAtMs, a.config?.heartbeatIntervalSec ?? 60, nowMs));
    const newUnknown = devices.filter((d) => d.trust === 'unknown' && site.baselineCompletedAtMs && d.firstSeenAtMs > site.baselineCompletedAtMs).length;
    const highOpen = events.filter((e) => e.status === 'open' && (e.severity === 'high' || e.severity === 'critical')).length;
    const health = computeHealthScore({ agentOnline, availabilityPct, latencyP95Ms: latencyP95, lossPct, newUnknownDevices: newUnknown, openHighSeverityEvents: highOpen });
    return { day, availabilityPct, latencyP50, latencyP95, lossPct, health, agentOnline };
  }, [samples, agents, devices, events, site, nowMs]);

  const online = devices.filter((d) => d.online).length;
  const trusted = devices.filter((d) => d.trust === 'trusted').length;
  const unknown = devices.filter((d) => d.trust === 'unknown').length;
  const latest = stats.day.at(-1);
  const scoreTone =
    stats.health.score === null ? 'text-slate-400' : stats.health.score >= 85 ? 'text-emerald-600 dark:text-emerald-400' : stats.health.score >= 60 ? 'text-amber-600 dark:text-amber-400' : 'text-red-600 dark:text-red-400';

  const tile = (label: string, value: string, sub: string) => (
    <div className={`${card} p-4`}>
      <div className="text-xs text-slate-500 dark:text-slate-400">{label}</div>
      <div className="text-xl font-bold font-mono tabular-nums text-slate-900 dark:text-slate-100 mt-1">{value}</div>
      <div className="text-[11px] text-slate-400 mt-0.5">{sub}</div>
    </div>
  );

  return (
    <section className="space-y-3">
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className={`${card} p-4 col-span-2 lg:col-span-1`} title={stats.health.parts.map((p) => `−${p.penalty}: ${p.label}`).join('\n') || 'No deductions'}>
          <div className="text-xs text-slate-500 dark:text-slate-400">Network health</div>
          <div className={`text-3xl font-bold font-mono tabular-nums mt-1 ${scoreTone}`}>{stats.health.score ?? '—'}</div>
          <ul className="text-[11px] text-slate-500 dark:text-slate-400 mt-1 space-y-0.5">
            {stats.health.score === null ? (
              <li>No data yet — waiting for the agent</li>
            ) : stats.health.parts.length === 0 ? (
              <li>No issues found in the last 24 h</li>
            ) : (
              stats.health.parts.slice(0, 3).map((p) => (
                <li key={p.label}>−{p.penalty} {p.label}</li>
              ))
            )}
          </ul>
        </div>
        {tile('Devices online', devices.length ? `${online} / ${devices.length}` : '—', devices.length ? `${devices.length - online} offline` : 'no scan yet')}
        {tile('Trusted / unknown', devices.length ? `${trusted} / ${unknown}` : '—', 'label devices you recognise')}
        {tile(
          'Internet (24 h)',
          stats.availabilityPct === null ? '—' : `${stats.availabilityPct.toFixed(1)}%`,
          stats.latencyP50 === null ? 'no samples yet' : `p50 ${Math.round(stats.latencyP50)} ms · p95 ${Math.round(stats.latencyP95 ?? 0)} ms · loss ${(stats.lossPct ?? 0).toFixed(1)}%`
        )}
      </div>

      {stats.day.length > 0 && (
        <div className={`${card} p-4`}>
          <div className="flex items-baseline justify-between mb-3">
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">Latency and availability, last 24 h</h3>
            <span className="text-[11px] text-slate-400">hourly · from {agents[0]?.name ?? 'agent'} · updated {ago(latest?.lastAtMs ?? 0, nowMs)}</span>
          </div>
          <div className="flex items-end gap-1 h-24" role="img" aria-label="Hourly p95 latency bars; red bars had internet outages">
            {stats.day.map((s) => {
              const p95 = s.latencyP95MaxMs;
              const max = Math.max(100, ...stats.day.map((x) => x.latencyP95MaxMs));
              const outage = s.internetUpSamples < s.samples;
              return (
                <div
                  key={s.hourStartMs}
                  title={`${new Date(s.hourStartMs).toLocaleTimeString(undefined, { hour: 'numeric' })}: p95 ${p95} ms, internet up ${s.internetUpSamples}/${s.samples} samples`}
                  className={`flex-1 rounded-t ${outage ? 'bg-red-500' : 'bg-slate-300 dark:bg-slate-600'}`}
                  style={{ height: `${Math.max(4, (p95 / max) * 100)}%` }}
                />
              );
            })}
          </div>
        </div>
      )}
    </section>
  );
}

function EventsCard({
  events,
  nowMs,
  busy,
  onAction,
}: {
  events: SecurityEvent[];
  nowMs: number;
  busy: string | null;
  onAction: (id: string, action: 'acknowledge' | 'dismiss' | 'resolve') => void;
}) {
  const open = events.filter((e) => e.status === 'open' || e.status === 'acknowledged');
  const recent = events.filter((e) => e.status !== 'open' && e.status !== 'acknowledged').slice(0, 5);
  return (
    <section className={card}>
      <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex items-center gap-2">
        <AlertTriangle className="w-4 h-4 text-slate-500" aria-hidden="true" />
        <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">Security events</h3>
        <span className="ml-auto text-xs text-slate-500">{open.length} open</span>
      </div>
      {events.length === 0 ? (
        <p className="px-4 py-6 text-sm text-slate-500 dark:text-slate-400">No events. New devices joining after the first scan, and agents going offline, appear here.</p>
      ) : (
        <ul className="divide-y divide-slate-100 dark:divide-slate-800">
          {[...open, ...recent].map((e) => (
            <li key={e.id} className="px-4 py-3 flex flex-col sm:flex-row sm:items-center gap-2">
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2 flex-wrap text-sm">
                  <span className={`px-1.5 py-0.5 rounded text-[10px] font-semibold uppercase ${e.status === 'open' ? 'bg-amber-100 text-amber-800 dark:bg-amber-950/50 dark:text-amber-300' : 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300'}`}>
                    {e.status === 'open' ? e.severity : e.status}
                  </span>
                  <span className="font-medium text-slate-900 dark:text-slate-100">{e.summary}</span>
                </div>
                <div className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 break-words">
                  {e.evidence} · {ago(e.lastAtMs, nowMs)}{e.count > 1 ? ` · seen ${e.count}×` : ''}
                </div>
              </div>
              {(e.status === 'open' || e.status === 'acknowledged') && (
                <div className="flex gap-1.5 shrink-0">
                  {e.status === 'open' && (
                    <button type="button" disabled={busy === `evt-${e.id}`} onClick={() => onAction(e.id, 'acknowledge')} className={btn}>Acknowledge</button>
                  )}
                  <button type="button" disabled={busy === `evt-${e.id}`} onClick={() => onAction(e.id, 'dismiss')} className={btn}>False alarm</button>
                  <button type="button" disabled={busy === `evt-${e.id}`} onClick={() => onAction(e.id, 'resolve')} className={btn}>Resolve</button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function AgentsCard({
  site,
  agents,
  nowMs,
  busy,
  onCreateCode,
  onAgentAction,
}: {
  site: Site;
  agents: Agent[];
  nowMs: number;
  busy: string | null;
  onCreateCode: () => Promise<Record<string, unknown> | null>;
  onAgentAction: (a: Agent, action: string, extra?: Record<string, unknown>) => void;
}) {
  const [code, setCode] = useState<{ code: string; expiresAtMs: number } | null>(null);
  const [copied, setCopied] = useState(false);
  const [confirm, setConfirm] = useState<string | null>(null);
  const origin = typeof window !== 'undefined' ? window.location.origin : '';
  const enrollCmd = code ? `./pg-agent enroll --server ${origin} --code ${code.code} --name "${site.name} Mac"` : '';
  const expired = code ? code.expiresAtMs < nowMs : false;

  return (
    <section className={card}>
      <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex items-center gap-2">
        <Laptop className="w-4 h-4 text-slate-500" aria-hidden="true" />
        <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">Local agents</h3>
        <button
          type="button"
          disabled={busy === 'code'}
          onClick={async () => {
            const r = await onCreateCode();
            if (r) setCode({ code: String(r.code), expiresAtMs: Number(r.expiresAtMs) });
          }}
          className={`${btnPrimary} ml-auto`}
        >
          <Plus className="w-3.5 h-3.5" /> Connect a computer
        </button>
      </div>

      {code && (
        <div className="m-4 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/50 p-4 space-y-3">
          <div className="flex items-center gap-3 flex-wrap">
            <span className="text-xs text-slate-600 dark:text-slate-400">One-time code</span>
            <span className={`font-mono text-lg font-bold tracking-wider ${expired ? 'line-through text-slate-400' : 'text-slate-900 dark:text-slate-100'}`}>{code.code}</span>
            <span className="text-[11px] text-slate-500">
              {expired ? 'expired — create a new one' : `expires in ${Math.max(0, Math.ceil((code.expiresAtMs - nowMs) / 60_000))} min · shown once`}
            </span>
          </div>
          <ol className="text-xs text-slate-700 dark:text-slate-300 space-y-2 list-decimal pl-4">
            <li>On a computer connected to <strong>{site.name}</strong>, open Terminal in the folder with <code className="font-mono">pg-agent</code>.</li>
            <li>
              Pair it:
              <div className="mt-1 flex items-stretch gap-2">
                <code className="flex-1 min-w-0 overflow-x-auto whitespace-nowrap font-mono text-[11px] bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-md px-2 py-1.5">{enrollCmd}</code>
                <button
                  type="button"
                  onClick={() => {
                    void navigator.clipboard.writeText(enrollCmd).then(() => {
                      setCopied(true);
                      setTimeout(() => setCopied(false), 2000);
                    });
                  }}
                  className={btn}
                  aria-label="Copy command"
                >
                  {copied ? <CheckCircle2 className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                </button>
              </div>
            </li>
            <li>Start it: <code className="font-mono">./pg-agent run</code> (leave the window open; it reports every minute).</li>
            <li>Come back here and approve the network range it found.</li>
          </ol>
        </div>
      )}

      {agents.length === 0 ? (
        !code && <p className="px-4 py-6 text-sm text-slate-500 dark:text-slate-400">No agent connected. Without one, PulseGuard can&apos;t see this network.</p>
      ) : (
        <ul className="divide-y divide-slate-100 dark:divide-slate-800">
          {agents.map((a) => {
            const offline = a.status === 'active' && isAgentOffline(a.lastHeartbeatAtMs, a.config?.heartbeatIntervalSec ?? 60, nowMs);
            const label = a.pendingDisconnect ? 'Disconnecting…' : a.status === 'disabled' ? 'Disabled' : a.status === 'disconnected' || offline ? 'Offline' : 'Connected';
            const tone = label === 'Connected' ? 'bg-emerald-500' : label === 'Disabled' ? 'bg-slate-400' : 'bg-red-500';
            return (
              <li key={a.id} className="px-4 py-3 space-y-2">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className={`w-2 h-2 rounded-full ${tone}`} aria-hidden="true" />
                  <span className="text-sm font-semibold text-slate-900 dark:text-slate-100">{a.name}</span>
                  <span className="text-xs text-slate-500">{label}</span>
                  <span className="text-xs text-slate-400 font-mono">
                    {a.platform} · v{a.version} · heartbeat {ago(a.lastHeartbeatAtMs, nowMs)} · last scan {ago(a.health?.lastScanMs ?? 0, nowMs)}
                    {a.health?.cpuPct ? ` · CPU ${a.health.cpuPct}%` : ''}
                  </span>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  <button type="button" disabled={a.status !== 'active' || busy !== null} onClick={() => onAgentAction(a, 'scan_now')} className={btn}>
                    <Radar className="w-3.5 h-3.5" /> Scan now
                  </button>
                  <select
                    aria-label="Scan interval"
                    value={a.config?.scanIntervalSec ?? 300}
                    onChange={(e) => onAgentAction(a, 'configure', { config: { scanIntervalSec: Number(e.target.value) } })}
                    className="px-2 py-1.5 text-base sm:text-xs border border-slate-200 dark:border-slate-700 rounded-lg bg-white dark:bg-slate-950"
                  >
                    {[300, 900, 1800, 3600].map((s) => (
                      <option key={s} value={s}>Scan every {s / 60} min</option>
                    ))}
                  </select>
                  {a.status === 'disabled' ? (
                    <button type="button" onClick={() => onAgentAction(a, 'enable')} className={btn}>Enable</button>
                  ) : (
                    <button type="button" onClick={() => onAgentAction(a, 'disable')} className={btn}>Disable</button>
                  )}
                  {confirm === a.id ? (
                    <>
                      <button type="button" onClick={() => { onAgentAction(a, 'disconnect'); setConfirm(null); }} className="px-3 py-2 text-xs font-semibold rounded-lg bg-red-600 text-white">Disconnect (agent deletes its key)</button>
                      <button type="button" onClick={() => { onAgentAction(a, 'revoke'); setConfirm(null); }} className="px-3 py-2 text-xs font-semibold rounded-lg border border-red-300 text-red-700 dark:text-red-400">Revoke now</button>
                      <button type="button" onClick={() => setConfirm(null)} className={btn}>Cancel</button>
                    </>
                  ) : (
                    <button type="button" disabled={a.pendingDisconnect} onClick={() => setConfirm(a.id)} className={`${btn} text-red-700 dark:text-red-400`}>Remove…</button>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}
      <p className="px-4 pb-4 pt-1 text-[11px] text-slate-500 dark:text-slate-400 flex items-center gap-1.5">
        <Wifi className="w-3 h-3" aria-hidden="true" /> Agents only make outbound HTTPS calls, never open ports, and never send passwords or traffic contents.
      </p>
    </section>
  );
}
