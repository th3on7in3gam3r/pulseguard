// Pure Network Intelligence rules: CIDR checks, MAC analysis, device identity,
// category estimates, health score and the agent request-signing format.
// No I/O and no Node-only APIs, so the browser and server share it.

import type { Confidence, DeviceCategory, Valued } from '@/lib/network/types';

// ---------------------------------------------------------------------------
// IPv4 / CIDR
// ---------------------------------------------------------------------------

export function ipToInt(ip: string): number | null {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(String(ip).trim());
  if (!m) return null;
  const parts = m.slice(1).map(Number);
  if (parts.some((p) => p > 255)) return null;
  return ((parts[0] << 24) >>> 0) + (parts[1] << 16) + (parts[2] << 8) + parts[3];
}

export function intToIp(n: number): string {
  return [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join('.');
}

export interface ParsedCidr {
  cidr: string;
  network: number;
  prefix: number;
  size: number;
}

/** Smallest prefix an agent may sweep: /22 = 1,024 addresses. */
export const MIN_SCAN_PREFIX = 22;

export function parseCidr(input: string): ParsedCidr | null {
  const m = /^([\d.]+)\/(\d{1,2})$/.exec(String(input).trim());
  if (!m) return null;
  const ip = ipToInt(m[1]);
  const prefix = Number(m[2]);
  if (ip === null || prefix < 0 || prefix > 32) return null;
  const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
  const network = (ip & mask) >>> 0;
  return { cidr: `${intToIp(network)}/${prefix}`, network, prefix, size: 2 ** (32 - prefix) };
}

export function ipInCidr(ip: string, cidr: string | ParsedCidr): boolean {
  const c = typeof cidr === 'string' ? parseCidr(cidr) : cidr;
  const n = ipToInt(ip);
  if (!c || n === null) return false;
  const mask = c.prefix === 0 ? 0 : (0xffffffff << (32 - c.prefix)) >>> 0;
  return ((n & mask) >>> 0) === c.network;
}

const PRIVATE_RANGES = ['10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16', '100.64.0.0/10'].map((c) => parseCidr(c)!);

/** RFC 1918 + carrier-grade NAT: the only ranges an agent may be authorised to scan. */
export function isPrivateCidr(cidr: string): boolean {
  const c = parseCidr(cidr);
  if (!c) return false;
  const last = intToIp((c.network + c.size - 1) >>> 0);
  return PRIVATE_RANGES.some((r) => ipInCidr(intToIp(c.network), r) && ipInCidr(last, r));
}

/** Validates a CIDR the user wants to authorise. Returns the normalised form or an error. */
export function validateScanCidr(input: string): { ok: true; cidr: string } | { ok: false; reason: string } {
  const c = parseCidr(input);
  if (!c) return { ok: false, reason: 'Not a valid IPv4 range, e.g. 192.168.1.0/24' };
  if (!isPrivateCidr(c.cidr)) return { ok: false, reason: 'Only private ranges (10.x, 172.16–31.x, 192.168.x, 100.64/10) can be scanned' };
  if (c.prefix < MIN_SCAN_PREFIX) return { ok: false, reason: `Range too large: use /${MIN_SCAN_PREFIX} or smaller (max 1,024 addresses)` };
  return { ok: true, cidr: c.cidr };
}

export function ipInAnyCidr(ip: string, cidrs: readonly string[]): boolean {
  return cidrs.some((c) => ipInCidr(ip, c));
}

// ---------------------------------------------------------------------------
// MAC addresses and identity
// ---------------------------------------------------------------------------

export function normalizeMac(input: string | undefined | null): string {
  const hex = String(input ?? '')
    .toLowerCase()
    .split(/[:\-.]/)
    .map((p) => p.padStart(2, '0'))
    .join('');
  if (!/^[0-9a-f]{12}$/.test(hex) || hex === '000000000000' || hex === 'ffffffffffff') return '';
  return hex.match(/../g)!.join(':');
}

/** Locally-administered bit set = randomised / private address (iOS, Android, Windows). */
export function isRandomizedMac(mac: string): boolean {
  const first = parseInt(mac.slice(0, 2), 16);
  return Number.isFinite(first) && (first & 0x02) === 0x02;
}

export function ouiPrefix(mac: string): string {
  return mac.replace(/:/g, '').slice(0, 6).toUpperCase();
}

/**
 * Stable key for "the same device". A real MAC is best; a randomised MAC is
 * still stable per network on iOS/Android; IP is the fallback (DHCP can move it).
 */
export function deviceIdentityKey(ip: string, mac: string): string {
  if (mac) return `mac:${mac}`;
  return `ip:${ip}`;
}

// ---------------------------------------------------------------------------
// Estimates: vendor and category
// ---------------------------------------------------------------------------

export function vendorFromLookup(mac: string, lookup: (prefix: string) => string | undefined): Valued<string> {
  if (!mac) return { value: 'Unknown', source: 'estimated', confidence: 'low', basis: 'No MAC address (device on another subnet or not in ARP table)' };
  if (isRandomizedMac(mac)) {
    return { value: 'Private address', source: 'estimated', confidence: 'low', basis: 'Randomised MAC — the manufacturer is hidden by the device' };
  }
  const vendor = lookup(ouiPrefix(mac));
  if (!vendor) return { value: 'Unknown', source: 'estimated', confidence: 'low', basis: `Prefix ${ouiPrefix(mac)} not in the IEEE registry` };
  return { value: vendor, source: 'confirmed', confidence: 'high', basis: `IEEE registry entry for ${ouiPrefix(mac)}` };
}

export const PORT_NAMES: Record<number, string> = {
  22: 'SSH',
  53: 'DNS',
  80: 'HTTP',
  443: 'HTTPS',
  445: 'SMB file sharing',
  548: 'AFP file sharing',
  631: 'IPP printing',
  3389: 'Remote Desktop',
  5000: 'UPnP / NAS web',
  7000: 'AirPlay',
  8008: 'Cast / web',
  8009: 'Cast',
  8080: 'HTTP alt',
  9100: 'Raw printing',
  62078: 'Apple device sync',
};

const est = (value: DeviceCategory, confidence: Confidence, basis: string): Valued<DeviceCategory> => ({
  value,
  source: 'estimated',
  confidence,
  basis,
});

/** Best guess of what a device is. Only "is the default gateway" counts as confirmed. */
export function estimateCategory(params: {
  ip: string;
  gatewayIp: string;
  vendor: string;
  hostname: string;
  openPorts: readonly number[];
}): Valued<DeviceCategory> {
  const host = params.hostname.toLowerCase();
  const vendor = params.vendor.toLowerCase();
  const ports = new Set(params.openPorts);

  if (params.gatewayIp && params.ip === params.gatewayIp) {
    return { value: 'router', source: 'confirmed', confidence: 'high', basis: 'This address is the default gateway' };
  }
  if (ports.has(9100) || ports.has(631) || /printer|epson|canon|brother|laserjet|officejet|deskjet/.test(host) || /brother|seiko epson|canon|lexmark|xerox/.test(vendor)) {
    return est('printer', ports.has(9100) || ports.has(631) ? 'high' : 'medium', 'Printing ports or printer name/manufacturer');
  }
  if (/ipad|galaxy-tab|\btab\b/.test(host)) return est('tablet', 'medium', 'Device name');
  if (ports.has(62078) || /iphone|android|galaxy|pixel|oneplus|redmi|xiaomi/.test(host)) {
    return est('mobile', ports.has(62078) ? 'medium' : 'medium', ports.has(62078) ? 'Apple device sync port open' : 'Device name');
  }
  if (ports.has(8009) || ports.has(8008) || /roku|chromecast|appletv|apple-tv|firetv|fire-tv|sonos|bravia|\btv\b|-tv/.test(host) || /roku|sonos|vizio/.test(vendor)) {
    return est('tv_media', 'medium', 'Casting ports or media-device name/manufacturer');
  }
  if (/espressif|tuya|shelly|wyze|ring llc|nest labs|google nest|ecobee|signify|philips lighting|irobot|amazon technologies/.test(vendor)) {
    return est('iot', 'medium', 'Smart-home manufacturer');
  }
  if (/ubiquiti|cisco|netgear|eero|aruba|mikrotik|tp-link|asustek|linksys/.test(vendor)) {
    return est('network', 'low', 'Networking-equipment manufacturer (access point, switch or extender)');
  }
  if (ports.has(3389) || /macbook|imac|mac-mini|macmini|desktop|laptop|\bpc\b|-pc|workstation/.test(host)) {
    return est('computer', 'medium', ports.has(3389) ? 'Remote Desktop port open' : 'Device name');
  }
  if (ports.has(22) && (ports.has(80) || ports.has(443) || ports.has(5000))) {
    return est('server', 'low', 'SSH plus web ports open');
  }
  if (ports.has(445) || ports.has(548)) return est('computer', 'low', 'File-sharing port open');
  return est('unknown', 'low', 'Not enough information yet');
}

// ---------------------------------------------------------------------------
// Network health score
// ---------------------------------------------------------------------------

export interface HealthInputs {
  agentOnline: boolean;
  /** Share of samples in the window where internet was reachable, 0–100. */
  availabilityPct: number | null;
  latencyP95Ms: number | null;
  lossPct: number | null;
  /** Unknown devices that joined after the baseline scan and are not yet labelled. */
  newUnknownDevices: number;
  openHighSeverityEvents: number;
}

export interface HealthScore {
  score: number | null;
  parts: Array<{ label: string; penalty: number }>;
}

export function computeHealthScore(h: HealthInputs): HealthScore {
  if (!h.agentOnline && h.availabilityPct === null) return { score: null, parts: [] };
  const parts: HealthScore['parts'] = [];
  if (h.availabilityPct !== null && h.availabilityPct < 100) {
    parts.push({ label: `Internet reachable ${h.availabilityPct.toFixed(1)}% of the time`, penalty: Math.min(40, (100 - h.availabilityPct) * 1.5) });
  }
  if (h.latencyP95Ms !== null && h.latencyP95Ms > 150) {
    parts.push({ label: `Slow responses (p95 ${Math.round(h.latencyP95Ms)} ms)`, penalty: Math.min(15, (h.latencyP95Ms - 150) / 20) });
  }
  if (h.lossPct !== null && h.lossPct > 1) {
    parts.push({ label: `Packet loss ${h.lossPct.toFixed(1)}%`, penalty: Math.min(20, h.lossPct * 4) });
  }
  if (h.newUnknownDevices > 0) {
    parts.push({ label: `${h.newUnknownDevices} new unknown device(s)`, penalty: Math.min(15, h.newUnknownDevices * 5) });
  }
  if (h.openHighSeverityEvents > 0) {
    parts.push({ label: `${h.openHighSeverityEvents} open high-severity event(s)`, penalty: Math.min(30, h.openHighSeverityEvents * 10) });
  }
  if (!h.agentOnline) parts.push({ label: 'Agent offline — data may be stale', penalty: 10 });
  const score = Math.max(0, Math.round(100 - parts.reduce((a, p) => a + p.penalty, 0)));
  return { score, parts: parts.map((p) => ({ ...p, penalty: Math.round(p.penalty) })) };
}

// ---------------------------------------------------------------------------
// Agent request signing (ES256 over a canonical string)
// ---------------------------------------------------------------------------

export const AGENT_SIGNATURE_MAX_SKEW_MS = 60_000;

/** `METHOD\npath\ntimestampMs\nnonce\nsha256hex(body)` — the Go agent builds the identical string. */
export function canonicalAgentRequest(method: string, path: string, timestampMs: string, nonce: string, bodySha256Hex: string): string {
  return `${method.toUpperCase()}\n${path}\n${timestampMs}\n${nonce}\n${bodySha256Hex}`;
}

export function isAgentOffline(lastHeartbeatAtMs: number, heartbeatIntervalSec: number, nowMs: number): boolean {
  return nowMs - lastHeartbeatAtMs > Math.max(180_000, heartbeatIntervalSec * 3000);
}
