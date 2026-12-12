'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  collection,
  documentId,
  limit,
  limitToLast,
  onSnapshot,
  orderBy,
  query,
  where,
  type CollectionReference,
  type QueryDocumentSnapshot,
} from 'firebase/firestore';
import {
  Activity,
  Bell,
  Download,
  FileText,
  Globe,
  Lock,
  LogOut,
  Menu,
  Moon,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  Server,
  Sun,
  Trash2,
  Wrench,
  Network,
  X,
  Zap,
} from 'lucide-react';
import { db, handleFirestoreError, OperationType } from '@/lib/firebase';
import { MonitorList } from '@/components/MonitorList';
import { QuickAddMonitor } from '@/components/QuickAddMonitor';
import { HistoryPanel } from '@/components/HistoryPanel';
import { NetworkPanel } from '@/components/network/NetworkPanel';
import { SystemHealthStrip, useSystemStatus } from '@/components/SystemHealth';
import type { MonitorActionHandlers } from '@/components/MonitorActionsMenu';
import { useFirebaseAuth } from '@/components/FirebaseProvider';
import {
  createMonitor,
  fetchMonitorChecks,
  isMissingIndexError,
  setMonitorMute,
  setMonitorPaused,
  getActiveMaintenanceForMonitor,
  isWindowActiveAt,
  normalizeMonitor,
  removeMonitor,
  runHealthCheckForMonitor,
  seedSampleWorkspace,
  toggleSimulateOutage,
  updateMonitorSettings,
} from '@/lib/monitor-store';
import { downloadIncidentsCsv } from '@/lib/csv';
import { SslStatusBadge, StatusIndicator } from '@/components/StatusBadge';
import { UptimeCharts } from '@/components/UptimeCharts';
import { HourlyLatencyHeatmap } from '@/components/HourlyLatencyHeatmap';
import { MonitorModal } from '@/components/MonitorModal';
import { IntegrationsPanel } from '@/components/IntegrationsPanel';
import { MaintenancePanel } from '@/components/MaintenancePanel';
import { StatusPageView } from '@/components/StatusPageView';
import {
  MIN_CONFIRM_REGIONS,
  REGION_LABEL_MAP,
  type AlertLog,
  type ApiToken,
  type Incident,
  type Integration,
  type MaintenanceWindow,
  type Monitor,
  type MonitorCheck,
  type RegionCode,
} from '@/lib/types';

/**
 * Live, newest-first listener. Needs the composite index in firestore.indexes.json;
 * until it is deployed, falls back to document-ID order (IDs embed a timestamp).
 */
function subscribeNewestFirst(
  col: CollectionReference,
  ownerId: string,
  field: string,
  max: number,
  onDocs: (docs: QueryDocumentSnapshot[]) => void,
  label: string
): () => void {
  let unsub = onSnapshot(
    query(col, where('ownerId', '==', ownerId), orderBy(field, 'desc'), limit(max)),
    (snap) => onDocs(snap.docs),
    (err) => {
      if (!isMissingIndexError(err)) {
        handleFirestoreError(err, OperationType.LIST, label);
      }
      console.warn(`[PulseGuard] ${label} index not deployed yet — run: npx firebase deploy --only firestore`);
      unsub = onSnapshot(
        query(col, where('ownerId', '==', ownerId), orderBy(documentId()), limitToLast(max)),
        (snap) => onDocs(snap.docs),
        () =>
          (unsub = onSnapshot(
            query(col, where('ownerId', '==', ownerId), limit(max)),
            (snap) => onDocs(snap.docs),
            (e) => handleFirestoreError(e, OperationType.LIST, label)
          ))
      );
    }
  );
  return () => unsub();
}

const SERVER_SCHEDULER_ENABLED = process.env.NEXT_PUBLIC_SERVER_SCHEDULER === 'true';

type ActiveTab = 'overview' | 'network' | 'incidents' | 'maintenance' | 'integrations' | 'status';

/** Network Intelligence UI is hidden unless this build flag is on (off in production). */
const NETWORK_UI_ENABLED = process.env.NEXT_PUBLIC_NETWORK_INTELLIGENCE === 'true';

