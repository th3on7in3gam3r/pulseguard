'use client';

import React, { useMemo, useState } from 'react';
import { Clock } from 'lucide-react';
import type { Monitor, MonitorCheck } from '@/lib/types';

interface HourlyLatencyHeatmapProps {
  monitor: Monitor | null;
  checks: MonitorCheck[];
  loading: boolean;
  nowMs: number;
}

interface HourBucket {
  key: string;
  dayLabel: string;
  hour: number;
  count: number;
  avgLatencyMs: number;
  maxLatencyMs: number;
  downCount: number;
  tier: 'empty' | 'fast' | 'moderate' | 'elevated' | 'bottleneck';
}

function getLatencyTier(
  count: number,
  avgLatencyMs: number,
  downCount: number
): HourBucket['tier'] {
  if (count === 0) return 'empty';
  if (downCount > 0 || avgLatencyMs >= 700) return 'bottleneck';
  if (avgLatencyMs >= 350) return 'elevated';
  if (avgLatencyMs >= 150) return 'moderate';
  return 'fast';
}

function getTierClass(tier: HourBucket['tier']): string {
  switch (tier) {
    case 'fast':
      return 'bg-emerald-500/85 hover:bg-emerald-600 dark:bg-emerald-500/80 dark:hover:bg-emerald-400';
    case 'moderate':
      return 'bg-amber-300 hover:bg-amber-400 dark:bg-amber-400/80 dark:hover:bg-amber-400';
    case 'elevated':
      return 'bg-orange-500 hover:bg-orange-600 dark:bg-orange-500/85 dark:hover:bg-orange-400';
    case 'bottleneck':
      return 'bg-red-600 hover:bg-red-700 dark:bg-red-500 dark:hover:bg-red-400';
    default:
      return 'bg-slate-100 hover:bg-slate-200 dark:bg-slate-800/70 dark:hover:bg-slate-700';
  }
}

function formatHourRange(hour: number): string {
  const hh = String(hour).padStart(2, '0');
  return `${hh}:00–${hh}:59`;
}

