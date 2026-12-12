// Network Intelligence data model (Phase 1). All documents are written by the
// server only; browsers read them through Firestore listeners (see firestore.rules).

export type OrgRole = 'owner' | 'admin' | 'analyst' | 'viewer';
export type SiteType = 'home' | 'office' | 'church' | 'datacenter' | 'vps' | 'branch';
export type AgentStatus = 'active' | 'disconnected' | 'revoked' | 'disabled';
export type DeviceTrust = 'trusted' | 'unknown' | 'guest' | 'investigating';
export type DeviceCategory =
  | 'router'
  | 'computer'
  | 'server'
  | 'mobile'
  | 'tablet'
  | 'printer'
  | 'tv_media'
  | 'iot'
  | 'network'
  | 'unknown';
export type Provenance = 'confirmed' | 'estimated';
export type Confidence = 'high' | 'medium' | 'low';
export type NetEventSeverity = 'critical' | 'high' | 'medium' | 'low' | 'info';
export type NetEventStatus = 'open' | 'acknowledged' | 'dismissed' | 'resolved';
export type AgentCommandType = 'scan_now' | 'update_config' | 'disconnect' | 'disable' | 'enable';

export interface Org {
  id: string;
  name: string;
  kind: 'personal' | 'church' | 'business';
  ownerUid: string;
  emergencyDisabled: boolean;
  retentionDays: number;
  createdAtMs: number;
}

export interface Site {
  id: string;
  orgId: string;
  name: string;
  type: SiteType;
  emergencyDisabled: boolean;
  /** CIDRs the agent may scan. Empty = discovery disabled until authorised. */
  authorizedCidrs: string[];
  /** Networks agents saw locally and offered for authorisation. */
  detectedCidrs: string[];
  /** Set after the first complete scan; new devices before it are the baseline, not alerts. */
  baselineCompletedAtMs: number;
  gatewayIp: string;
  gatewayMac: string;
  dnsServers: string[];
  createdAtMs: number;
  createdBy: string;
}

export interface AgentConfig {
  scanIntervalSec: number;
  heartbeatIntervalSec: number;
  maxConcurrency: number;
  /** Ports checked with a plain TCP connect on authorised hosts. */
  portAllowlist: number[];
}

export interface AgentHealth {
  cpuPct: number;
  memMb: number;
  lastScanMs: number;
  lastScanDurationMs: number;
  queueDepth: number;
}

export interface Agent {
  id: string;
  orgId: string;
  siteId: string;
  name: string;
  platform: string;
  version: string;
  hostname: string;
  publicKeyJwk: { kty: 'EC'; crv: 'P-256'; x: string; y: string };
  keyId: string;
  status: AgentStatus;
  /** Disconnect requested; revoked once the agent confirms it deleted its key. */
  pendingDisconnect?: boolean;
  lastHeartbeatAtMs: number;
  enrolledAtMs: number;
  config: AgentConfig;
  health: AgentHealth;
}

export interface Valued<T> {
  value: T;
  source: Provenance;
  confidence: Confidence;
  /** Why we think so, shown on hover. */
  basis: string;
}

export interface DeviceService {
  port: number;
  proto: 'tcp';
  name: string;
}

export interface Device {
  id: string;
  orgId: string;
  siteId: string;
  identityKey: string;
  ip: string;
  mac: string;
  /** Locally-administered (randomised / private) MAC — common on phones. */
  macRandomized: boolean;
  hostname: string;
  label: string;
  vendor: Valued<string>;
  category: Valued<DeviceCategory>;
  services: DeviceService[];
  trust: DeviceTrust;
  notes: string;
  online: boolean;
  firstSeenAtMs: number;
  lastSeenAtMs: number;
  lastAgentId: string;
}

export interface SecurityEvent {
  id: string;
  orgId: string;
  siteId: string;
  type: 'unknown_device' | 'agent_offline' | 'agent_reconnected';
  severity: NetEventSeverity;
  summary: string;
  evidence: string;
  dedupeKey: string;
  firstAtMs: number;
  lastAtMs: number;
  count: number;
  status: NetEventStatus;
  deviceId: string;
  agentId: string;
}

export interface NetworkSample {
  id: string;
  orgId: string;
  siteId: string;
  hourStartMs: number;
  samples: number;
  internetUpSamples: number;
  latencyP50SumMs: number;
  latencyP95MaxMs: number;
  lossPctSum: number;
  onlineDevicesMax: number;
  lastAtMs: number;
}

// ---- Agent wire format -------------------------------------------------------

export interface DiscoveredHost {
  ip: string;
  mac?: string;
  hostname?: string;
  rttMs?: number;
  openPorts?: number[];
}

export interface DiscoveryReport {
  cidr: string;
  scannedAtMs: number;
  durationMs: number;
  /** True when the whole authorised range was swept (absent hosts can be marked offline). */
  complete: boolean;
  hosts: DiscoveredHost[];
}

export interface NetworkReport {
  atMs: number;
  gatewayIp: string;
  gatewayMac: string;
  dnsServers: string[];
  internetUp: boolean;
  latencyP50Ms: number;
  latencyP95Ms: number;
  lossPct: number;
  detectedCidrs: string[];
}

export const DEFAULT_AGENT_CONFIG: AgentConfig = {
  scanIntervalSec: 300,
  heartbeatIntervalSec: 60,
  maxConcurrency: 32,
  portAllowlist: [22, 53, 80, 443, 445, 548, 631, 3389, 5000, 7000, 8008, 8009, 8080, 9100, 62078],
};
