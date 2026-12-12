'use client';

import React, { useMemo, useState } from 'react';
import { Search } from 'lucide-react';
import type { Device, DeviceCategory, DeviceTrust, Valued } from '@/lib/network/types';

const CATEGORY_LABEL: Record<DeviceCategory, string> = {
  router: 'Router',
  computer: 'Computer',
  server: 'Server',
  mobile: 'Phone',
  tablet: 'Tablet',
  printer: 'Printer',
  tv_media: 'TV / media',
  iot: 'Smart-home',
  network: 'Network gear',
  unknown: 'Unknown',
};

const TRUST_OPTIONS: Array<{ value: DeviceTrust; label: string }> = [
  { value: 'unknown', label: 'Unknown' },
  { value: 'trusted', label: 'Trusted' },
  { value: 'guest', label: 'Guest' },
  { value: 'investigating', label: 'Investigating' },
];

type Filter = 'all' | 'online' | 'unknown' | 'trusted';

function ago(ms: number, now: number) {
  const s = Math.max(0, Math.round((now - ms) / 1000));
  if (s < 90) return 'just now';
  if (s < 5400) return `${Math.round(s / 60)} min ago`;
  if (s < 172800) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86400)} d ago`;
}

/** "Confirmed" vs "Estimated" is always visible, with the reason on hover. */
function Prov<T>({ v, children }: { v: Valued<T>; children: React.ReactNode }) {
  return (
    <span title={`${v.source === 'confirmed' ? 'Confirmed' : `Estimated (${v.confidence} confidence)`}: ${v.basis}`} className="inline-flex items-center gap-1">
      <span>{children}</span>
      {v.source === 'estimated' && (
        <span className="px-1 rounded text-[9px] font-semibold uppercase tracking-wide bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-400">est.</span>
      )}
    </span>
  );
}

const displayName = (d: Device) => d.label || d.hostname || (d.vendor?.value && d.vendor.value !== 'Unknown' ? d.vendor.value : '') || d.ip;

export function DevicesTable({
  devices,
  nowMs,
  busyId,
  onTrust,
  onLabel,
  emptyHint,
}: {
  devices: Device[];
  nowMs: number;
  busyId: string | null;
  onTrust: (d: Device, trust: DeviceTrust) => void;
  onLabel: (d: Device, label: string) => void;
  emptyHint: string;
}) {
  const [filter, setFilter] = useState<Filter>('all');
  const [q, setQ] = useState('');
  const [editing, setEditing] = useState<string | null>(null);

  const counts = {
    all: devices.length,
    online: devices.filter((d) => d.online).length,
    unknown: devices.filter((d) => d.trust === 'unknown').length,
    trusted: devices.filter((d) => d.trust === 'trusted').length,
  };

  const visible = useMemo(() => {
    const query = q.trim().toLowerCase();
    return devices
      .filter((d) => (filter === 'online' ? d.online : filter === 'unknown' ? d.trust === 'unknown' : filter === 'trusted' ? d.trust === 'trusted' : true))
      .filter((d) => !query || `${displayName(d)} ${d.ip} ${d.mac} ${d.vendor?.value} ${d.hostname}`.toLowerCase().includes(query))
      .sort((a, b) => Number(b.online) - Number(a.online) || (a.trust === 'unknown' ? -1 : 0) - (b.trust === 'unknown' ? -1 : 0) || a.ip.localeCompare(b.ip, undefined, { numeric: true }));
  }, [devices, filter, q]);

  const trustSelect = (d: Device) => (
    <select
      value={d.trust}
      disabled={busyId === d.id}
      onChange={(e) => onTrust(d, e.target.value as DeviceTrust)}
      aria-label={`Trust label for ${displayName(d)}`}
      onClick={(e) => e.stopPropagation()}
      className={`px-2 py-1 text-base sm:text-xs rounded-md border ${
        d.trust === 'unknown'
          ? 'border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200'
          : d.trust === 'investigating'
            ? 'border-red-300 bg-red-50 text-red-800 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300'
            : 'border-slate-200 bg-white text-slate-700 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-300'
      }`}
    >
      {TRUST_OPTIONS.map((o) => (
        <option key={o.value} value={o.value}>{o.label}</option>
      ))}
    </select>
  );

  const nameCell = (d: Device) =>
    editing === d.id ? (
      <form
        className="flex gap-1.5"
        onSubmit={(e) => {
          e.preventDefault();
          onLabel(d, String(new FormData(e.currentTarget).get('label') || ''));
          setEditing(null);
        }}
      >
        <input name="label" defaultValue={d.label || d.hostname} autoFocus maxLength={80} className="w-40 px-2 py-1 text-base sm:text-xs border border-slate-200 dark:border-slate-700 rounded-md bg-white dark:bg-slate-950" />
        <button type="submit" className="text-xs font-medium underline">Save</button>
      </form>
    ) : (
      <button type="button" onClick={() => setEditing(d.id)} title="Rename" className="text-left font-semibold text-slate-900 dark:text-slate-100 hover:underline">
        {displayName(d)}
      </button>
    );

  const chip = (id: Filter, label: string) => (
    <button
      key={id}
      type="button"
      onClick={() => setFilter(id)}
      aria-pressed={filter === id}
      className={`px-3 py-1.5 rounded-full text-xs font-medium whitespace-nowrap border ${
        filter === id ? 'bg-slate-900 text-white border-slate-900 dark:bg-slate-100 dark:text-slate-900' : 'border-slate-200 text-slate-600 dark:border-slate-700 dark:text-slate-300'
      }`}
    >
      {label} <span className="font-mono opacity-70">{counts[id]}</span>
    </button>
  );

  return (
    <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl">
      <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex flex-col sm:flex-row sm:items-center gap-3">
        <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">Connected devices</h3>
        <div className="flex gap-2 overflow-x-auto">
          {chip('all', 'All')}
          {chip('online', 'Online')}
          {chip('unknown', 'Unknown')}
          {chip('trusted', 'Trusted')}
        </div>
        {devices.length > 6 && (
          <div className="relative sm:ml-auto sm:w-52">
            <Search className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400" aria-hidden="true" />
            <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search devices" aria-label="Search devices" className="w-full pl-8 pr-3 py-2 text-base sm:text-xs bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700 rounded-lg" />
          </div>
        )}
      </div>

      {devices.length === 0 ? (
        <p className="px-4 py-8 text-center text-sm text-slate-500 dark:text-slate-400">{emptyHint}</p>
      ) : visible.length === 0 ? (
        <p className="px-4 py-8 text-center text-sm text-slate-500 dark:text-slate-400">No devices match.</p>
      ) : (
        <>
          <ul className="md:hidden divide-y divide-slate-100 dark:divide-slate-800">
            {visible.map((d) => (
              <li key={d.id} className="px-4 py-3 space-y-1.5">
                <div className="flex items-center gap-2">
                  <span className={`w-2 h-2 rounded-full shrink-0 ${d.online ? 'bg-emerald-500' : 'bg-slate-300 dark:bg-slate-600'}`} aria-label={d.online ? 'online' : 'offline'} />
                  <div className="min-w-0 flex-1 text-sm truncate">{nameCell(d)}</div>
                  {trustSelect(d)}
                </div>
                <div className="text-xs text-slate-500 dark:text-slate-400 flex flex-wrap gap-x-3 gap-y-1 pl-4">
                  <span className="font-mono">{d.ip}</span>
                  {d.vendor && <Prov v={d.vendor}>{d.vendor.value}</Prov>}
                  {d.category && <Prov v={d.category}>{CATEGORY_LABEL[d.category.value]}</Prov>}
                  <span>{d.online ? 'online' : `seen ${ago(d.lastSeenAtMs, nowMs)}`}</span>
                </div>
              </li>
            ))}
          </ul>
          <div className="hidden md:block overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                  <th className="py-2.5 px-4">Device</th>
                  <th className="py-2.5 px-4">Type</th>
                  <th className="py-2.5 px-4">Manufacturer</th>
                  <th className="py-2.5 px-4">Address</th>
                  <th className="py-2.5 px-4">Services</th>
                  <th className="py-2.5 px-4">Seen</th>
                  <th className="py-2.5 px-4">Trust</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {visible.map((d) => (
                  <tr key={d.id}>
                    <td className="py-2.5 px-4">
                      <div className="flex items-center gap-2">
                        <span className={`w-2 h-2 rounded-full shrink-0 ${d.online ? 'bg-emerald-500' : 'bg-slate-300 dark:bg-slate-600'}`} aria-label={d.online ? 'online' : 'offline'} />
                        {nameCell(d)}
                      </div>
                      {d.hostname && d.label && <div className="text-[11px] text-slate-400 pl-4">{d.hostname}</div>}
                    </td>
                    <td className="py-2.5 px-4 text-slate-700 dark:text-slate-300">{d.category ? <Prov v={d.category}>{CATEGORY_LABEL[d.category.value]}</Prov> : '—'}</td>
                    <td className="py-2.5 px-4 text-slate-700 dark:text-slate-300">{d.vendor ? <Prov v={d.vendor}>{d.vendor.value}</Prov> : '—'}</td>
                    <td className="py-2.5 px-4 font-mono text-slate-600 dark:text-slate-400">
                      <div>{d.ip}</div>
                      <div className="text-[11px] text-slate-400" title={d.macRandomized ? 'Private (randomised) address — phones change it per network' : undefined}>
                        {d.mac || 'no MAC'}{d.macRandomized ? ' · private' : ''}
                      </div>
                    </td>
                    <td className="py-2.5 px-4 text-slate-600 dark:text-slate-400">{d.services?.length ? d.services.map((s) => s.name).join(', ') : '—'}</td>
                    <td className="py-2.5 px-4 text-slate-500 whitespace-nowrap" title={`First seen ${new Date(d.firstSeenAtMs).toLocaleString()}`}>
                      {d.online ? 'online now' : ago(d.lastSeenAtMs, nowMs)}
                    </td>
                    <td className="py-2.5 px-4">{trustSelect(d)}</td>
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
