import crypto from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import firebaseConfig from '../../../firebase-applet-config.json';
import { BLUEPRINT_LIMITS, type ScrapeMonitorMetric } from '@/lib/types';

interface FirestoreValue {
  stringValue?: string;
  integerValue?: string;
  doubleValue?: number;
  booleanValue?: boolean;
  arrayValue?: { values?: FirestoreValue[] };
  mapValue?: { fields?: Record<string, FirestoreValue> };
}

function readString(val: FirestoreValue | undefined, fallback = ''): string {
  return typeof val?.stringValue === 'string' ? val.stringValue : fallback;
}

function readNumber(val: FirestoreValue | undefined, fallback = 0): number {
  if (typeof val?.doubleValue === 'number') return val.doubleValue;
  if (typeof val?.integerValue === 'string') {
    const parsed = Number(val.integerValue);
    return Number.isFinite(parsed) ? parsed : fallback;
  }
  return fallback;
}

function readBool(val: FirestoreValue | undefined, fallback = false): boolean {
  return typeof val?.booleanValue === 'boolean' ? val.booleanValue : fallback;
}

function escapePromLabel(val: string): string {
  return val
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\n/g, '\\n');
}

function statusToGauge(status: string): number {
  if (status === 'up') return 1;
  if (status === 'degraded') return 0.5;
  return 0;
}

function parseMonitorMetric(entry: FirestoreValue): ScrapeMonitorMetric | null {
  const fields = entry.mapValue?.fields;
  if (!fields) return null;
  const id = readString(fields.id);
  const name = readString(fields.name);
  if (!id || !name) return null;

  const statusRaw = readString(fields.status, 'up');
  const status =
    statusRaw === 'down' || statusRaw === 'degraded' || statusRaw === 'paused'
      ? statusRaw
      : 'up';

  const sslRaw = readString(fields.sslStatus, 'unknown');
  const sslStatus =
    sslRaw === 'valid' ||
    sslRaw === 'expiring_soon' ||
    sslRaw === 'expired' ||
    sslRaw === 'invalid' ||
    sslRaw === 'not_https'
      ? sslRaw
      : 'unknown';

  return {
    id,
    name,
    host: readString(fields.host, 'unknown'),
    status,
    uptime24h: readNumber(fields.uptime24h, 100),
    uptime30d: readNumber(fields.uptime30d, 100),
    lastStatusCode: Math.round(readNumber(fields.lastStatusCode, 0)),
    lastLatencyMs: Math.round(readNumber(fields.lastLatencyMs, 0)),
    sslStatus,
    sslDaysRemaining: Math.round(readNumber(fields.sslDaysRemaining, 0)),
    regionCount: Math.max(1, Math.round(readNumber(fields.regionCount, 1))),
    lastCheckedAtMs: Math.round(readNumber(fields.lastCheckedAtMs, 0)),
  };
}

function renderPrometheusText(
  workspaceTitle: string,
  monitors: ScrapeMonitorMetric[],
  updatedAtMs: number
): string {
  const lines: string[] = [];
  const wsLabel = escapePromLabel(workspaceTitle);

  lines.push(
    '# HELP pulseguard_monitor_up Monitor operational status (1 = up, 0.5 = degraded, 0 = down or paused)',
    '# TYPE pulseguard_monitor_up gauge'
  );
  for (const m of monitors) {
    lines.push(
      `pulseguard_monitor_up{monitor_id="${escapePromLabel(m.id)}",name="${escapePromLabel(m.name)}",host="${escapePromLabel(m.host)}",status="${escapePromLabel(m.status)}",workspace="${wsLabel}"} ${statusToGauge(m.status)}`
    );
  }

  lines.push(
    '# HELP pulseguard_monitor_response_time_ms Latest HTTP probe response latency in milliseconds',
    '# TYPE pulseguard_monitor_response_time_ms gauge'
  );
  for (const m of monitors) {
    lines.push(
      `pulseguard_monitor_response_time_ms{monitor_id="${escapePromLabel(m.id)}",name="${escapePromLabel(m.name)}",host="${escapePromLabel(m.host)}"} ${m.lastLatencyMs}`
    );
  }

  lines.push(
    '# HELP pulseguard_monitor_uptime_24h_percent Calculated 24-hour uptime percentage',
    '# TYPE pulseguard_monitor_uptime_24h_percent gauge'
  );
  for (const m of monitors) {
    lines.push(
      `pulseguard_monitor_uptime_24h_percent{monitor_id="${escapePromLabel(m.id)}",name="${escapePromLabel(m.name)}",host="${escapePromLabel(m.host)}"} ${m.uptime24h}`
    );
  }

  lines.push(
    '# HELP pulseguard_monitor_uptime_30d_percent Calculated 30-day uptime percentage',
    '# TYPE pulseguard_monitor_uptime_30d_percent gauge'
  );
  for (const m of monitors) {
    lines.push(
      `pulseguard_monitor_uptime_30d_percent{monitor_id="${escapePromLabel(m.id)}",name="${escapePromLabel(m.name)}",host="${escapePromLabel(m.host)}"} ${m.uptime30d}`
    );
  }

  lines.push(
    '# HELP pulseguard_monitor_http_status_code Latest HTTP response status code observed',
    '# TYPE pulseguard_monitor_http_status_code gauge'
  );
  for (const m of monitors) {
    lines.push(
      `pulseguard_monitor_http_status_code{monitor_id="${escapePromLabel(m.id)}",name="${escapePromLabel(m.name)}",host="${escapePromLabel(m.host)}"} ${m.lastStatusCode}`
    );
  }

  lines.push(
    '# HELP pulseguard_monitor_ssl_days_remaining Days remaining until TLS certificate expiration',
    '# TYPE pulseguard_monitor_ssl_days_remaining gauge'
  );
  for (const m of monitors) {
    lines.push(
      `pulseguard_monitor_ssl_days_remaining{monitor_id="${escapePromLabel(m.id)}",name="${escapePromLabel(m.name)}",host="${escapePromLabel(m.host)}",ssl_status="${escapePromLabel(m.sslStatus)}"} ${m.sslDaysRemaining}`
    );
  }

  lines.push(
    '# HELP pulseguard_monitor_regions_count Number of configured global probe regions',
    '# TYPE pulseguard_monitor_regions_count gauge'
  );
  for (const m of monitors) {
    lines.push(
      `pulseguard_monitor_regions_count{monitor_id="${escapePromLabel(m.id)}",name="${escapePromLabel(m.name)}",host="${escapePromLabel(m.host)}"} ${m.regionCount}`
    );
  }

  lines.push(
    '# HELP pulseguard_monitor_last_check_timestamp_seconds Unix epoch seconds of latest health check',
    '# TYPE pulseguard_monitor_last_check_timestamp_seconds gauge'
  );
  for (const m of monitors) {
    lines.push(
      `pulseguard_monitor_last_check_timestamp_seconds{monitor_id="${escapePromLabel(m.id)}",name="${escapePromLabel(m.name)}",host="${escapePromLabel(m.host)}"} ${Math.floor(m.lastCheckedAtMs / 1000)}`
    );
  }

  lines.push(
    '# HELP pulseguard_scrape_feed_updated_timestamp_seconds Unix epoch seconds when the metric snapshot was last synced',
    '# TYPE pulseguard_scrape_feed_updated_timestamp_seconds gauge',
    `pulseguard_scrape_feed_updated_timestamp_seconds{workspace="${wsLabel}"} ${Math.floor(updatedAtMs / 1000)}`
  );

  return `${lines.join('\n')}\n`;
}

