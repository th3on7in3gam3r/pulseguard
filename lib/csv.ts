import type { Incident } from '@/lib/types';

export function formatDuration(seconds: number): string {
  if (seconds < 60) return `${seconds}s`;
  const mins = Math.floor(seconds / 60);
  const secs = seconds % 60;
  if (mins < 60) return secs > 0 ? `${mins}m ${secs}s` : `${mins}m`;
  const hrs = Math.floor(mins / 60);
  const remMins = mins % 60;
  return remMins > 0 ? `${hrs}h ${remMins}m` : `${hrs}h`;
}

function escapeCsvCell(value: string | number): string {
  const str = String(value ?? '');
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function buildIncidentsCsv(incidents: Incident[]): string {
  const headers = [
    'Incident ID',
    'Monitor Name',
    'Target URL',
    'Status',
    'HTTP Code',
    'Failure Cause',
    'Started At (UTC)',
    'Resolved At (UTC)',
    'Duration (Seconds)',
    'Duration (Formatted)',
    'Recovery Pings (30s)',
    'Notifications Dispatched',
  ];

  const rows = incidents.map((inc) => {
    const startedIso = new Date(inc.startedAtMs).toISOString();
    const resolvedIso = inc.resolvedAtMs > 0 ? new Date(inc.resolvedAtMs).toISOString() : 'Ongoing';
    return [
      inc.id,
      inc.monitorName,
      inc.monitorUrl,
      inc.status.toUpperCase(),
      inc.httpCode || 'N/A',
      inc.cause,
      startedIso,
      resolvedIso,
      inc.durationSec,
      inc.status === 'resolved' ? formatDuration(inc.durationSec) : 'Ongoing',
      inc.retryCount,
      inc.notificationsSummary || 'None',
    ]
      .map(escapeCsvCell)
      .join(',');
  });

  return [headers.map(escapeCsvCell).join(','), ...rows].join('\r\n');
}

export function downloadIncidentsCsv(incidents: Incident[], filenamePrefix = 'pulseguard-incidents') {
  const csvContent = buildIncidentsCsv(incidents);
  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const dateStamp = new Date().toISOString().slice(0, 10);
  const link = document.createElement('a');
  link.href = url;
  link.setAttribute('download', `${filenamePrefix}-${dateStamp}.csv`);
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}
