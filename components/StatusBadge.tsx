'use client';

import {
  CheckCircle2,
  AlertTriangle,
  XCircle,
  PauseCircle,
  Lock,
  ShieldAlert,
  ShieldOff,
} from 'lucide-react';
import {
  BLUEPRINT_LIMITS,
  DEFAULT_STATUS_COLORS,
  type IncidentStatus,
  type MonitorStatus,
  type PublicWorkspace,
  type SslStatus,
  type StatusColorPalette,
} from '@/lib/types';

export function resolveStatusColors(
  workspace?: Partial<PublicWorkspace> | null
): StatusColorPalette {
  const valid = (v: string | undefined, fallback: string) =>
    v && BLUEPRINT_LIMITS.HEX_COLOR_REGEX.test(v.trim()) ? v.trim().toUpperCase() : fallback;
  return {
    operational: valid(workspace?.operationalColor, DEFAULT_STATUS_COLORS.operational),
    degraded: valid(workspace?.degradedColor, DEFAULT_STATUS_COLORS.degraded),
    outage: valid(workspace?.outageColor, DEFAULT_STATUS_COLORS.outage),
  };
}

export function StatusIndicator({
  status,
  showLabel = true,
  pulse = true,
  customColors,
  className = '',
}: {
  status: MonitorStatus | IncidentStatus;
  showLabel?: boolean;
  pulse?: boolean;
  customColors?: Partial<StatusColorPalette>;
  className?: string;
}) {
  const validHex = (val?: string) =>
    val && BLUEPRINT_LIMITS.HEX_COLOR_REGEX.test(val.trim()) ? val.trim().toUpperCase() : null;

  if (status === 'up' || status === 'resolved') {
    const label = status === 'resolved' ? 'Resolved' : 'Operational';
    const shouldPulse = pulse && status === 'up';
    const customHex = validHex(customColors?.operational);

    return (
      <span
        style={customHex ? { color: customHex } : undefined}
        className={`inline-flex items-center gap-2 text-xs font-semibold ${
          customHex ? '' : 'text-emerald-700 dark:text-emerald-400'
        } whitespace-nowrap shrink-0 ${className}`}
      >
        <span className="relative flex h-2.5 w-2.5 shrink-0" aria-hidden="true">
          {shouldPulse && (
            <span
              style={customHex ? { backgroundColor: customHex } : undefined}
              className={`animate-ping motion-reduce:animate-none absolute inline-flex h-full w-full rounded-full ${
                customHex ? 'opacity-60' : 'bg-emerald-400 opacity-75'
              }`}
            />
          )}
          <span
            style={customHex ? { backgroundColor: customHex } : undefined}
            className={`relative inline-flex rounded-full h-2.5 w-2.5 ${
              customHex ? '' : 'bg-emerald-500'
            }`}
          />
        </span>
        <CheckCircle2 className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
        {showLabel && <span>{label}</span>}
      </span>
    );
  }

  if (status === 'degraded') {
    const customHex = validHex(customColors?.degraded);

    return (
      <span
        style={customHex ? { color: customHex } : undefined}
        className={`inline-flex items-center gap-2 text-xs font-semibold ${
          customHex ? '' : 'text-amber-700 dark:text-amber-400'
        } whitespace-nowrap shrink-0 ${className}`}
      >
        <span className="relative flex h-2.5 w-2.5 shrink-0" aria-hidden="true">
          {pulse && (
            <span
              style={customHex ? { backgroundColor: customHex } : undefined}
              className={`animate-ping motion-reduce:animate-none absolute inline-flex h-full w-full rounded-full ${
                customHex ? 'opacity-60' : 'bg-amber-400 opacity-75'
              }`}
            />
          )}
          <span
            style={customHex ? { backgroundColor: customHex } : undefined}
            className={`relative inline-flex rounded-full h-2.5 w-2.5 ${
              customHex ? '' : 'bg-amber-500'
            }`}
          />
        </span>
        <AlertTriangle className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
        {showLabel && <span>Degraded</span>}
      </span>
    );
  }

  if (status === 'paused') {
    return (
      <span
        className={`inline-flex items-center gap-1.5 text-xs font-semibold text-slate-500 dark:text-slate-400 whitespace-nowrap shrink-0 ${className}`}
      >
        <PauseCircle className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
        {showLabel && <span>Paused</span>}
      </span>
    );
  }

  const customHex = validHex(customColors?.outage);

  return (
    <span
      style={customHex ? { color: customHex } : undefined}
      className={`inline-flex items-center gap-2 text-xs font-semibold ${
        customHex ? '' : 'text-red-700 dark:text-red-400'
      } whitespace-nowrap shrink-0 ${className}`}
    >
      <span className="relative flex h-2.5 w-2.5 shrink-0" aria-hidden="true">
        {pulse && (
          <span
            style={customHex ? { backgroundColor: customHex } : undefined}
            className={`animate-ping motion-reduce:animate-none absolute inline-flex h-full w-full rounded-full ${
              customHex ? 'opacity-60' : 'bg-red-400 opacity-80'
            }`}
          />
        )}
        <span
          style={customHex ? { backgroundColor: customHex } : undefined}
          className={`relative inline-flex rounded-full h-2.5 w-2.5 ${
            customHex ? '' : 'bg-red-600'
          }`}
        />
      </span>
      <XCircle className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
      {showLabel && <span>Down</span>}
    </span>
  );
}

export function SslStatusBadge({
  sslStatus,
  daysRemaining,
}: {
  sslStatus: SslStatus;
  daysRemaining: number;
}) {
  if (sslStatus === 'valid') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-700 dark:text-emerald-400 font-mono tabular-nums whitespace-nowrap">
        <Lock className="w-3 h-3 shrink-0" aria-hidden="true" />
        <span>Valid · {daysRemaining}d</span>
      </span>
    );
  }

  if (sslStatus === 'expiring_soon') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-amber-700 dark:text-amber-400 font-mono tabular-nums whitespace-nowrap">
        <ShieldAlert className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
        <span>Expiring · {daysRemaining}d</span>
      </span>
    );
  }

  if (sslStatus === 'expired' || sslStatus === 'invalid') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-red-700 dark:text-red-400 font-mono tabular-nums whitespace-nowrap">
        <ShieldOff className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
        <span>{sslStatus === 'expired' ? 'Expired' : 'Invalid TLS'}</span>
      </span>
    );
  }

  if (sslStatus === 'not_https') {
    return (
      <span className="text-xs text-slate-400 dark:text-slate-500 font-mono whitespace-nowrap">
        HTTP only
      </span>
    );
  }

  return (
    <span className="text-xs text-slate-400 dark:text-slate-500 font-mono whitespace-nowrap">
      Pending
    </span>
  );
}
