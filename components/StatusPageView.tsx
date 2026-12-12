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
import { CalendarClock, Wrench } from 'lucide-react';
import { db } from '@/lib/firebase';
import { resolveStatusColors, SslStatusBadge, StatusIndicator } from '@/components/StatusBadge';
import { BrandSettingsPanel } from '@/components/BrandSettingsPanel';
import { IframeEmbedGenerator } from '@/components/IframeEmbedGenerator';
import {
  BLUEPRINT_LIMITS,
  DEFAULT_STATUS_COLORS,
  type MaintenanceWindow,
  type PublicStatusItem,
  type PublicWorkspace,
} from '@/lib/types';

interface StatusPageViewProps {
  ownerId: string;
  isOwnerEditing?: boolean;
}

export function StatusPageView({ ownerId, isOwnerEditing = false }: StatusPageViewProps) {
  const [workspace, setWorkspace] = useState<PublicWorkspace | null>(null);
  const [items, setItems] = useState<PublicStatusItem[]>([]);
  const [maintenanceWindows, setMaintenanceWindows] = useState<MaintenanceWindow[]>([]);
  const [nowMs] = useState(() => Date.now());
  const [loading, setLoading] = useState(true);
  const [pageTitleInput, setPageTitleInput] = useState('');
  const [isPublicInput, setIsPublicInput] = useState(true);
  const [logoUrlInput, setLogoUrlInput] = useState('');
  const [accentColorInput, setAccentColorInput] = useState('#0F172A');
  const [operationalColorInput, setOperationalColorInput] = useState(
    DEFAULT_STATUS_COLORS.operational
  );
  const [degradedColorInput, setDegradedColorInput] = useState(DEFAULT_STATUS_COLORS.degraded);
  const [outageColorInput, setOutageColorInput] = useState(DEFAULT_STATUS_COLORS.outage);

  useEffect(() => {
    let active = true;
    async function load() {
      try {
        const wsSnap = await getDoc(doc(db, 'public_workspaces', ownerId));
        if (active && wsSnap.exists()) {
          const data = wsSnap.data() as PublicWorkspace;
          setWorkspace(data);
          setPageTitleInput(data.pageTitle);
          setIsPublicInput(data.isPublic);
          setLogoUrlInput(data.logoUrl || '');
          setAccentColorInput(data.accentColor || '#0F172A');
          setOperationalColorInput(data.operationalColor || DEFAULT_STATUS_COLORS.operational);
          setDegradedColorInput(data.degradedColor || DEFAULT_STATUS_COLORS.degraded);
          setOutageColorInput(data.outageColor || DEFAULT_STATUS_COLORS.outage);
        }

        const q = query(
          collection(db, 'public_status'),
          where('ownerId', '==', ownerId),
          where('isPublic', '==', true),
          limit(50)
        );
        const snap = await getDocs(q);
        if (active) {
          setItems(
            snap.docs
              .map((d) => ({ id: d.id, ...(d.data() as Omit<PublicStatusItem, 'id'>) }))
              .sort((a, b) => a.displayName.localeCompare(b.displayName))
          );
        }

        const mQ = query(
          collection(db, 'maintenance_windows'),
          where('ownerId', '==', ownerId),
          where('isPublic', '==', true),
          limit(20)
        );
        const mSnap = await getDocs(mQ);
        if (active) {
          setMaintenanceWindows(
            mSnap.docs
              .map((d) => ({ id: d.id, ...(d.data() as Omit<MaintenanceWindow, 'id'>) }))
              .sort((a, b) => a.startsAtMs - b.startsAtMs)
          );
        }
      } catch (err) {
        console.error('Failed to load public status:', err);
      } finally {
        if (active) setLoading(false);
      }
    }
    load();
    return () => {
      active = false;
    };
  }, [ownerId]);

  const activeMaintenance = maintenanceWindows.filter(
    (w) =>
      w.status !== 'completed' &&
      w.status !== 'cancelled' &&
      nowMs >= w.startsAtMs &&
      nowMs <= w.endsAtMs
  );
  const upcomingMaintenance = maintenanceWindows.filter(
    (w) => w.status !== 'completed' && w.status !== 'cancelled' && nowMs < w.startsAtMs
  );

  const downCount = items.filter((i) => i.status === 'down').length;
  const degradedCount = items.filter((i) => i.status === 'degraded').length;

  const overallState =
    downCount > 0 ? 'down' : degradedCount > 0 ? 'degraded' : 'up';

  const validHexOr = (val: string | undefined, fallback: string) =>
    val && BLUEPRINT_LIMITS.HEX_COLOR_REGEX.test(val.trim()) ? val.trim().toUpperCase() : fallback;

  const effectiveWorkspace: PublicWorkspace = isOwnerEditing
    ? {
        ownerId,
        pageTitle: pageTitleInput || workspace?.pageTitle || 'Service Status',
        isPublic: isPublicInput,
        logoUrl: logoUrlInput,
        accentColor: validHexOr(accentColorInput, '#0F172A'),
        operationalColor: validHexOr(operationalColorInput, DEFAULT_STATUS_COLORS.operational),
        degradedColor: validHexOr(degradedColorInput, DEFAULT_STATUS_COLORS.degraded),
        outageColor: validHexOr(outageColorInput, DEFAULT_STATUS_COLORS.outage),
      }
    : {
        ownerId,
        pageTitle: workspace?.pageTitle || 'Service Status',
        isPublic: workspace?.isPublic ?? true,
        logoUrl: workspace?.logoUrl || '',
        accentColor: validHexOr(workspace?.accentColor, '#0F172A'),
        operationalColor: validHexOr(workspace?.operationalColor, DEFAULT_STATUS_COLORS.operational),
        degradedColor: validHexOr(workspace?.degradedColor, DEFAULT_STATUS_COLORS.degraded),
        outageColor: validHexOr(workspace?.outageColor, DEFAULT_STATUS_COLORS.outage),
      };

  const statusColors = resolveStatusColors(effectiveWorkspace);
  const bannerStatus: 'up' | 'degraded' | 'down' =
    overallState === 'down'
      ? 'down'
      : overallState === 'degraded' || activeMaintenance.length > 0
        ? 'degraded'
        : 'up';
  const bannerAccentHex =
    bannerStatus === 'down'
      ? statusColors.outage
      : bannerStatus === 'degraded'
        ? statusColors.degraded
        : statusColors.operational;

  function resolveMaintenanceScope(win: MaintenanceWindow): string {
    if (win.monitorIds.length === 0) return 'All Services';
    const names = win.monitorIds
      .map((id) => items.find((i) => i.id === id)?.displayName || 'Service')
      .slice(0, 3);
    const extra = win.monitorIds.length > 3 ? ` +${win.monitorIds.length - 3} more` : '';
    return `${names.join(', ')}${extra}`;
  }

  return (
    <div className="space-y-6">
      {isOwnerEditing && (
        <BrandSettingsPanel
          ownerId={ownerId}
          pageTitle={pageTitleInput}
          isPublic={isPublicInput}
          logoUrl={logoUrlInput}
          accentColor={accentColorInput}
          operationalColor={operationalColorInput}
          degradedColor={degradedColorInput}
          outageColor={outageColorInput}
          onDraftChange={(next) => {
            if (next.pageTitle !== undefined) setPageTitleInput(next.pageTitle);
            if (next.isPublic !== undefined) setIsPublicInput(next.isPublic);
            if (next.logoUrl !== undefined) setLogoUrlInput(next.logoUrl);
            if (next.accentColor !== undefined) setAccentColorInput(next.accentColor);
            if (next.operationalColor !== undefined)
              setOperationalColorInput(next.operationalColor);
            if (next.degradedColor !== undefined) setDegradedColorInput(next.degradedColor);
            if (next.outageColor !== undefined) setOutageColorInput(next.outageColor);
          }}
          onSaved={(saved) => setWorkspace(saved)}
        />
      )}

      {/* Active Scheduled Maintenance Banner */}
      {activeMaintenance.length > 0 && (
        <section
          aria-label="Active Scheduled Maintenance"
          className="bg-amber-50/90 dark:bg-amber-950/35 border border-amber-200 dark:border-amber-900/70 rounded-xl p-5 space-y-3"
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2 text-sm font-semibold text-amber-900 dark:text-amber-300">
              <Wrench className="w-4 h-4 shrink-0" aria-hidden="true" />
              <span>Scheduled Maintenance in Progress</span>
            </div>
            <span className="text-xs font-mono tabular-nums text-amber-800 dark:text-amber-300">
              Planned deployment · Monitoring alerts paused
            </span>
          </div>

          <div className="divide-y divide-amber-200/70 dark:divide-amber-900/50">
            {activeMaintenance.map((win) => (
              <div key={win.id} className="pt-3 first:pt-0 space-y-1">
                <div className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  {win.title}
                </div>
                {win.description && (
                  <p className="text-xs text-slate-700 dark:text-slate-300">{win.description}</p>
                )}
                <div className="flex flex-wrap items-center gap-2 text-xs font-mono tabular-nums text-amber-900 dark:text-amber-300">
                  <span>Scope: {resolveMaintenanceScope(win)}</span>
                  <span aria-hidden="true">·</span>
                  <span>Ends {new Date(win.endsAtMs).toLocaleString()}</span>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Public Status Banner */}
      <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
        <div
          className="h-1.5 w-full"
          style={{ backgroundColor: effectiveWorkspace.accentColor || '#0F172A' }}
        />
        <div className="p-6 space-y-6">
          <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-200 dark:border-slate-800 pb-5">
            <div className="flex items-center gap-3.5 min-w-0">
              {effectiveWorkspace.logoUrl && (
                <Image
                  src={effectiveWorkspace.logoUrl}
                  alt={`${effectiveWorkspace.pageTitle} logo`}
                  width={44}
                  height={44}
                  referrerPolicy="no-referrer"
                  className="w-11 h-11 rounded-lg object-contain border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950 p-1 shrink-0"
                />
              )}
              <div className="min-w-0">
                <h2 className="text-xl font-bold text-slate-900 dark:text-slate-100 truncate">
                  {effectiveWorkspace.pageTitle}
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                  Live multi-region operational status updated automatically on outage detection and 30-second recovery probes.
                </p>
              </div>
            </div>

          <div
            style={{
              borderColor: `${bannerAccentHex}4D`,
              backgroundColor: `${bannerAccentHex}12`,
              color: bannerAccentHex,
            }}
            className="inline-flex items-center gap-2.5 px-4 py-2.5 rounded-lg border text-sm font-semibold"
          >
            <StatusIndicator
              status={bannerStatus}
              customColors={statusColors}
              showLabel={false}
            />
            <span>
              {overallState === 'down'
                ? `${downCount} Service${downCount === 1 ? '' : 's'} Experiencing Outage`
                : activeMaintenance.length > 0
                  ? 'Scheduled Maintenance Active'
                  : overallState === 'degraded'
                    ? 'Partial Performance Degradation'
                    : 'All Systems Operational'}
            </span>
          </div>
        </div>

        {loading ? (
          <div className="space-y-3">
            {[1, 2].map((i) => (
              <div key={i} className="h-14 rounded-lg bg-slate-100 dark:bg-slate-800 animate-pulse" />
            ))}
          </div>
        ) : items.length === 0 ? (
          <div className="py-8 text-center text-sm text-slate-500 dark:text-slate-400">
            No public monitors are currently published on this status page.
          </div>
        ) : (
          <div className="divide-y divide-slate-200 dark:divide-slate-800 border border-slate-200 dark:border-slate-800 rounded-lg">
            {items.map((item) => {
              const itemMaint = activeMaintenance.find(
                (w) => w.monitorIds.length === 0 || w.monitorIds.includes(item.id)
              );

              return (
                <div key={item.id} className="p-4 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <div className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                        {item.displayName}
                      </div>
                      <div className="text-xs font-mono text-slate-500 dark:text-slate-400">
                        {item.displayHost} · {item.regionCount ?? 1} region{(item.regionCount ?? 1) === 1 ? '' : 's'}
                        {itemMaint ? ' · Under planned maintenance' : ''}
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-4 text-xs font-mono tabular-nums">
                      {item.sslStatus && item.sslStatus !== 'unknown' && (
                        <SslStatusBadge
                          sslStatus={item.sslStatus}
                          daysRemaining={item.sslDaysRemaining ?? 0}
                        />
                      )}
                      <span className="text-slate-600 dark:text-slate-400">
                        {item.uptime30d.toFixed(2)}% uptime
                      </span>
                      <span className="text-slate-500 dark:text-slate-400">
                        {item.lastLatencyMs} ms
                      </span>
                      <StatusIndicator status={item.status} customColors={statusColors} />
                    </div>
                  </div>

                  {item.activeIncidentMessage && (
                    <div
                      className={`text-xs rounded-md px-3 py-2 border ${
                        itemMaint
                          ? 'text-amber-800 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/30 border-amber-200 dark:border-amber-900/60'
                          : 'text-red-700 dark:text-red-300 bg-red-50 dark:bg-red-950/30 border-red-200 dark:border-red-900/60'
                      }`}
                    >
                      {item.activeIncidentMessage}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}

        {/* Upcoming Planned Maintenance */}
        {upcomingMaintenance.length > 0 && (
          <div className="border-t border-slate-200 dark:border-slate-800 pt-4 space-y-2">
            <div className="flex items-center gap-2 text-xs font-semibold text-slate-700 dark:text-slate-300">
              <CalendarClock className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Upcoming Scheduled Maintenance</span>
            </div>
            <div className="space-y-2">
              {upcomingMaintenance.map((win) => (
                <div
                  key={win.id}
                  className="text-xs rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/50 px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2"
                >
                  <span className="font-medium text-slate-900 dark:text-slate-100">
                    {win.title} · {resolveMaintenanceScope(win)}
                  </span>
                  <span className="font-mono tabular-nums text-slate-500 dark:text-slate-400">
                    {new Date(win.startsAtMs).toLocaleString()} →{' '}
                    {new Date(win.endsAtMs).toLocaleString()}
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}
        </div>
      </section>

      {/* Public Status Iframe Embed Code Generator */}
      {isOwnerEditing && (
        <IframeEmbedGenerator
          ownerId={ownerId}
          workspace={effectiveWorkspace}
          items={items}
          activeMaintenance={activeMaintenance}
        />
      )}
    </div>
  );
}
