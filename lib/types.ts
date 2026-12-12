export type MonitorStatus = 'up' | 'down' | 'degraded' | 'paused';
export type CheckStatus = 'up' | 'down' | 'degraded';
export type IncidentStatus = 'down' | 'resolved';
export type IntegrationType = 'sms' | 'slack' | 'pagerduty' | 'webhook';
export type AlertEventType = 'down' | 'recovery' | 'degraded' | 'ssl_expiry' | 'unknown_device' | 'agent_offline';
export type AlertLogEvent = AlertEventType | 'test';
export type DeliveryStatus = 'sent' | 'simulated' | 'failed';

export type RegionCode =
  | 'us-east'
  | 'us-west'
  | 'eu-central'
  | 'eu-west'
  | 'ap-northeast'
  | 'ap-southeast'
  | 'sa-east';
export type SslStatus = 'valid' | 'expiring_soon' | 'expired' | 'invalid' | 'not_https' | 'unknown';
export type SslAlertMilestone = -1 | 0 | 7 | 15 | 30;
export const SSL_ALERT_MILESTONES = [30, 15, 7] as const;
export type KeywordValidationMode = 'none' | 'substring' | 'json_key';

export const BRAND_ACCENT_PRESETS: ReadonlyArray<{ hex: string; label: string }> = [
  { hex: '#0F172A', label: 'Obsidian Slate' },
  { hex: '#2563EB', label: 'Cobalt Blue' },
  { hex: '#0D9488', label: 'Teal' },
  { hex: '#059669', label: 'Emerald' },
  { hex: '#D97706', label: 'Amber' },
  { hex: '#DC2626', label: 'Crimson' },
];

export interface StatusColorPalette {
  operational: string;
  degraded: string;
  outage: string;
}

export const DEFAULT_STATUS_COLORS: StatusColorPalette = {
  operational: '#059669',
  degraded: '#D97706',
  outage: '#DC2626',
};

export const GLOBAL_REGIONS: ReadonlyArray<{
  code: RegionCode;
  label: string;
  city: string;
}> = [
  { code: 'us-east', label: 'US East', city: 'Virginia' },
  { code: 'us-west', label: 'US West', city: 'Oregon' },
  { code: 'eu-central', label: 'EU Central', city: 'Frankfurt' },
  { code: 'eu-west', label: 'EU West', city: 'London' },
  { code: 'ap-northeast', label: 'AP Northeast', city: 'Tokyo' },
  { code: 'ap-southeast', label: 'AP Southeast', city: 'Singapore' },
  { code: 'sa-east', label: 'SA East', city: 'São Paulo' },
];

export const REGION_LABEL_MAP: Record<RegionCode, string> = {
  'us-east': 'US East (Virginia)',
  'us-west': 'US West (Oregon)',
  'eu-central': 'EU Central (Frankfurt)',
  'eu-west': 'EU West (London)',
  'ap-northeast': 'AP Northeast (Tokyo)',
  'ap-southeast': 'AP Southeast (Singapore)',
  'sa-east': 'SA East (São Paulo)',
};

/**
 * Downtime is only confirmed when at least this many distinct regions fail the
 * same probe round. Monitors must therefore probe from at least this many regions.
 */
export const MIN_CONFIRM_REGIONS = 3;
export const DEFAULT_REGIONS: RegionCode[] = ['us-east', 'eu-central', 'ap-northeast'];

/** Where a region's verdict came from. */
export type ProbeSource = 'agent' | 'local' | 'simulated';

export interface RegionProbeResult {
  region: RegionCode;
  status: CheckStatus;
  httpCode: number;
  latencyMs: number;
  error: string;
  /** agent = real probe in that region; local = app server fallback; simulated = test outage */
  source?: ProbeSource;
  /** True when the region could not produce a trustworthy verdict (agent unreachable, misrouted, late). */
  inconclusive?: boolean;
  /** Wall-clock window of the probe, measured by the coordinating server. */
  startedAtMs?: number;
  finishedAtMs?: number;
  /** Region the agent attested it actually ran in. */
  servedFrom?: string;
}

export interface QuorumVerdict {
  status: CheckStatus;
  httpCode: number;
  latencyMs: number;
  error: string;
  quorum: number;
  confirmedDownRegions: RegionCode[];
  healthyRegions: RegionCode[];
  inconclusiveRegions: RegionCode[];
  /** True if enough regions produced a usable verdict to be able to confirm an outage. */
  coverageOk: boolean;
}