export async function GET(req: NextRequest) {
  const authHeader = req.headers.get('authorization');
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return NextResponse.json(
      { error: 'Missing Authorization: Bearer <token> header' },
      { status: 401, headers: { 'WWW-Authenticate': 'Bearer realm="PulseGuard Metrics"' } }
    );
  }

  const rawToken = authHeader.slice('Bearer '.length).trim();
  if (!/^pg_ro_[A-Za-z0-9_-]{20,128}$/.test(rawToken)) {
    return NextResponse.json(
      { error: 'Invalid Bearer token format' },
      { status: 401, headers: { 'WWW-Authenticate': 'Bearer realm="PulseGuard Metrics"' } }
    );
  }

  const tokenHash = crypto.createHash('sha256').update(rawToken, 'utf8').digest('hex');
  if (!BLUEPRINT_LIMITS.TOKEN_HASH_REGEX.test(tokenHash)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const firestoreUrl = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
    firebaseConfig.projectId
  )}/databases/${encodeURIComponent(
    firebaseConfig.firestoreDatabaseId
  )}/documents/scrape_feeds/${tokenHash}?key=${encodeURIComponent(firebaseConfig.apiKey)}`;

  let feedRes: Response;
  try {
    feedRes = await fetch(firestoreUrl, { cache: 'no-store' });
  } catch {
    return NextResponse.json(
      { error: 'Metrics store temporarily unavailable' },
      { status: 503 }
    );
  }

  if (!feedRes.ok) {
    return NextResponse.json(
      { error: 'Invalid or revoked API token' },
      { status: 401, headers: { 'WWW-Authenticate': 'Bearer realm="PulseGuard Metrics"' } }
    );
  }

  const docJson = (await feedRes.json()) as {
    fields?: Record<string, FirestoreValue>;
  };
  const fields = docJson.fields;
  if (!fields || readBool(fields.revoked, true)) {
    return NextResponse.json(
      { error: 'API token has been revoked' },
      { status: 401, headers: { 'WWW-Authenticate': 'Bearer realm="PulseGuard Metrics"' } }
    );
  }

  const workspaceTitle = readString(fields.workspaceTitle, 'PulseGuard Workspace');
  const updatedAtMs = Math.round(readNumber(fields.updatedAtMs, Date.now()));
  const rawList = fields.monitors?.arrayValue?.values ?? [];
  const monitors: ScrapeMonitorMetric[] = rawList
    .map(parseMonitorMetric)
    .filter((m): m is ScrapeMonitorMetric => m !== null);

  const format = req.nextUrl.searchParams.get('format');
  if (format === 'json') {
    return NextResponse.json(
      {
        workspaceTitle,
        updatedAtMs,
        monitorCount: monitors.length,
        monitors,
      },
      {
        headers: {
          'Cache-Control': 'no-store, max-age=0',
        },
      }
    );
  }

  const body = renderPrometheusText(workspaceTitle, monitors, updatedAtMs);
  return new NextResponse(body, {
    status: 200,
    headers: {
      'Content-Type': 'text/plain; version=0.0.4; charset=utf-8',
      'Cache-Control': 'no-store, max-age=0',
    },
  });
}