export function DashboardApp() {
  const { user, authReady, logOut } = useFirebaseAuth();
  const uid = user?.uid;
  const emailVerified = Boolean(user?.emailVerified);

  const [activeTab, setActiveTab] = useState<ActiveTab>('overview');
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [darkMode, setDarkMode] = useState(
    () => typeof document !== 'undefined' && document.documentElement.classList.contains('dark')
  );

  const [monitors, setMonitors] = useState<Monitor[]>([]);
  const [incidents, setIncidents] = useState<Incident[]>([]);
  const [integrations, setIntegrations] = useState<Integration[]>([]);
  const [alertLogs, setAlertLogs] = useState<AlertLog[]>([]);
  const [maintenanceWindows, setMaintenanceWindows] = useState<MaintenanceWindow[]>([]);
  const [apiTokens, setApiTokens] = useState<ApiToken[]>([]);
  const [loadingData, setLoadingData] = useState(true);

  const [selectedMonitorId, setSelectedMonitorId] = useState<string | null>(null);
  const [selectedChecks, setSelectedChecks] = useState<MonitorCheck[]>([]);
  const [loadedChecksMonitorId, setLoadedChecksMonitorId] = useState<string | null>(null);

  const [modalOpen, setModalOpen] = useState(false);
  const [editingMonitor, setEditingMonitor] = useState<Monitor | null>(null);

  const [checkingIds, setCheckingIds] = useState<Record<string, boolean>>({});
  const [seeding, setSeeding] = useState(false);
  const [bannerError, setBannerError] = useState<string | null>(null);
  const [nowTickMs, setNowTickMs] = useState(() => Date.now());

  // Server scheduler heartbeat. If it stalls, this open tab takes over checking.
  const { status: systemStatus, notAllowed, error: systemError } = useSystemStatus(user);
  const schedulerStale = Boolean(systemStatus && (systemStatus.scheduler.stale || !systemStatus.scheduler.configured));
  const browserRunsChecks = !SERVER_SCHEDULER_ENABLED || schedulerStale;
  const browserRunsChecksRef = useRef(browserRunsChecks);
  useEffect(() => {
    browserRunsChecksRef.current = browserRunsChecks;
  }, [browserRunsChecks]);

  // Refs for clean 1-second timer scheduler without re-subscribing intervals
  const monitorsRef = useRef<Monitor[]>([]);
  const integrationsRef = useRef<Integration[]>([]);
  const maintenanceRef = useRef<MaintenanceWindow[]>([]);
  const checkingRef = useRef<Record<string, boolean>>({});
  const selectedChecksRef = useRef<MonitorCheck[]>([]);
  const selectedIdRef = useRef<string | null>(null);

  useEffect(() => {
    monitorsRef.current = monitors;
  }, [monitors]);
  useEffect(() => {
    integrationsRef.current = integrations;
  }, [integrations]);
  useEffect(() => {
    maintenanceRef.current = maintenanceWindows;
  }, [maintenanceWindows]);
  useEffect(() => {
    checkingRef.current = checkingIds;
  }, [checkingIds]);
  useEffect(() => {
    selectedChecksRef.current = selectedChecks;
  }, [selectedChecks]);
  useEffect(() => {
    selectedIdRef.current = selectedMonitorId;
  }, [selectedMonitorId]);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', darkMode);
    try {
      localStorage.setItem('pulseguard.theme', darkMode ? 'dark' : 'light');
    } catch {
      // ignore (private mode)
    }
  }, [darkMode]);

  // Real-time Firestore listeners (strictly gated on authReady && uid && emailVerified)
  useEffect(() => {
    if (!authReady || !uid || !emailVerified) return;

    const monitorsQ = query(
      collection(db, 'monitors'),
      where('ownerId', '==', uid),
      limit(50)
    );
    const unsubMonitors = onSnapshot(
      monitorsQ,
      (snap) => {
        const list = snap.docs
          .map((d) => normalizeMonitor(d.id, d.data() as Partial<Monitor>))
          .sort((a, b) => a.name.localeCompare(b.name));
        setMonitors(list);
        setSelectedMonitorId((prev) => {
          if (prev && list.some((m) => m.id === prev)) return prev;
          return list[0]?.id ?? null;
        });
        setLoadingData(false);
      },
      (err) => {
        setLoadingData(false);
        handleFirestoreError(err, OperationType.LIST, 'monitors');
      }
    );

    const unsubIncidents = subscribeNewestFirst(
      collection(db, 'incidents'),
      uid,
      'startedAtMs',
      300,
      (docs) =>
        setIncidents(
          docs
            .map((d) => ({ id: d.id, ...(d.data() as Omit<Incident, 'id'>) }))
            .sort((a, b) => b.startedAtMs - a.startedAtMs)
        ),
      'incidents'
    );

    const integrationsQ = query(
      collection(db, 'integrations'),
      where('ownerId', '==', uid),
      limit(50)
    );
    const unsubIntegrations = onSnapshot(
      integrationsQ,
      (snap) => {
        const list = snap.docs
          .map((d) => ({ id: d.id, ...(d.data() as Omit<Integration, 'id'>) }))
          .sort((a, b) => a.name.localeCompare(b.name));
        setIntegrations(list);
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'integrations')
    );

    const unsubLogs = subscribeNewestFirst(
      collection(db, 'alert_logs'),
      uid,
      'dispatchedAtMs',
      300,
      (docs) =>
        setAlertLogs(
          docs
            .map((d) => ({ id: d.id, ...(d.data() as Omit<AlertLog, 'id'>) }))
            .sort((a, b) => b.dispatchedAtMs - a.dispatchedAtMs)
        ),
      'alert_logs'
    );

    const maintQ = query(
      collection(db, 'maintenance_windows'),
      where('ownerId', '==', uid),
      limit(50)
    );
    const unsubMaint = onSnapshot(
      maintQ,
      (snap) => {
        const list = snap.docs
          .map((d) => ({ id: d.id, ...(d.data() as Omit<MaintenanceWindow, 'id'>) }))
          .sort((a, b) => b.startsAtMs - a.startsAtMs);
        setMaintenanceWindows(list);
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'maintenance_windows')
    );

    const tokensQ = query(
      collection(db, 'api_tokens'),
      where('ownerId', '==', uid),
      limit(20)
    );
    const unsubTokens = onSnapshot(
      tokensQ,
      (snap) => {
        const list = snap.docs
          .map((d) => ({ id: d.id, ...(d.data() as Omit<ApiToken, 'id'>) }))
          .sort((a, b) => (a.status === b.status ? a.name.localeCompare(b.name) : a.status === 'active' ? -1 : 1));
        setApiTokens(list);
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'api_tokens')
    );

    return () => {
      unsubMonitors();
      unsubIncidents();
      unsubIntegrations();
      unsubLogs();
      unsubMaint();
      unsubTokens();
    };
  }, [authReady, uid, emailVerified]);

  useEffect(() => {
    if (!selectedMonitorId || !uid) return;
    let cancelled = false;
    fetchMonitorChecks(selectedMonitorId, uid)
      .then((checks) => {
        if (!cancelled) {
          setSelectedChecks(checks);
          setLoadedChecksMonitorId(selectedMonitorId);
        }
      })
      .catch((err) => {
        console.error('Failed to load monitor checks:', err);
        if (!cancelled) setLoadedChecksMonitorId(selectedMonitorId);
      });
    return () => {
      cancelled = true;
    };
  }, [selectedMonitorId, uid]);

  const loadingChecks = Boolean(selectedMonitorId && loadedChecksMonitorId !== selectedMonitorId);

  const executeCheck = useCallback(
    async (monitor: Monitor, isRecoveryProbe: boolean, forceSslCheck = false) => {
      if (checkingRef.current[monitor.id]) return;
      setCheckingIds((prev) => ({ ...prev, [monitor.id]: true }));
      checkingRef.current = { ...checkingRef.current, [monitor.id]: true };
      setBannerError(null);

      try {
        const checksPool =
          selectedIdRef.current === monitor.id
            ? selectedChecksRef.current
            : uid
              ? await fetchMonitorChecks(monitor.id, uid)
              : [];

        await runHealthCheckForMonitor({
          monitor,
          integrations: integrationsRef.current,
          recentChecks: checksPool,
          isRecoveryProbe,
          maintenanceWindows: maintenanceRef.current,
          forceSslCheck,
        });

        if (selectedIdRef.current === monitor.id && uid) {
          const updated = await fetchMonitorChecks(monitor.id, uid);
          setSelectedChecks(updated);
        }
      } catch (err) {
        setBannerError(err instanceof Error ? err.message : 'Health check failed');
      } finally {
        setCheckingIds((prev) => ({ ...prev, [monitor.id]: false }));
        checkingRef.current = { ...checkingRef.current, [monitor.id]: false };
      }
    },
    [uid]
  );

  // Automated 30-second recovery loop & standard cadence scheduler.
  // When the server scheduler (/api/cron/tick) is enabled it owns the cadence and the
  // browser only refreshes its clock; manual "Check" buttons still work.
  useEffect(() => {
    if (!authReady || !uid || !emailVerified) return;

    const timer = setInterval(() => {
      const now = Date.now();
      setNowTickMs(now);
      if (!browserRunsChecksRef.current) return;

      for (const mon of monitorsRef.current) {
        if (mon.status === 'paused') continue;
        if (checkingRef.current[mon.id]) continue;

        const isDown = mon.status === 'down';
        const intervalMs = (isDown ? mon.downRetrySec || 30 : mon.normalIntervalSec) * 1000;
        const elapsed = now - mon.lastCheckedAtMs;

        if (elapsed >= intervalMs) {
          executeCheck(mon, isDown);
        }
      }
    }, 1000);

    return () => clearInterval(timer);
  }, [authReady, uid, emailVerified, executeCheck]);

  const selectedMonitor = useMemo(
    () => monitors.find((m) => m.id === selectedMonitorId) ?? monitors[0] ?? null,
    [monitors, selectedMonitorId]
  );

  const downMonitors = useMemo(
    () => monitors.filter((m) => m.status === 'down'),
    [monitors]
  );

  const activeIncidents = useMemo(
    () => incidents.filter((i) => i.status === 'down'),
    [incidents]
  );

  const globalUptime = useMemo(() => {
    if (monitors.length === 0) return '100.00';
    const avg = monitors.reduce((acc, m) => acc + m.uptime30d, 0) / monitors.length;
    return avg.toFixed(2);
  }, [monitors]);

  const avgLatency = useMemo(() => {
    const responsive = monitors.filter((m) => m.lastLatencyMs > 0);
    if (responsive.length === 0) return 0;
    return Math.round(
      responsive.reduce((acc, m) => acc + m.lastLatencyMs, 0) / responsive.length
    );
  }, [monitors]);

  const [pingingAll, setPingingAll] = useState(false);
  async function handleCheckAllNow() {
    setPingingAll(true);
    try {
      const queue = monitors.filter((m) => m.status !== 'paused');
      const workers = Array.from({ length: Math.min(4, queue.length) }, async () => {
        for (let m = queue.shift(); m; m = queue.shift()) {
          await executeCheck(m, m.status === 'down');
        }
      });
      await Promise.all(workers);
    } finally {
      setPingingAll(false);
    }
  }

  async function handleQuickAdd(url: string, name: string) {
    if (!uid) return;
    const created = await createMonitor({
      ownerId: uid,
      name,
      url,
      normalIntervalSec: 60,
      timeoutMs: 8000,
      isPublic: true,
      regions: [],
      sslWarnDays: 30,
    });
    setSelectedMonitorId(created.id);
    void executeCheck(created, false, true);
  }

  const monitorHandlers: MonitorActionHandlers = {
    onCheck: (m) => void executeCheck(m, m.status === 'down'),
    onToggleSimulate: (m) => void handleToggleSimulate(m),
    onMute: (m, untilMs) => void setMonitorMute(m, untilMs).catch((e) => setBannerError(String(e?.message || e))),
    onTogglePause: (m) =>
      void setMonitorPaused(m, m.status !== 'paused').catch((e) => setBannerError(String(e?.message || e))),
    onEdit: (m) => {
      setEditingMonitor(m);
      setModalOpen(true);
    },
    onDelete: (m) => void removeMonitor(m.id, uid),
  };

  async function handleToggleSimulate(monitor: Monitor) {
    const nextSim = !monitor.simulatedDown;
    await toggleSimulateOutage(monitor, nextSim);
    await executeCheck({ ...monitor, simulatedDown: nextSim }, monitor.status === 'down');
  }

  async function handleSeedSample() {
    if (!uid) return;
    setSeeding(true);
    try {
      await seedSampleWorkspace(uid);
    } finally {
      setSeeding(false);
    }
  }

  function getRemainingSec(mon: Monitor): number {
    if (mon.status === 'paused') return 0;
    const intervalSec = mon.status === 'down' ? mon.downRetrySec || 30 : mon.normalIntervalSec;
    const elapsedSec = Math.floor((nowTickMs - mon.lastCheckedAtMs) / 1000);
    return Math.max(0, intervalSec - elapsedSec);
  }

  const activeMaintenanceWindows = useMemo(
    () => maintenanceWindows.filter((w) => isWindowActiveAt(w, nowTickMs)),
    [maintenanceWindows, nowTickMs]
  );

  const navItems: Array<{ id: ActiveTab; label: string; icon: React.ReactNode }> = [
    { id: 'overview', label: 'Overview', icon: <Activity className="w-4 h-4 shrink-0" /> },
    ...(NETWORK_UI_ENABLED
      ? [{ id: 'network' as const, label: 'Network', icon: <Network className="w-4 h-4 shrink-0" /> }]
      : []),
    { id: 'incidents', label: 'History', icon: <FileText className="w-4 h-4 shrink-0" /> },
    { id: 'maintenance', label: 'Maintenance', icon: <Wrench className="w-4 h-4 shrink-0" /> },
    { id: 'integrations', label: 'Alerts', icon: <Bell className="w-4 h-4 shrink-0" /> },
    { id: 'status', label: 'Status Page', icon: <Globe className="w-4 h-4 shrink-0" /> },
  ];

  const tabHeadingMap: Record<ActiveTab, string> = {
    overview: 'Monitors',
    network: 'Network Intelligence',
    incidents: 'History',
    maintenance: 'Maintenance',
    integrations: 'Alert channels',
    status: 'Public status page',
  };

  if (notAllowed) {
    return (
      <div className="min-h-[100dvh] flex items-center justify-center p-6 bg-slate-50 dark:bg-slate-950">
        <div className="max-w-sm w-full bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-6 space-y-4 text-center">
          <h1 className="text-base font-semibold text-slate-900 dark:text-slate-100">This PulseGuard is private</h1>
          <p className="text-sm text-slate-600 dark:text-slate-400">
            {user?.email} isn&apos;t on this instance&apos;s allowed list.
          </p>
          <button
            type="button"
            onClick={logOut}
            className="w-full px-4 py-2.5 text-sm font-medium rounded-xl bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900"
          >
            Sign out
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen flex bg-slate-50 text-slate-900 dark:bg-slate-950 dark:text-slate-100">
      {/* Sidebar Navigation (Desktop) */}
      <aside className="hidden lg:flex w-64 shrink-0 flex-col border-r border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
        <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800">
          <span className="text-base font-bold tracking-tight text-slate-900 dark:text-slate-100">
            PulseGuard Uptime
          </span>
        </div>

        <nav className="flex-1 p-3 space-y-1">
          {navItems.map((item) => {
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveTab(item.id)}
                className={`w-full flex items-center justify-between px-3 py-2.5 text-sm font-medium rounded-lg transition-colors whitespace-nowrap ${
                  active
                    ? 'bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900'
                    : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-slate-900 dark:hover:text-slate-100'
                }`}
              >
                <span className="flex items-center gap-2.5">
                  {item.icon}
                  <span>{item.label}</span>
                </span>
                {item.id === 'incidents' && activeIncidents.length > 0 && (
                  <span className="font-mono text-xs font-semibold text-red-600 dark:text-red-400">
                    {activeIncidents.length}
                  </span>
                )}
                {item.id === 'maintenance' && activeMaintenanceWindows.length > 0 && (
                  <span className="font-mono text-xs font-semibold text-amber-600 dark:text-amber-400">
                    {activeMaintenanceWindows.length}
                  </span>
                )}
              </button>
            );
          })}

          {downMonitors.length > 0 && (
            <div className="mt-6 pt-4 border-t border-slate-200 dark:border-slate-800 px-2 space-y-2.5">
              <div className="text-xs font-semibold text-red-700 dark:text-red-400">
                Active 30s Recovery Watch
              </div>
              {downMonitors.map((dm) => (
                <div
                  key={dm.id}
                  className="text-xs rounded-lg border border-red-200 dark:border-red-900/60 bg-red-50/70 dark:bg-red-950/30 p-2.5 space-y-1"
                >
                  <div className="font-medium text-slate-900 dark:text-slate-100 truncate">
                    {dm.name}
                  </div>
                  <div className="font-mono tabular-nums text-[11px] text-red-700 dark:text-red-300">
                    {checkingIds[dm.id]
                      ? 'Pinging server...'
                      : `Next retry in ${getRemainingSec(dm)}s`}
                  </div>
                </div>
              ))}
            </div>
          )}
        </nav>

        <div className="p-4 border-t border-slate-200 dark:border-slate-800 space-y-3">
          <div className="text-xs text-slate-500 dark:text-slate-400 truncate">
            {user?.email}
          </div>
          <div className="flex items-center justify-between gap-2">
            <button
              type="button"
              onClick={() => setDarkMode((d) => !d)}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
            >
              {darkMode ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
              <span>{darkMode ? 'Light' : 'Dark'}</span>
            </button>
            <button
              type="button"
              onClick={logOut}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
            >
              <LogOut className="w-3.5 h-3.5" />
              <span>Sign Out</span>
            </button>
          </div>
        </div>
      </aside>

      {/* Mobile Drawer */}
      {mobileNavOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div
            className="fixed inset-0 bg-slate-950/50"
            onClick={() => setMobileNavOpen(false)}
          />
          <div className="relative w-64 max-w-[80vw] bg-white dark:bg-slate-900 border-r border-slate-200 dark:border-slate-800 p-4 flex flex-col justify-between z-10">
            <div>
              <div className="flex items-center justify-between pb-4 border-b border-slate-200 dark:border-slate-800">
                <span className="text-base font-bold">PulseGuard Uptime</span>
                <button
                  type="button"
                  onClick={() => setMobileNavOpen(false)}
                  aria-label="Close navigation"
                  className="p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <nav className="mt-4 space-y-1">
                {navItems.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      setActiveTab(item.id);
                      setMobileNavOpen(false);
                    }}
                    className={`w-full flex items-center gap-2.5 px-3 py-2.5 text-sm font-medium rounded-lg ${
                      activeTab === item.id
                        ? 'bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900'
                        : 'text-slate-600 dark:text-slate-400'
                    }`}
                  >
                    {item.icon}
                    <span>{item.label}</span>
                  </button>
                ))}
              </nav>
            </div>
            <div className="pt-4 border-t border-slate-200 dark:border-slate-800 flex items-center justify-between">
              <button
                type="button"
                onClick={() => setDarkMode((d) => !d)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700"
              >
                {darkMode ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
                <span>{darkMode ? 'Light' : 'Dark'}</span>
              </button>
              <button
                type="button"
                onClick={logOut}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700"
              >
                <LogOut className="w-3.5 h-3.5" />
                <span>Sign Out</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Main Content */}
      <div className="flex-1 min-w-0 flex flex-col">
        {/* Top Workspace Bar */}
        <header className="sticky top-0 z-30 bg-white/95 dark:bg-slate-900/95 backdrop-blur border-b border-slate-200 dark:border-slate-800 px-4 sm:px-6 py-3 pt-[max(env(safe-area-inset-top),12px)] flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileNavOpen(true)}
              aria-label="Open navigation menu"
              className="lg:hidden p-2 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300"
            >
              <Menu className="w-4 h-4" />
            </button>
            <div className="text-sm font-medium text-slate-700 dark:text-slate-300 truncate">
              {tabHeadingMap[activeTab]}
            </div>
          </div>

          <div className="flex items-center gap-2.5 shrink-0">
            {monitors.length > 0 && (
              <button
                type="button"
                onClick={handleCheckAllNow}
                disabled={pingingAll}
                aria-label="Check all monitors now"
                className="inline-flex items-center gap-1.5 h-9 px-3 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-60 transition-colors whitespace-nowrap shrink-0"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${pingingAll ? 'animate-spin' : ''}`} />
                <span className="hidden sm:inline">Check all</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                setEditingMonitor(null);
                setModalOpen(true);
              }}
              aria-label="Add monitor"
              className="inline-flex items-center gap-1.5 h-9 px-3 sm:px-4 text-xs font-medium rounded-lg bg-slate-900 text-white hover:bg-slate-800 dark:bg-slate-100 dark:text-slate-900 dark:hover:bg-slate-200 transition-colors whitespace-nowrap shrink-0"
            >
              <Plus className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Add monitor</span>
            </button>
          </div>
        </header>

        <main className="flex-1 p-4 sm:p-6 pb-28 lg:pb-6 max-w-6xl w-full mx-auto space-y-4 sm:space-y-6">
          {bannerError && (
            <div className="rounded-lg border border-red-200 dark:border-red-900 bg-red-50 dark:bg-red-950/40 px-4 py-3 text-xs text-red-700 dark:text-red-300 flex items-center justify-between gap-4">
              <span>{bannerError}</span>
              <button
                type="button"
                onClick={() => setBannerError(null)}
                className="font-semibold underline"
              >
                Dismiss
              </button>
            </div>
          )}

          {activeTab === 'overview' && (
            <>
              {activeMaintenanceWindows.length > 0 && (
                <div className="rounded-xl border border-amber-200 dark:border-amber-900/70 bg-amber-50/80 dark:bg-amber-950/30 px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-xs">
                  <div className="flex items-center gap-2 text-amber-900 dark:text-amber-300">
                    <Wrench className="w-4 h-4 shrink-0" aria-hidden="true" />
                    <span>
                      <strong>Maintenance Active:</strong> {activeMaintenanceWindows[0].title}
                      {activeMaintenanceWindows[0].suppressAlerts
                        ? ' · Monitoring alerts paused'
                        : ''}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setActiveTab('maintenance')}
                    className="font-semibold text-amber-900 dark:text-amber-300 underline whitespace-nowrap"
                  >
                    Manage Windows
                  </button>
                </div>
              )}

              <SystemHealthStrip
                status={systemStatus}
                error={systemError}
                serverSchedulerEnabled={SERVER_SCHEDULER_ENABLED}
                browserFallback={browserRunsChecks}
                nowMs={nowTickMs}
              />

              {!loadingData && (
                <QuickAddMonitor
                  onQuickAdd={handleQuickAdd}
                  onOpenAdvanced={() => {
                    setEditingMonitor(null);
                    setModalOpen(true);
                  }}
                  existingUrls={monitors.map((m) => m.url)}
                />
              )}

              {/* KPI Summary Row */}
              <section className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
                <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4">
                  <div className="text-xs text-slate-500 dark:text-slate-400">
                    Monitored Endpoints
                  </div>
                  <div className="text-2xl font-bold font-mono tabular-nums text-slate-900 dark:text-slate-100 mt-1">
                    {monitors.filter((m) => m.status === 'up').length}/{monitors.length}
                  </div>
                  <div className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                    {downMonitors.length > 0
                      ? `${downMonitors.length} in 30s recovery loop`
                      : 'All active endpoints healthy'}
                  </div>
                </div>

                <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4">
                  <div className="text-xs text-slate-500 dark:text-slate-400">
                    30-Day Uptime SLA
                  </div>
                  <div className="text-2xl font-bold font-mono tabular-nums text-slate-900 dark:text-slate-100 mt-1">
                    {globalUptime}%
                  </div>
                  <div className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                    Across {monitors.length} configured site{monitors.length === 1 ? '' : 's'}
                  </div>
                </div>

                <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4">
                  <div className="text-xs text-slate-500 dark:text-slate-400">
                    Avg Response Latency
                  </div>
                  <div className="text-2xl font-bold font-mono tabular-nums text-slate-900 dark:text-slate-100 mt-1">
                    {avgLatency} ms
                  </div>
                  <div className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                    Latest server-side HTTP probes
                  </div>
                </div>

                <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4">
                  <div className="text-xs text-slate-500 dark:text-slate-400">
                    Logged Incidents
                  </div>
                  <div className="text-2xl font-bold font-mono tabular-nums text-slate-900 dark:text-slate-100 mt-1">
                    {incidents.length}
                  </div>
                  <div className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                    {activeIncidents.length} active · {integrations.filter((i) => i.enabled).length} alert routes
                  </div>
                </div>
              </section>

              {loadingData ? (
                <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-3">
                  {[1, 2, 3].map((row) => (
                    <div
                      key={row}
                      className="h-12 rounded-lg bg-slate-100 dark:bg-slate-800 animate-pulse"
                    />
                  ))}
                </div>
              ) : monitors.length === 0 ? (
                <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-10 text-center space-y-4">
                  <div className="space-y-1.5 max-w-md mx-auto">
                    <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                      Add your first website to begin monitoring
                    </h2>
                    <p className="text-sm text-slate-600 dark:text-slate-400">
                      Track live HTTP uptime, trigger instant SMS/Slack/PagerDuty alerts on outages,
                      automatically ping every 30 seconds until recovery, and export incident CSV
                      reports.
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center justify-center gap-3">
                    <button
                      type="button"
                      onClick={() => {
                        setEditingMonitor(null);
                        setModalOpen(true);
                      }}
                      className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium rounded-lg bg-slate-900 text-white hover:bg-slate-800 dark:bg-slate-100 dark:text-slate-900 dark:hover:bg-slate-200 transition-colors"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>Add Website Monitor</span>
                    </button>
                    <button
                      type="button"
                      onClick={handleSeedSample}
                      disabled={seeding}
                      className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50 transition-colors"
                    >
                      <span>{seeding ? 'Loading Sample...' : 'Load Sample Monitors & History'}</span>
                    </button>
                  </div>
                </section>
              ) : (
                <>
                  <MonitorList
                    monitors={monitors}
                    selectedId={selectedMonitor?.id ?? null}
                    onSelect={(id) => {
                      setSelectedMonitorId(id);
                      if (window.matchMedia('(max-width: 767px)').matches) {
                        requestAnimationFrame(() =>
                          document.getElementById('monitor-details')?.scrollIntoView({ behavior: 'smooth', block: 'start' })
                        );
                      }
                    }}
                    checkingIds={checkingIds}
                    nowMs={nowTickMs}
                    getRemainingSec={getRemainingSec}
                    isInMaintenance={(m) => Boolean(getActiveMaintenanceForMonitor(m.id, activeMaintenanceWindows, nowTickMs))}
                    handlers={monitorHandlers}
                  />

                  {/* Selected Monitor Multi-Region & SSL Certificate Telemetry */}
                  {selectedMonitor && (
                    <h2 id="monitor-details" className="scroll-mt-20 text-sm font-semibold text-slate-700 dark:text-slate-300 pt-2">
                      {selectedMonitor.name} · details
                    </h2>
                  )}
                  {selectedMonitor && (
                    <section className="grid grid-cols-1 lg:grid-cols-2 gap-4 sm:gap-6">
                      {/* Multi-Region Probe Status */}
                      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-4">
                        <div className="flex items-center justify-between gap-3">
                          <div className="flex items-center gap-2">
                            <Server className="w-4 h-4 text-slate-700 dark:text-slate-300" aria-hidden="true" />
                            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                              Global Probe Locations
                            </h3>
                          </div>
                          <button
                            type="button"
                            onClick={() => executeCheck(selectedMonitor, selectedMonitor.status === 'down')}
                            disabled={Boolean(checkingIds[selectedMonitor.id])}
                            className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium rounded-md border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50"
                          >
                            <RefreshCw className="w-3 h-3" />
                            <span>Check Regions</span>
                          </button>
                        </div>

                        <div className="divide-y divide-slate-100 dark:divide-slate-800 border border-slate-200 dark:border-slate-800 rounded-lg">
                          {selectedMonitor.regions.map((regionCode: RegionCode) => {
                            const segment = selectedMonitor.regionSummary
                              .split('·')
                              .map((s) => s.trim())
                              .find((s) => s.startsWith(`${regionCode}:`));
                            const isRegDown = segment?.includes('DOWN');
                            const isRegNa = segment?.includes('N/A');

                            return (
                              <div
                                key={regionCode}
                                className="px-3.5 py-2.5 flex items-center justify-between gap-3 text-xs"
                              >
                                <span className="font-medium text-slate-900 dark:text-slate-100">
                                  {REGION_LABEL_MAP[regionCode] || regionCode}
                                </span>
                                <span
                                  className={`font-mono tabular-nums ${
                                    isRegDown
                                      ? 'text-red-700 dark:text-red-400 font-semibold'
                                      : isRegNa
                                        ? 'text-amber-700 dark:text-amber-400'
                                        : 'text-slate-600 dark:text-slate-400'
                                  }`}
                                >
                                  {segment
                                    ? segment.replace(`${regionCode}:`, '').trim()
                                    : selectedMonitor.status === 'down'
                                      ? 'DOWN'
                                      : 'Pending check'}
                                </span>
                              </div>
                            );
                          })}
                        </div>

                        <div className="pt-2 border-t border-slate-100 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2 text-xs">
                          <div className="text-slate-600 dark:text-slate-300">
                            <span className="font-medium text-slate-900 dark:text-slate-100">
                              Body Validation:{' '}
                            </span>
                            {selectedMonitor.keywordMode === 'none' || !selectedMonitor.keywordRule ? (
                              <span className="text-slate-500 dark:text-slate-400">
                                HTTP 2xx–3xx only
                              </span>
                            ) : (
                              <span className="font-mono text-slate-800 dark:text-slate-200">
                                {selectedMonitor.keywordMode === 'json_key'
                                  ? `JSON key "${selectedMonitor.keywordRule}"`
                                  : `Substring "${selectedMonitor.keywordRule}"`}
                              </span>
                            )}
                          </div>
                          <button
                            type="button"
                            onClick={() => {
                              setEditingMonitor(selectedMonitor);
                              setModalOpen(true);
                            }}
                            className="text-[11px] font-medium text-slate-700 dark:text-slate-300 hover:underline"
                          >
                            Configure Rule
                          </button>
                        </div>

                        <div className="text-[11px] text-slate-500 dark:text-slate-400">
                          {selectedMonitor.status === 'degraded' && selectedMonitor.lastError.startsWith('Unconfirmed')
                            ? selectedMonitor.lastError
                            : `Downtime is confirmed only when ${MIN_CONFIRM_REGIONS} of these ${selectedMonitor.regions.length} regions fail in the same round.`}
                          {selectedMonitor.regionSummary.includes('[local]') && (
                            <span className="block mt-1.5 text-amber-700 dark:text-amber-400">
                              Regions marked [local] are probed from this app&apos;s own server because no probe agent is deployed there yet,
                              so they are not independent locations. Deploy the probe agents (see README) for true multi-region confirmation.
                            </span>
                          )}
                        </div>
                      </div>

                      {/* SSL Certificate Health */}
                      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-4">
                        <div className="flex flex-wrap items-center justify-between gap-3">
                          <div className="flex items-center gap-2">
                            <Lock className="w-4 h-4 text-slate-700 dark:text-slate-300" aria-hidden="true" />
                            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                              SSL Certificate Monitor
                            </h3>
                          </div>
                          <div className="flex items-center gap-2.5">
                            <SslStatusBadge
                              sslStatus={selectedMonitor.sslStatus}
                              daysRemaining={selectedMonitor.sslDaysRemaining}
                            />
                            <button
                              type="button"
                              onClick={() =>
                                executeCheck(selectedMonitor, selectedMonitor.status === 'down', true)
                              }
                              disabled={Boolean(checkingIds[selectedMonitor.id])}
                              className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium rounded-md border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50"
                            >
                              <RefreshCw className="w-3 h-3" />
                              <span>Check SSL Now</span>
                            </button>
                          </div>
                        </div>

                        <div className="grid grid-cols-2 gap-3 text-xs">
                          <div className="p-3 rounded-lg bg-slate-50 dark:bg-slate-950/60 border border-slate-200 dark:border-slate-800">
                            <div className="text-[11px] text-slate-500 dark:text-slate-400">
                              Certificate Subject
                            </div>
                            <div className="font-mono text-slate-900 dark:text-slate-100 mt-0.5 truncate">
                              {selectedMonitor.sslSubject || '—'}
                            </div>
                          </div>

                          <div className="p-3 rounded-lg bg-slate-50 dark:bg-slate-950/60 border border-slate-200 dark:border-slate-800">
                            <div className="text-[11px] text-slate-500 dark:text-slate-400">
                              Issuing Authority
                            </div>
                            <div className="text-slate-900 dark:text-slate-100 mt-0.5 truncate">
                              {selectedMonitor.sslIssuer || '—'}
                            </div>
                          </div>

                          <div className="p-3 rounded-lg bg-slate-50 dark:bg-slate-950/60 border border-slate-200 dark:border-slate-800">
                            <div className="text-[11px] text-slate-500 dark:text-slate-400">
                              Expiration Date (UTC)
                            </div>
                            <div className="font-mono tabular-nums text-slate-900 dark:text-slate-100 mt-0.5">
                              {selectedMonitor.sslExpiresAtMs > 0
                                ? new Date(selectedMonitor.sslExpiresAtMs).toISOString().slice(0, 10)
                                : '—'}
                            </div>
                          </div>

                          <div className="p-3 rounded-lg bg-slate-50 dark:bg-slate-950/60 border border-slate-200 dark:border-slate-800">
                            <div className="text-[11px] text-slate-500 dark:text-slate-400">
                              Daily Check &amp; SMS/Slack Alerts
                            </div>
                            <div className="font-mono tabular-nums text-slate-900 dark:text-slate-100 mt-0.5">
                              30d · 15d · 7d before expiry
                            </div>
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500 dark:text-slate-400 font-mono tabular-nums">
                          <span>
                            {selectedMonitor.sslLastCheckedAtMs > 0
                              ? `Last SSL scan: ${new Date(selectedMonitor.sslLastCheckedAtMs).toLocaleString()}`
                              : 'Daily SSL scan queued'}
                          </span>
                          <span>
                            {selectedMonitor.sslLastAlertMilestone > 0
                              ? `${selectedMonitor.sslLastAlertMilestone}d alert sent`
                              : selectedMonitor.sslLastAlertMilestone === -1
                                ? 'Expired/invalid alert sent'
                                : 'Milestones armed (30d/15d/7d)'}
                          </span>
                        </div>

                        {selectedMonitor.sslError && (
                          <div className="text-xs text-amber-800 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900/60 rounded-lg px-3 py-2">
                            {selectedMonitor.sslError}
                          </div>
                        )}
                      </div>
                    </section>
                  )}

                  {/* Historical Uptime & Latency Charts */}
                  <UptimeCharts
                    monitor={selectedMonitor}
                    checks={selectedChecks}
                    incidents={incidents}
                    loading={loadingChecks}
                    nowMs={nowTickMs}
                  />

                  {/* Hourly Response Time Bottleneck Heatmap */}
                  <HourlyLatencyHeatmap
                    monitor={selectedMonitor}
                    checks={selectedChecks}
                    loading={loadingChecks}
                    nowMs={nowTickMs}
                  />
                </>
              )}
            </>
          )}

          {activeTab === 'incidents' && (
            <HistoryPanel incidents={incidents} alertLogs={alertLogs} monitors={monitors} nowMs={nowTickMs} />
          )}

          {activeTab === 'maintenance' && uid && (
            <MaintenancePanel
              ownerId={uid}
              monitors={monitors}
              windows={maintenanceWindows}
              nowMs={nowTickMs}
            />
          )}

          {activeTab === 'integrations' && uid && (
            <IntegrationsPanel
              ownerId={uid}
              integrations={integrations}
              alertLogs={alertLogs}
              monitors={monitors}
              apiTokens={apiTokens}
            />
          )}

          {activeTab === 'network' && NETWORK_UI_ENABLED && user && <NetworkPanel user={user} nowMs={nowTickMs} />}

          {activeTab === 'status' && uid && (
            <StatusPageView ownerId={uid} isOwnerEditing />
          )}
        </main>
      </div>

      {/* Bottom tab bar (phones / tablets) */}
      <nav
        aria-label="Primary"
        className="lg:hidden fixed bottom-0 inset-x-0 z-30 bg-white/95 dark:bg-slate-900/95 backdrop-blur border-t border-slate-200 dark:border-slate-800 pb-[env(safe-area-inset-bottom)]"
      >
        <div className="grid" style={{ gridTemplateColumns: `repeat(${navItems.length}, minmax(0, 1fr))` }}>
          {navItems.map((item) => {
            const active = activeTab === item.id;
            const badge =
              item.id === 'incidents' && activeIncidents.length > 0
                ? activeIncidents.length
                : item.id === 'maintenance' && activeMaintenanceWindows.length > 0
                  ? activeMaintenanceWindows.length
                  : 0;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  setActiveTab(item.id);
                  window.scrollTo({ top: 0 });
                }}
                aria-current={active ? 'page' : undefined}
                className={`relative flex flex-col items-center justify-center gap-1 py-2.5 min-h-[56px] text-[11px] font-medium ${
                  active ? 'text-slate-900 dark:text-white' : 'text-slate-500 dark:text-slate-400'
                }`}
              >
                {item.icon}
                <span className="truncate max-w-full px-1">{item.label}</span>
                {badge > 0 && (
                  <span className="absolute top-1.5 left-1/2 ml-2 min-w-4 h-4 px-1 rounded-full bg-red-600 text-white text-[10px] leading-4 font-semibold">
                    {badge}
                  </span>
                )}
                {active && <span className="absolute top-0 inset-x-6 h-0.5 rounded-full bg-slate-900 dark:bg-white" />}
              </button>
            );
          })}
        </div>
      </nav>

      {modalOpen && (
        <MonitorModal
          key={editingMonitor?.id ?? 'new'}
          initialMonitor={editingMonitor}
          onClose={() => setModalOpen(false)}
          onSave={async (data) => {
            if (!uid) return;
            if (editingMonitor) {
              await updateMonitorSettings(editingMonitor, data);
            } else {
              const created = await createMonitor({ ownerId: uid, ...data });
              setSelectedMonitorId(created.id);
              await executeCheck(created, false);
            }
          }}
        />
      )}
    </div>
  );
}
