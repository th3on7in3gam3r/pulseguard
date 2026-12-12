'use client';

import React, { useMemo, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import type { Incident, Monitor, MonitorCheck } from '@/lib/types';

type TimeRange = '1H' | '24H' | '7D' | '30D';

const RANGE_MS_MAP: Record<TimeRange, number> = {
  '1H': 60 * 60 * 1000,
  '24H': 24 * 60 * 60 * 1000,
  '7D': 7 * 24 * 60 * 60 * 1000,
  '30D': 30 * 24 * 60 * 60 * 1000,
};

interface UptimeChartsProps {
  monitor: Monitor | null;
  checks: MonitorCheck[];
  incidents: Incident[];
  loading: boolean;
  nowMs: number;
}

export function UptimeCharts({ monitor, checks, incidents, loading, nowMs }: UptimeChartsProps) {
  const [range, setRange] = useState<TimeRange>('24H');
  const [hoveredBarIdx, setHoveredBarIdx] = useState<number | null>(null);
  const [hoveredPointIdx, setHoveredPointIdx] = useState<number | null>(null);

  // Build 30-day daily uptime buckets from real checks and incidents
  const dailyBuckets = useMemo(() => {
    const today = new Date(nowMs);
    today.setHours(0, 0, 0, 0);
    const dayMs = 24 * 60 * 60 * 1000;
    const monitorIncidents = monitor
      ? incidents.filter((i) => i.monitorId === monitor.id)
      : incidents;

    return Array.from({ length: 30 }, (_, idx) => {
      const dayStart = today.getTime() - (29 - idx) * dayMs;
      const dayEnd = dayStart + dayMs;

      const dayChecks = checks.filter(
        (c) => c.checkedAtMs >= dayStart && c.checkedAtMs < dayEnd
      );
      const dayIncidents = monitorIncidents.filter(
        (inc) =>
          inc.startedAtMs < dayEnd &&
          (inc.resolvedAtMs === 0 || inc.resolvedAtMs >= dayStart)
      );

      let status: 'up' | 'degraded' | 'down' | 'nodata' = 'nodata';
      let uptimePct = 100;
      let avgLatency = 0;

      if (dayChecks.length > 0) {
        const downCount = dayChecks.filter((c) => c.status === 'down').length;
        const degCount = dayChecks.filter((c) => c.status === 'degraded').length;
        uptimePct = Number((((dayChecks.length - downCount) / dayChecks.length) * 100).toFixed(2));
        const validLat = dayChecks.filter((c) => c.latencyMs > 0);
        avgLatency = validLat.length
          ? Math.round(validLat.reduce((acc, c) => acc + c.latencyMs, 0) / validLat.length)
          : 0;
        if (downCount > 0 || dayIncidents.length > 0) {
          status = uptimePct < 95 ? 'down' : 'degraded';
        } else if (degCount > 0) {
          status = 'degraded';
        } else {
          status = 'up';
        }
      } else if (dayIncidents.length > 0) {
        const totalDownSec = dayIncidents.reduce(
          (acc, inc) => acc + (inc.durationSec > 0 ? inc.durationSec : 60),
          0
        );
        uptimePct = Number(Math.max(0, 100 - (totalDownSec / 86400) * 100).toFixed(2));
        status = totalDownSec > 600 ? 'down' : 'degraded';
      } else if (monitor && idx === 29) {
        // Current day reflects live monitor status even before check samples accumulate
        status = monitor.status === 'paused' ? 'nodata' : monitor.status;
        uptimePct = monitor.uptime24h;
        avgLatency = monitor.lastLatencyMs;
      }

      return {
        dateLabel: new Date(dayStart).toLocaleDateString('en-US', {
          month: 'short',
          day: 'numeric',
        }),
        status,
        uptimePct,
        avgLatency,
        incidentCount: dayIncidents.length,
        checkCount: dayChecks.length,
      };
    });
  }, [checks, incidents, monitor, nowMs]);

  const filteredChecks = useMemo(() => {
    const cutoff = nowMs - RANGE_MS_MAP[range];
    const ordered = [...checks]
      .filter((c) => c.checkedAtMs >= cutoff)
      .sort((a, b) => a.checkedAtMs - b.checkedAtMs);
    if (ordered.length > 0) return ordered;
    return [...checks].sort((a, b) => a.checkedAtMs - b.checkedAtMs).slice(-24);
  }, [checks, range, nowMs]);

  const latencyStats = useMemo(() => {
    const vals = filteredChecks.map((c) => c.latencyMs).filter((v) => v > 0);
    if (vals.length === 0) return { avg: 0, min: 0, max: 0, p95: 0 };
    const sorted = [...vals].sort((a, b) => a - b);
    const avg = Math.round(vals.reduce((a, b) => a + b, 0) / vals.length);
    const p95 = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))];
    return {
      avg,
      min: sorted[0],
      max: sorted[sorted.length - 1],
      p95,
    };
  }, [filteredChecks]);

  // SVG chart coordinates
  const svgW = 680;
  const svgH = 190;
  const padL = 44;
  const padR = 16;
  const padT = 16;
  const padB = 26;
  const plotW = svgW - padL - padR;
  const plotH = svgH - padT - padB;

  const chartPoints = useMemo(() => {
    if (filteredChecks.length === 0) return [];
    const maxLat = Math.max(250, ...filteredChecks.map((c) => c.latencyMs));
    return filteredChecks.map((c, idx) => {
      const x =
        filteredChecks.length === 1
          ? padL + plotW / 2
          : padL + (idx / (filteredChecks.length - 1)) * plotW;
      const y = padT + plotH - (Math.min(c.latencyMs, maxLat) / maxLat) * plotH;
      return { x, y, check: c, maxLat };
    });
  }, [filteredChecks, plotW, plotH]);

  const linePath = useMemo(() => {
    if (chartPoints.length === 0) return '';
    return chartPoints
      .map((p, idx) => `${idx === 0 ? 'M' : 'L'} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`)
      .join(' ');
  }, [chartPoints]);

  const areaPath = useMemo(() => {
    if (chartPoints.length === 0) return '';
    const first = chartPoints[0];
    const last = chartPoints[chartPoints.length - 1];
    return `${linePath} L ${last.x.toFixed(1)} ${(padT + plotH).toFixed(1)} L ${first.x.toFixed(1)} ${(padT + plotH).toFixed(1)} Z`;
  }, [chartPoints, linePath, plotH]);

  const yTicks = useMemo(() => {
    const maxLat = chartPoints[0]?.maxLat ?? 400;
    return [0, Math.round(maxLat / 2), maxLat];
  }, [chartPoints]);

  const hoveredBucket = hoveredBarIdx !== null ? dailyBuckets[hoveredBarIdx] : null;
  const tooltipStyle =
    hoveredBarIdx === null
      ? undefined
      : hoveredBarIdx <= 4
        ? { left: '0%' }
        : hoveredBarIdx >= 25
          ? { right: '0%' }
          : { left: `${((hoveredBarIdx + 0.5) / 30) * 100}%`, transform: 'translateX(-50%)' };

  return (
    <div className="space-y-6">
      {/* 30-Day Historical Uptime Timeline */}
      <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5">
        <div className="flex flex-wrap items-center justify-between gap-4 mb-4">
          <div>
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              30-Day Historical Uptime
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              {monitor ? `${monitor.name} · ${monitor.url}` : 'All monitored endpoints'}
            </p>
          </div>
          <div className="flex items-center gap-3 text-xs text-slate-600 dark:text-slate-400">
            <span className="font-mono tabular-nums font-semibold text-slate-900 dark:text-slate-100">
              {monitor ? `${monitor.uptime30d.toFixed(2)}%` : '100.00%'} SLA
            </span>
            <span aria-hidden="true">·</span>
            <span>Hover or focus any day for details</span>
          </div>
        </div>

        <div className="relative pt-1">
          <AnimatePresence>
            {hoveredBucket && hoveredBarIdx !== null && (
              <motion.div
                key={`day-tooltip-${hoveredBarIdx}`}
                initial={{ opacity: 0, y: 6, scale: 0.96 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, y: 4, scale: 0.96 }}
                transition={{ duration: 0.14, ease: 'easeOut' }}
                style={tooltipStyle}
                role="status"
                className="pointer-events-none absolute -top-20 z-20 min-w-[205px] rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-950 text-slate-50 px-3 py-2 shadow-lg"
              >
                <div className="flex items-center justify-between gap-3 text-[11px]">
                  <span className="font-semibold text-white font-mono tabular-nums">
                    {hoveredBucket.dateLabel}
                  </span>
                  <span className="inline-flex items-center gap-1.5 font-medium">
                    <span
                      className={`h-1.5 w-1.5 rounded-full ${
                        hoveredBucket.status === 'up'
                          ? 'bg-emerald-400'
                          : hoveredBucket.status === 'degraded'
                            ? 'bg-amber-400'
                            : hoveredBucket.status === 'down'
                              ? 'bg-red-400'
                              : 'bg-slate-400'
                      }`}
                    />
                    {hoveredBucket.status === 'up'
                      ? 'Operational'
                      : hoveredBucket.status === 'degraded'
                        ? 'Degraded'
                        : hoveredBucket.status === 'down'
                          ? 'Outage'
                          : 'No data'}
                  </span>
                </div>
                <div className="mt-1 flex items-center justify-between gap-3 text-[11px] text-slate-300 font-mono tabular-nums">
                  <span>{hoveredBucket.uptimePct.toFixed(2)}% uptime</span>
                  <span>
                    {hoveredBucket.avgLatency > 0 ? `${hoveredBucket.avgLatency} ms avg` : '—'}
                  </span>
                </div>
                <div className="mt-0.5 text-[10px] text-slate-400 font-mono tabular-nums">
                  {hoveredBucket.incidentCount} incident{hoveredBucket.incidentCount === 1 ? '' : 's'} ·{' '}
                  {hoveredBucket.checkCount} check{hoveredBucket.checkCount === 1 ? '' : 's'}
                </div>
              </motion.div>
            )}
          </AnimatePresence>

          <div
            className="grid grid-cols-30 gap-1 h-11 items-stretch py-0.5"
            role="list"
            aria-label="30-day uptime bars"
          >
            {dailyBuckets.map((bucket, idx) => {
              const barColor =
                bucket.status === 'up'
                  ? 'bg-emerald-500 hover:bg-emerald-400'
                  : bucket.status === 'degraded'
                    ? 'bg-amber-500 hover:bg-amber-400'
                    : bucket.status === 'down'
                      ? 'bg-red-600 hover:bg-red-500'
                      : 'bg-slate-200 dark:bg-slate-800 hover:bg-slate-300 dark:hover:bg-slate-700';
              const isActive = hoveredBarIdx === idx;

              return (
                <motion.button
                  key={`${monitor?.id ?? 'all'}-${bucket.dateLabel}`}
                  type="button"
                  initial={{ opacity: 0, scaleY: 0.45 }}
                  animate={{ opacity: 1, scaleY: 1 }}
                  transition={{ duration: 0.2, delay: idx * 0.008, ease: 'easeOut' }}
                  onMouseEnter={() => setHoveredBarIdx(idx)}
                  onMouseLeave={() => setHoveredBarIdx(null)}
                  onFocus={() => setHoveredBarIdx(idx)}
                  onBlur={() => setHoveredBarIdx(null)}
                  aria-label={`${bucket.dateLabel}: ${bucket.uptimePct}% uptime, ${bucket.incidentCount} incidents`}
                  className={`origin-bottom rounded-sm transition-all duration-200 ease-out motion-reduce:transition-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 dark:focus-visible:ring-slate-100 ${barColor} ${
                    isActive
                      ? 'scale-y-115 -translate-y-0.5 ring-2 ring-slate-900/20 dark:ring-white/25 brightness-110'
                      : 'opacity-95 hover:opacity-100'
                  }`}
                />
              );
            })}
          </div>

          <div className="flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400 mt-2 font-mono tabular-nums">
            <span>30 days ago</span>
            <span>
              {hoveredBucket
                ? `${hoveredBucket.dateLabel} · ${hoveredBucket.uptimePct}% uptime · ${
                    hoveredBucket.incidentCount
                  } incident${hoveredBucket.incidentCount === 1 ? '' : 's'}${
                    hoveredBucket.avgLatency > 0 ? ` · ${hoveredBucket.avgLatency} ms avg` : ''
                  }`
                : 'Today'}
            </span>
          </div>
        </div>
      </section>

      {/* Response Latency History Chart */}
      <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5">
        <div className="flex flex-wrap items-center justify-between gap-4 mb-4">
          <div>
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Response Latency History
            </h3>
            <div className="flex flex-wrap items-center gap-3 text-xs text-slate-500 dark:text-slate-400 mt-0.5 font-mono tabular-nums">
              <span>Avg {latencyStats.avg} ms</span>
              <span aria-hidden="true">·</span>
              <span>P95 {latencyStats.p95} ms</span>
              <span aria-hidden="true">·</span>
              <span>Min {latencyStats.min} ms</span>
              <span aria-hidden="true">·</span>
              <span>Max {latencyStats.max} ms</span>
            </div>
          </div>

          <div className="flex items-center gap-1 p-1 bg-slate-100 dark:bg-slate-800 rounded-lg">
            {(['1H', '24H', '7D', '30D'] as TimeRange[]).map((t) => (
              <button
                key={t}
                type="button"
                onClick={() => setRange(t)}
                className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                  range === t
                    ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-sm'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                }`}
              >
                {t}
              </button>
            ))}
          </div>
        </div>

        {loading ? (
          <div className="h-[190px] w-full rounded-lg bg-slate-100 dark:bg-slate-800/60 animate-pulse" />
        ) : chartPoints.length === 0 ? (
          <div className="h-[190px] flex flex-col items-center justify-center text-center border border-dashed border-slate-200 dark:border-slate-800 rounded-lg p-6">
            <p className="text-sm font-medium text-slate-700 dark:text-slate-300">
              No check samples recorded in this window yet
            </p>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
              Trigger a check or wait for the automatic monitor cadence to collect response latency samples.
            </p>
          </div>
        ) : (
          <div className="relative">
            <svg
              viewBox={`0 0 ${svgW} ${svgH}`}
              className="w-full h-[190px] overflow-visible"
              role="img"
              aria-label="Response latency line chart"
            >
              <defs>
                <linearGradient id="latencyAreaGrad" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="#2563EB" stopOpacity="0.22" />
                  <stop offset="100%" stopColor="#2563EB" stopOpacity="0.01" />
                </linearGradient>
              </defs>

              {yTicks.map((tickVal, idx) => {
                const maxLat = yTicks[yTicks.length - 1] || 400;
                const y = padT + plotH - (tickVal / maxLat) * plotH;
                return (
                  <g key={idx}>
                    <line
                      x1={padL}
                      x2={svgW - padR}
                      y1={y}
                      y2={y}
                      stroke="currentColor"
                      className="text-slate-200 dark:text-slate-800"
                      strokeDasharray="3 3"
                    />
                    <text
                      x={padL - 8}
                      y={y + 3}
                      textAnchor="end"
                      className="fill-slate-400 text-[10px] font-mono tabular-nums"
                    >
                      {tickVal}ms
                    </text>
                  </g>
                );
              })}

              {chartPoints.length > 1 && <path d={areaPath} fill="url(#latencyAreaGrad)" />}
              {chartPoints.length > 1 && (
                <path
                  d={linePath}
                  fill="none"
                  stroke="#2563EB"
                  strokeWidth="2"
                  strokeLinejoin="round"
                  strokeLinecap="round"
                />
              )}

              {chartPoints.map((pt, idx) => {
                const isDown = pt.check.status === 'down';
                const isDeg = pt.check.status === 'degraded';
                const fill = isDown ? '#DC2626' : isDeg ? '#D97706' : '#2563EB';
                const active = hoveredPointIdx === idx;
                return (
                  <g key={pt.check.id}>
                    <circle
                      cx={pt.x}
                      cy={pt.y}
                      r={active ? 5.5 : 3.2}
                      fill={fill}
                      stroke="#FFFFFF"
                      strokeWidth="1.5"
                      className="cursor-pointer transition-all duration-150"
                      onMouseEnter={() => setHoveredPointIdx(idx)}
                      onMouseLeave={() => setHoveredPointIdx(null)}
                    />
                  </g>
                );
              })}
            </svg>

            {hoveredPointIdx !== null && chartPoints[hoveredPointIdx] && (
              <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600 dark:text-slate-300 border-t border-slate-100 dark:border-slate-800 pt-2 font-mono tabular-nums">
                <span>
                  {new Date(chartPoints[hoveredPointIdx].check.checkedAtMs).toLocaleString()}
                </span>
                <span>
                  Status: {chartPoints[hoveredPointIdx].check.status.toUpperCase()} · HTTP{' '}
                  {chartPoints[hoveredPointIdx].check.httpCode || 'ERR'} ·{' '}
                  {chartPoints[hoveredPointIdx].check.latencyMs} ms
                  {chartPoints[hoveredPointIdx].check.isRecoveryProbe ? ' · 30s Recovery Probe' : ''}
                </span>
              </div>
            )}
          </div>
        )}
      </section>
    </div>
  );
}