export function HourlyLatencyHeatmap({
  monitor,
  checks,
  loading,
  nowMs,
}: HourlyLatencyHeatmapProps) {
  const [hoveredCell, setHoveredCell] = useState<HourBucket | null>(null);

  const { rows, avgRow, peakHour, fastestHour, totalSamples } = useMemo(() => {
    const todayStart = new Date(nowMs);
    todayStart.setHours(0, 0, 0, 0);
    const dayMs = 24 * 60 * 60 * 1000;
    const hourMs = 60 * 60 * 1000;

    // 7 days (6 days ago -> Today) x 24 hours
    const matrix: Array<{ dayLabel: string; isToday: boolean; cells: HourBucket[] }> = [];
    const hourTotals = Array.from({ length: 24 }, () => ({
      sumLatency: 0,
      validCount: 0,
      maxLatency: 0,
      totalChecks: 0,
      downCount: 0,
    }));

    let sampleTotal = 0;

    for (let d = 0; d < 7; d++) {
      const dayStartMs = todayStart.getTime() - (6 - d) * dayMs;
      const dayDate = new Date(dayStartMs);
      const isToday = d === 6;
      const dayLabel = isToday
        ? `${dayDate.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })} (Today)`
        : dayDate.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });

      const cells: HourBucket[] = [];
      for (let h = 0; h < 24; h++) {
        const slotStart = dayStartMs + h * hourMs;
        const slotEnd = slotStart + hourMs;
        const slotChecks = checks.filter(
          (c) => c.checkedAtMs >= slotStart && c.checkedAtMs < slotEnd
        );

        const count = slotChecks.length;
        const downCount = slotChecks.filter((c) => c.status === 'down').length;
        const validLat = slotChecks.filter((c) => c.latencyMs > 0);
        const avgLatencyMs =
          validLat.length > 0
            ? Math.round(validLat.reduce((acc, c) => acc + c.latencyMs, 0) / validLat.length)
            : 0;
        const maxLatencyMs =
          validLat.length > 0 ? Math.max(...validLat.map((c) => c.latencyMs)) : 0;

        if (count > 0) {
          sampleTotal += count;
          hourTotals[h].totalChecks += count;
          hourTotals[h].downCount += downCount;
          if (validLat.length > 0) {
            hourTotals[h].sumLatency += validLat.reduce((acc, c) => acc + c.latencyMs, 0);
            hourTotals[h].validCount += validLat.length;
            hourTotals[h].maxLatency = Math.max(hourTotals[h].maxLatency, maxLatencyMs);
          }
        }

        cells.push({
          key: `${d}-${h}`,
          dayLabel,
          hour: h,
          count,
          avgLatencyMs,
          maxLatencyMs,
          downCount,
          tier: getLatencyTier(count, avgLatencyMs, downCount),
        });
      }

      matrix.push({ dayLabel, isToday, cells });
    }

    const avgCells: HourBucket[] = hourTotals.map((ht, h) => {
      const avgLatencyMs =
        ht.validCount > 0 ? Math.round(ht.sumLatency / ht.validCount) : 0;
      return {
        key: `avg-${h}`,
        dayLabel: '7-Day Hourly Avg',
        hour: h,
        count: ht.totalChecks,
        avgLatencyMs,
        maxLatencyMs: ht.maxLatency,
        downCount: ht.downCount,
        tier: getLatencyTier(ht.totalChecks, avgLatencyMs, ht.downCount),
      };
    });

    const populatedAvg = avgCells.filter((c) => c.count > 0 && c.avgLatencyMs > 0);
    const peak =
      populatedAvg.length > 0
        ? populatedAvg.reduce((best, cur) =>
            cur.avgLatencyMs > best.avgLatencyMs ? cur : best
          )
        : null;
    const fastest =
      populatedAvg.length > 0
        ? populatedAvg.reduce((best, cur) =>
            cur.avgLatencyMs < best.avgLatencyMs ? cur : best
          )
        : null;

    return {
      rows: matrix,
      avgRow: avgCells,
      peakHour: peak,
      fastestHour: fastest,
      totalSamples: sampleTotal,
    };
  }, [checks, nowMs]);

  const hoursHeader = [0, 3, 6, 9, 12, 15, 18, 21, 23];

  return (
    <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <div className="flex items-center gap-2">
            <Clock className="w-4 h-4 text-slate-700 dark:text-slate-300" aria-hidden="true" />
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Hourly Response Time Heatmap
            </h3>
          </div>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            {monitor
              ? `7-day × 24-hour latency pattern for ${monitor.name} (local time)`
              : '7-day × 24-hour latency distribution'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-4 text-xs font-mono tabular-nums text-slate-600 dark:text-slate-400">
          {peakHour ? (
            <>
              <span>
                Peak bottleneck:{' '}
                <strong className="text-slate-900 dark:text-slate-100">
                  {formatHourRange(peakHour.hour)}
                </strong>{' '}
                ({peakHour.avgLatencyMs} ms)
              </span>
              {fastestHour && fastestHour.hour !== peakHour.hour && (
                <>
                  <span aria-hidden="true">·</span>
                  <span>
                    Fastest:{' '}
                    <strong className="text-slate-900 dark:text-slate-100">
                      {formatHourRange(fastestHour.hour)}
                    </strong>{' '}
                    ({fastestHour.avgLatencyMs} ms)
                  </span>
                </>
              )}
            </>
          ) : (
            <span>{totalSamples} hourly samples captured</span>
          )}
        </div>
      </div>

      {loading ? (
        <div className="h-[220px] w-full rounded-lg bg-slate-100 dark:bg-slate-800/60 animate-pulse" />
      ) : (
        <div className="space-y-3">
          <div className="overflow-x-auto pb-1">
            <div className="min-w-[640px] space-y-1.5">
              {/* Hour Column Labels */}
              <div className="flex items-center gap-3">
                <div className="w-36 shrink-0 text-[11px] font-medium text-slate-500 dark:text-slate-400">
                  Day / Hour
                </div>
                <div
                  className="flex-1 grid gap-1 text-[10px] font-mono tabular-nums text-slate-400 dark:text-slate-500"
                  style={{ gridTemplateColumns: 'repeat(24, minmax(0, 1fr))' }}
                >
                  {Array.from({ length: 24 }, (_, h) => (
                    <span key={h} className="text-center">
                      {hoursHeader.includes(h) ? String(h).padStart(2, '0') : ''}
                    </span>
                  ))}
                </div>
              </div>

              {/* 7 Daily Rows */}
              {rows.map((row) => (
                <div key={row.dayLabel} className="flex items-center gap-3">
                  <div
                    className={`w-36 shrink-0 text-[11px] truncate ${
                      row.isToday
                        ? 'font-semibold text-slate-900 dark:text-slate-100'
                        : 'text-slate-600 dark:text-slate-400'
                    }`}
                  >
                    {row.dayLabel}
                  </div>
                  <div
                    className="flex-1 grid gap-1"
                    style={{ gridTemplateColumns: 'repeat(24, minmax(0, 1fr))' }}
                  >
                    {row.cells.map((cell) => {
                      const active = hoveredCell?.key === cell.key;
                      return (
                        <button
                          key={cell.key}
                          type="button"
                          onMouseEnter={() => setHoveredCell(cell)}
                          onMouseLeave={() => setHoveredCell(null)}
                          onFocus={() => setHoveredCell(cell)}
                          onBlur={() => setHoveredCell(null)}
                          aria-label={`${cell.dayLabel} ${formatHourRange(cell.hour)}: ${
                            cell.count > 0
                              ? `${cell.avgLatencyMs} ms average across ${cell.count} checks`
                              : 'No samples'
                          }`}
                          className={`h-5 rounded-[3px] transition-transform duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 dark:focus-visible:ring-slate-100 ${getTierClass(
                            cell.tier
                          )} ${active ? 'scale-110 ring-1 ring-slate-900 dark:ring-slate-100' : ''}`}
                        />
                      );
                    })}
                  </div>
                </div>
              ))}

              {/* 7-Day Hourly Average Bottleneck Row */}
              <div className="pt-1.5 mt-1 border-t border-slate-200 dark:border-slate-800 flex items-center gap-3">
                <div className="w-36 shrink-0 text-[11px] font-semibold text-slate-700 dark:text-slate-300">
                  7-Day Hourly Avg
                </div>
                <div
                  className="flex-1 grid gap-1"
                  style={{ gridTemplateColumns: 'repeat(24, minmax(0, 1fr))' }}
                >
                  {avgRow.map((cell) => {
                    const active = hoveredCell?.key === cell.key;
                    return (
                      <button
                        key={cell.key}
                        type="button"
                        onMouseEnter={() => setHoveredCell(cell)}
                        onMouseLeave={() => setHoveredCell(null)}
                        onFocus={() => setHoveredCell(cell)}
                        onBlur={() => setHoveredCell(null)}
                        aria-label={`7-Day average for ${formatHourRange(cell.hour)}: ${
                          cell.count > 0 ? `${cell.avgLatencyMs} ms` : 'No samples'
                        }`}
                        className={`h-5 rounded-[3px] transition-transform duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 dark:focus-visible:ring-slate-100 ${getTierClass(
                          cell.tier
                        )} ${active ? 'scale-110 ring-1 ring-slate-900 dark:ring-slate-100' : ''}`}
                      />
                    );
                  })}
                </div>
              </div>
            </div>
          </div>

          {/* Readout + Latency Tier Legend */}
          <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-100 dark:border-slate-800 text-[11px]">
            <div className="font-mono tabular-nums text-slate-600 dark:text-slate-300 min-h-[16px]">
              {hoveredCell ? (
                hoveredCell.count > 0 ? (
                  <span>
                    {hoveredCell.dayLabel} · {formatHourRange(hoveredCell.hour)} · Avg{' '}
                    <strong>{hoveredCell.avgLatencyMs} ms</strong> · Max{' '}
                    {hoveredCell.maxLatencyMs} ms · {hoveredCell.count} check
                    {hoveredCell.count === 1 ? '' : 's'}
                    {hoveredCell.downCount > 0 ? ` · ${hoveredCell.downCount} down` : ''}
                  </span>
                ) : (
                  <span>
                    {hoveredCell.dayLabel} · {formatHourRange(hoveredCell.hour)} · No samples recorded
                  </span>
                )
              ) : (
                <span className="text-slate-500 dark:text-slate-400">
                  Hover or focus any hour block to inspect average and peak latency.
                </span>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-3 text-slate-500 dark:text-slate-400 font-mono tabular-nums">
              <span className="inline-flex items-center gap-1.5">
                <span className="w-3 h-3 rounded-[2px] bg-slate-100 dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700" />
                <span>No data</span>
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="w-3 h-3 rounded-[2px] bg-emerald-500/85" />
                <span>&lt;150ms</span>
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="w-3 h-3 rounded-[2px] bg-amber-300" />
                <span>150–349ms</span>
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="w-3 h-3 rounded-[2px] bg-orange-500" />
                <span>350–699ms</span>
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="w-3 h-3 rounded-[2px] bg-red-600" />
                <span>≥700ms / Down</span>
              </span>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
