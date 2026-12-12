'use client';

import React, { useEffect, useState } from 'react';
import Image from 'next/image';
import {
  collection,
  doc,
  getDoc,
  getDocs,
  limit,
  query,
  where,
} from 'firebase/firestore';
import { ExternalLink, Globe, Lock, Wrench } from 'lucide-react';
import { db } from '@/lib/firebase';
import { resolveStatusColors, StatusIndicator } from '@/components/StatusBadge';
import type { MaintenanceWindow, PublicStatusItem, PublicWorkspace } from '@/lib/types';

export type EmbedMode = 'card' | 'badge';
export type EmbedTheme = 'auto' | 'light' | 'dark';

interface StatusEmbedCardProps {
  ownerId: string;
  preloadedWorkspace?: PublicWorkspace | null;
  preloadedItems?: PublicStatusItem[];
  preloadedMaintenance?: MaintenanceWindow[];
  compact?: boolean;
  mode?: EmbedMode;
  theme?: EmbedTheme;
}

export function StatusEmbedCard({
  ownerId,
  preloadedWorkspace,
  preloadedItems,
  preloadedMaintenance,
  compact = false,
  mode = 'card',
  theme = 'auto',
}: StatusEmbedCardProps) {
  const [fetchedWorkspace, setFetchedWorkspace] = useState<PublicWorkspace | null>(null);
  const [fetchedItems, setFetchedItems] = useState<PublicStatusItem[]>([]);
  const [fetchedMaintenance, setFetchedMaintenance] = useState<MaintenanceWindow[]>([]);
  const [nowMs] = useState(() => Date.now());
  const [loading, setLoading] = useState(!preloadedItems);

  useEffect(() => {
    if (preloadedItems) return;
    let active = true;

    async function loadEmbed() {
      try {
        const wsSnap = await getDoc(doc(db, 'public_workspaces', ownerId));
        if (active && wsSnap.exists()) {
          setFetchedWorkspace(wsSnap.data() as PublicWorkspace);
        }

        const q = query(
          collection(db, 'public_status'),
          where('ownerId', '==', ownerId),
          where('isPublic', '==', true),
          limit(20)
        );
        const snap = await getDocs(q);
        if (active) {
          setFetchedItems(
            snap.docs
              .map((d) => ({ id: d.id, ...(d.data() as Omit<PublicStatusItem, 'id'>) }))
              .sort((a, b) => a.displayName.localeCompare(b.displayName))
          );
        }

        const mQ = query(
          collection(db, 'maintenance_windows'),
          where('ownerId', '==', ownerId),
          where('isPublic', '==', true),
          limit(10)
        );
        const mSnap = await getDocs(mQ);
        if (active) {
          setFetchedMaintenance(
            mSnap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<MaintenanceWindow, 'id'>) }))
          );
        }
      } catch (err) {
        console.error('Embed card failed to load status:', err);
      } finally {
        if (active) setLoading(false);
      }
    }

    loadEmbed();
    return () => {
      active = false;
    };
  }, [ownerId, preloadedItems]);

  const workspace = preloadedWorkspace !== undefined ? preloadedWorkspace : fetchedWorkspace;
  const items = preloadedItems ?? fetchedItems;
  const activeMaintenance = (preloadedMaintenance ?? fetchedMaintenance).filter(
    (w) =>
      w.status !== 'completed' &&
      w.status !== 'cancelled' &&
      nowMs >= w.startsAtMs &&
      nowMs <= w.endsAtMs
  );

  const upCount = items.filter((i) => i.status === 'up').length;
  const downCount = items.filter((i) => i.status === 'down').length;
  const degradedCount = items.filter((i) => i.status === 'degraded').length;

  const overallStatus =
    downCount > 0
      ? 'down'
      : degradedCount > 0 || activeMaintenance.length > 0
        ? 'degraded'
        : 'up';

  const statusHeadline =
    downCount > 0
      ? `${downCount} Service${downCount === 1 ? '' : 's'} Down`
      : activeMaintenance.length > 0
        ? 'Scheduled Maintenance'
        : degradedCount > 0
          ? 'Partial Degradation'
          : 'All Systems Operational';

  const avgUptime =
    items.length > 0
      ? (items.reduce((acc, i) => acc + i.uptime30d, 0) / items.length).toFixed(2)
      : '100.00';

  const avgLatency = (() => {
    const valid = items.filter((i) => i.lastLatencyMs > 0);
    if (!valid.length) return 0;
    return Math.round(valid.reduce((a, b) => a + b.lastLatencyMs, 0) / valid.length);
  })();

  const totalRegions = items.reduce(
    (max, item) => Math.max(max, item.regionCount ?? 1),
    items.length > 0 ? 1 : 0
  );

  const brandAccent =
    workspace?.accentColor && /^#[0-9a-fA-F]{6}$/.test(workspace.accentColor)
      ? workspace.accentColor
      : '#0F172A';
  const brandLogoUrl = workspace?.logoUrl || '';
  const statusColors = resolveStatusColors(workspace);

  // Explicit theme palette classes so ?theme=light|dark works identically in any iframe context
  const palette =
    theme === 'dark'
      ? {
          surface: 'bg-slate-900 border-slate-800 text-slate-100',
          subSurface: 'bg-slate-950/60 border-slate-800',
          border: 'border-slate-800',
          divide: 'divide-slate-800',
          heading: 'text-slate-100',
          muted: 'text-slate-400',
          link: 'text-slate-300 hover:text-white',
          skeleton: 'bg-slate-800',
          maintBanner: 'bg-amber-950/40 border-amber-900/60 text-amber-300',
          tlsText: 'text-emerald-400',
        }
      : theme === 'light'
        ? {
            surface: 'bg-white border-slate-200 text-slate-900',
            subSurface: 'bg-slate-50 border-slate-200',
            border: 'border-slate-200',
            divide: 'divide-slate-200',
            heading: 'text-slate-900',
            muted: 'text-slate-500',
            link: 'text-slate-700 hover:text-slate-900',
            skeleton: 'bg-slate-100',
            maintBanner: 'bg-amber-50/90 border-amber-200 text-amber-900',
            tlsText: 'text-emerald-700',
          }
        : {
            surface: 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-800 text-slate-900 dark:text-slate-100',
            subSurface: 'bg-slate-50 dark:bg-slate-950/60 border-slate-200 dark:border-slate-800',
            border: 'border-slate-200 dark:border-slate-800',
            divide: 'divide-slate-200 dark:divide-slate-800',
            heading: 'text-slate-900 dark:text-slate-100',
            muted: 'text-slate-500 dark:text-slate-400',
            link: 'text-slate-700 dark:text-slate-300 hover:text-slate-900 dark:hover:text-slate-100',
            skeleton: 'bg-slate-100 dark:bg-slate-800',
            maintBanner: 'bg-amber-50/90 dark:bg-amber-950/35 border-amber-200 dark:border-amber-900/60 text-amber-900 dark:text-amber-300',
            tlsText: 'text-emerald-700 dark:text-emerald-400',
          };

  if (loading) {
    if (mode === 'badge') {
      return (
        <div className={`w-full max-w-[360px] border rounded-lg px-3.5 py-2.5 flex items-center justify-between gap-3 ${palette.surface}`}>
          <div className={`h-3.5 w-36 rounded animate-pulse ${palette.skeleton}`} />
          <div className={`h-3.5 w-14 rounded animate-pulse ${palette.skeleton}`} />
        </div>
      );
    }
    return (
      <div className={`w-full max-w-md border rounded-xl p-5 space-y-3 ${palette.surface}`}>
        <div className={`h-4 w-40 rounded animate-pulse ${palette.skeleton}`} />
        <div className={`h-10 w-full rounded animate-pulse ${palette.skeleton}`} />
      </div>
    );
  }

  if (mode === 'badge') {
    return (
      <a
        href={`/status/${ownerId}`}
        target="_blank"
        rel="noreferrer"
        style={{ borderTopWidth: '2px', borderTopColor: brandAccent }}
        className={`group w-full max-w-[360px] border rounded-lg px-3.5 py-2.5 flex items-center justify-between gap-3 shadow-xs transition-colors ${palette.surface}`}
      >
        <div className="flex items-center gap-2.5 min-w-0">
          {brandLogoUrl ? (
            <Image
              src={brandLogoUrl}
              alt={`${workspace?.pageTitle || 'Service'} logo`}
              width={24}
              height={24}
              referrerPolicy="no-referrer"
              className="w-6 h-6 rounded object-contain shrink-0"
            />
          ) : null}
          <StatusIndicator status={overallStatus} customColors={statusColors} showLabel={false} />
          <div className="min-w-0">
            <div className={`text-xs font-semibold truncate ${palette.heading}`}>
              {statusHeadline}
            </div>
            <div className={`text-[10px] truncate ${palette.muted}`}>
              {workspace?.pageTitle || 'Service Status'}
            </div>
          </div>
        </div>

        <div className={`flex items-center gap-1.5 shrink-0 font-mono tabular-nums text-[11px] ${palette.muted}`}>
          <span className={`font-semibold ${palette.heading}`}>{avgUptime}%</span>
          <ExternalLink className="w-3 h-3 opacity-70 group-hover:opacity-100 transition-opacity" aria-hidden="true" />
        </div>
      </a>
    );
  }

  return (
    <div className={`w-full max-w-md border rounded-xl overflow-hidden ${palette.surface}`}>
      <div className="h-1 w-full" style={{ backgroundColor: brandAccent }} />

      {/* Summary Header */}
      <div className={`px-5 py-4 border-b flex items-center justify-between gap-3 ${palette.border}`}>
        <div className="flex items-center gap-3 min-w-0">
          {brandLogoUrl ? (
            <Image
              src={brandLogoUrl}
              alt={`${workspace?.pageTitle || 'Service'} logo`}
              width={32}
              height={32}
              referrerPolicy="no-referrer"
              className="w-8 h-8 rounded-md object-contain shrink-0"
            />
          ) : null}
          <div className="min-w-0">
            <div className={`text-sm font-bold truncate ${palette.heading}`}>
              {workspace?.pageTitle || 'Service Status'}
            </div>
            <div className={`text-[11px] font-mono tabular-nums mt-0.5 ${palette.muted}`}>
              {upCount}/{items.length} services up · {avgUptime}% SLA
            </div>
          </div>
        </div>

        <StatusIndicator status={overallStatus} customColors={statusColors} />
      </div>

      {/* Active Maintenance Banner */}
      {activeMaintenance.length > 0 && (
        <div className={`px-5 py-2.5 border-b flex items-center justify-between gap-2 text-[11px] ${palette.maintBanner}`}>
          <span className="inline-flex items-center gap-1.5 font-medium truncate">
            <Wrench className="w-3 h-3 shrink-0" aria-hidden="true" />
            <span className="truncate">Maintenance: {activeMaintenance[0].title}</span>
          </span>
          <span className="font-mono tabular-nums shrink-0">
            Ends {new Date(activeMaintenance[0].endsAtMs).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
          </span>
        </div>
      )}

      {/* Compact Metric Strip */}
      <div className={`grid grid-cols-3 divide-x border-b text-center ${palette.divide} ${palette.subSurface}`}>
        <div className="py-2.5 px-2">
          <div className={`text-[10px] ${palette.muted}`}>30d Uptime</div>
          <div className={`text-xs font-semibold font-mono tabular-nums mt-0.5 ${palette.heading}`}>
            {avgUptime}%
          </div>
        </div>
        <div className="py-2.5 px-2">
          <div className={`text-[10px] ${palette.muted}`}>Avg Latency</div>
          <div className={`text-xs font-semibold font-mono tabular-nums mt-0.5 ${palette.heading}`}>
            {avgLatency} ms
          </div>
        </div>
        <div className="py-2.5 px-2">
          <div className={`text-[10px] ${palette.muted}`}>Edge Regions</div>
          <div className={`text-xs font-semibold font-mono tabular-nums mt-0.5 ${palette.heading}`}>
            {totalRegions} active
          </div>
        </div>
      </div>

      {/* Compact Service Breakdown */}
      {!compact && items.length > 0 && (
        <div className={`divide-y max-h-56 overflow-y-auto ${palette.divide}`}>
          {items.slice(0, 5).map((item) => (
            <div
              key={item.id}
              className="px-5 py-2.5 flex items-center justify-between gap-3 text-xs"
            >
              <div className="min-w-0">
                <div className={`font-medium truncate ${palette.heading}`}>
                  {item.displayName}
                </div>
                <div className={`flex items-center gap-2 text-[11px] font-mono ${palette.muted}`}>
                  <span className="truncate max-w-[130px]">{item.displayHost}</span>
                  {item.sslStatus === 'valid' && (
                    <span className={`inline-flex items-center gap-0.5 ${palette.tlsText}`}>
                      <Lock className="w-2.5 h-2.5" aria-hidden="true" />
                      <span>TLS</span>
                    </span>
                  )}
                </div>
              </div>

              <div className="flex items-center gap-3 shrink-0">
                <span className={`font-mono tabular-nums text-[11px] ${palette.muted}`}>
                  {item.lastLatencyMs} ms
                </span>
                <StatusIndicator status={item.status} customColors={statusColors} showLabel={false} />
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Footer Link */}
      <div className={`px-5 py-2.5 border-t flex items-center justify-between text-[11px] ${palette.subSurface} ${palette.muted}`}>
        <span className="inline-flex items-center gap-1">
          <Globe className="w-3 h-3" aria-hidden="true" />
          <span>Live Uptime Summary</span>
        </span>
        <a
          href={`/status/${ownerId}`}
          target="_blank"
          rel="noreferrer"
          className={`inline-flex items-center gap-1 font-medium ${palette.link}`}
        >
          <span>Full Status</span>
          <ExternalLink className="w-3 h-3" aria-hidden="true" />
        </a>
      </div>
    </div>
  );
}