export const BLUEPRINT_LIMITS = {
  ID_REGEX: /^[a-zA-Z0-9_-]+$/,
  URL_REGEX: /^https?:\/\/.+/,
  MAX_ID_LEN: 128,
  MAX_NAME_LEN: 100,
  MAX_URL_LEN: 500,
  MAX_ERROR_LEN: 500,
  MAX_CHECK_ERROR_LEN: 300,
  MAX_SUMMARY_LEN: 300,
  MAX_TARGET_LEN: 500,
  MAX_SECRET_LEN: 200,
  MAX_EVENTS_COUNT: 4,
  MAX_REGIONS_COUNT: 7,
  MAX_KEYWORD_RULE_LEN: 200,
  MAX_LOGO_URL_LEN: 65000,
  HEX_COLOR_REGEX: /^#[0-9a-fA-F]{6}$/,
  TOKEN_HASH_REGEX: /^[a-f0-9]{64}$/,
  MAX_API_TOKENS_PER_USER: 10,
} as const;

export interface Monitor {
  id: string;
  ownerId: string;
  name: string;
  url: string;
  status: MonitorStatus;
  normalIntervalSec: number;
  downRetrySec: number;
  timeoutMs: number;
  lastStatusCode: number;
  lastLatencyMs: number;
  lastError: string;
  uptime24h: number;
  uptime30d: number;
  isPublic: boolean;
  simulatedDown: boolean;
  activeIncidentId: string;
  lastCheckedAtMs: number;
  regions: RegionCode[];
  regionSummary: string;
  sslWarnDays: number;
  sslStatus: SslStatus;
  sslExpiresAtMs: number;
  sslDaysRemaining: number;
  sslIssuer: string;
  sslSubject: string;
  sslError: string;
  sslLastAlertedAtMs: number;
  sslLastCheckedAtMs: number;
  sslLastAlertMilestone: SslAlertMilestone;
  keywordMode: KeywordValidationMode;
  keywordRule: string;
  /** Alerts are held until this time (ms). 0 = not muted. */
  mutedUntilMs: number;
  /** Only send the DOWN alert once the outage has lasted this long. 0 = immediately. */
  alertDelaySec: number;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface MonitorCheck {
  id: string;
  ownerId: string;
  monitorId: string;
  status: CheckStatus;
  httpCode: number;
  latencyMs: number;
  checkedAtMs: number;
  error: string;
  isRecoveryProbe: boolean;
  regionsChecked?: string;
  regionDetail?: string;
  createdAt?: unknown;
}

export interface Incident {
  id: string;
  ownerId: string;
  monitorId: string;
  monitorName: string;
  monitorUrl: string;
  status: IncidentStatus;
  cause: string;
  httpCode: number;
  startedAtMs: number;
  resolvedAtMs: number;
  durationSec: number;
  retryCount: number;
  notificationsSummary: string;
  isPublic: boolean;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface Integration {
  id: string;
  ownerId: string;
  type: IntegrationType;
  name: string;
  target: string;
  enabled: boolean;
  events: AlertEventType[];
  secretHeader: string;
  lastTriggeredAtMs: number;
  lastStatus: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface AlertLog {
  id: string;
  ownerId: string;
  incidentId: string;
  monitorId: string;
  monitorName: string;
  channelType: IntegrationType;
  channelName: string;
  event: AlertLogEvent;
  deliveryStatus: DeliveryStatus;
  detail: string;
  dispatchedAtMs: number;
  createdAt?: unknown;
}

export interface PublicStatusItem {
  id: string;
  ownerId: string;
  displayName: string;
  displayHost: string;
  status: MonitorStatus;
  uptime30d: number;
  lastLatencyMs: number;
  lastCheckedAtMs: number;
  activeIncidentMessage: string;
  sslStatus?: SslStatus;
  sslDaysRemaining?: number;
  regionCount?: number;
  isPublic: boolean;
}

export interface PublicWorkspace {
  ownerId: string;
  pageTitle: string;
  isPublic: boolean;
  logoUrl?: string;
  accentColor?: string;
  operationalColor?: string;
  degradedColor?: string;
  outageColor?: string;
}

export type MaintenanceStatus = 'scheduled' | 'active' | 'completed' | 'cancelled';

export interface MaintenanceWindow {
  id: string;
  ownerId: string;
  title: string;
  description: string;
  monitorIds: string[];
  startsAtMs: number;
  endsAtMs: number;
  status: MaintenanceStatus;
  suppressAlerts: boolean;
  isPublic: boolean;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export type ApiTokenStatus = 'active' | 'revoked';

export interface ApiToken {
  id: string;
  ownerId: string;
  name: string;
  tokenPrefix: string;
  tokenHash: string;
  scope: 'read:metrics';
  status: ApiTokenStatus;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface ScrapeMonitorMetric {
  id: string;
  name: string;
  host: string;
  status: MonitorStatus;
  uptime24h: number;
  uptime30d: number;
  lastStatusCode: number;
  lastLatencyMs: number;
  sslStatus: SslStatus;
  sslDaysRemaining: number;
  regionCount: number;
  lastCheckedAtMs: number;
}

export interface ScrapeFeed {
  ownerId: string;
  tokenId: string;
  revoked: boolean;
  workspaceTitle: string;
  monitors: ScrapeMonitorMetric[];
  updatedAtMs: number;
  updatedAt?: unknown;
}
