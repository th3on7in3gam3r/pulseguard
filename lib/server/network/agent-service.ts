// Agent lifecycle and report ingestion: enroll, heartbeat, discovery and network
// reports, commands, and the offline sweep run by the minute cron.

import crypto from 'node:crypto';
import type { Firestore, WriteBatch } from 'firebase-admin/firestore';
import {
  deviceIdentityKey,
  estimateCategory,
  ipInCidr,
  isAgentOffline,
  isRandomizedMac,
  normalizeMac,
  validateScanCidr,
  vendorFromLookup,
  PORT_NAMES,
} from '@/lib/network/core';
import {
  DEFAULT_AGENT_CONFIG,
  type Agent,
  type AgentCommandType,
  type AgentConfig,
  type Device,
  type DiscoveryReport,
  type NetworkReport,
  type Site,
} from '@/lib/network/types';
import type { AgentContext } from '@/lib/server/network/agent-auth';
import { hashEnrollmentCode, isValidP256Jwk, keyIdFor, verifyAgentSignature } from '@/lib/server/network/agent-auth';
import { audit, HttpError, notifyNetworkEvent, raiseEvent, resolveEvent, sha256Hex } from '@/lib/server/network/store';
import { lookupVendor } from '@/lib/server/network/oui';

const LAST_SEEN_WRITE_GRANULARITY_MS = 15 * 60_000;
const MAX_HOSTS_PER_REPORT = 1024;

const clampInt = (v: unknown, lo: number, hi: number, dflt: number) => {
  const n = Math.round(Number(v));
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : dflt;
};
const str = (v: unknown, max: number) => (typeof v === 'string' ? v.slice(0, max) : '');

/** Commits writes in chunks below Firestore's 500-operation batch limit. */
async function commitChunked(db: Firestore, ops: Array<(b: WriteBatch) => void>) {
  for (let i = 0; i < ops.length; i += 400) {
    const batch = db.batch();
    ops.slice(i, i + 400).forEach((op) => op(batch));
    await batch.commit();
  }
}

// ---------------------------------------------------------------------------
// Enrollment
// ---------------------------------------------------------------------------

export interface EnrollRequest {
  code: string;
  publicKeyJwk: unknown;
  name?: string;
  platform?: string;
  version?: string;
  hostname?: string;
}

/**
 * Exchange a one-time code for an agent identity. The request must be signed by
 * the key it registers (proof of possession), so a stolen code alone with
 * someone else's public key can't be replayed.
 */
export async function enrollAgent(
  db: Firestore,
  body: EnrollRequest,
  rawBody: string,
  headers: { timestamp: string; nonce: string; signatureB64: string },
  nowMs = Date.now()
) {
  if (!isValidP256Jwk(body.publicKeyJwk)) throw new HttpError(400, 'publicKeyJwk must be a P-256 public JWK');
  const jwk = { kty: 'EC' as const, crv: 'P-256' as const, x: body.publicKeyJwk.x, y: body.publicKeyJwk.y };
  if (!verifyAgentSignature(jwk, 'POST', '/api/agent/v1/enroll', headers, rawBody, nowMs)) {
    throw new HttpError(401, 'Enrollment must be signed with the registered key');
  }
  const codeRef = db.collection('agent_enrollments').doc(hashEnrollmentCode(String(body.code || '')));

  const agentId = `agt_${crypto.randomBytes(12).toString('hex')}`;
  const result = await db.runTransaction(async (tx) => {
    const snap = await tx.get(codeRef);
    if (!snap.exists) throw new HttpError(401, 'Invalid enrollment code');
    const code = snap.data() as { orgId: string; siteId: string; expiresAtMs: number; usedAtMs: number; createdBy: string };
    if (code.usedAtMs) throw new HttpError(401, 'Enrollment code already used');
    if (code.expiresAtMs < nowMs) throw new HttpError(401, 'Enrollment code expired');
    const agent: Omit<Agent, 'id'> = {
      orgId: code.orgId,
      siteId: code.siteId,
      name: str(body.name, 80) || str(body.hostname, 80) || 'Agent',
      platform: str(body.platform, 40) || 'unknown',
      version: str(body.version, 40) || '0.0.0',
      hostname: str(body.hostname, 120),
      publicKeyJwk: jwk,
      keyId: keyIdFor(jwk),
      status: 'active',
      lastHeartbeatAtMs: nowMs,
      enrolledAtMs: nowMs,
      config: { ...DEFAULT_AGENT_CONFIG },
      health: { cpuPct: 0, memMb: 0, lastScanMs: 0, lastScanDurationMs: 0, queueDepth: 0 },
    };
    tx.set(db.collection('agents').doc(agentId), agent);
    tx.update(codeRef, { usedAtMs: nowMs, agentId });
    return { agent, createdBy: code.createdBy };
  });

  await audit(db, {
    orgId: result.agent.orgId,
    actor: agentId,
    action: 'agent.enroll',
    target: `sites/${result.agent.siteId}`,
    meta: { platform: result.agent.platform, version: result.agent.version, approvedBy: result.createdBy },
  });
  return { agentId, orgId: result.agent.orgId, siteId: result.agent.siteId, config: result.agent.config };
}

// ---------------------------------------------------------------------------
// Heartbeat + commands
// ---------------------------------------------------------------------------

export async function handleHeartbeat(db: Firestore, ctx: AgentContext, body: Record<string, unknown>, nowMs = Date.now()) {
  const h = (body.health ?? {}) as Record<string, unknown>;
  const wasDisconnected = ctx.agent.status === 'disconnected';
  const update: Record<string, unknown> = {
    lastHeartbeatAtMs: nowMs,
    version: str(body.version, 40) || ctx.agent.version,
    health: {
      cpuPct: clampInt(h.cpuPct, 0, 100, 0),
      memMb: clampInt(h.memMb, 0, 65_536, 0),
      lastScanMs: clampInt(h.lastScanMs, 0, 9e15, ctx.agent.health?.lastScanMs ?? 0),
      lastScanDurationMs: clampInt(h.lastScanDurationMs, 0, 3_600_000, 0),
      queueDepth: clampInt(h.queueDepth, 0, 100_000, 0),
    },
  };
  if (wasDisconnected) update.status = 'active';
  await db.collection('agents').doc(ctx.agent.id).update(update);

  if (wasDisconnected) {
    await resolveEvent(db, ctx.org.id, `agent_offline:${ctx.agent.id}`);
    await audit(db, { orgId: ctx.org.id, actor: ctx.agent.id, action: 'agent.reconnected', target: `agents/${ctx.agent.id}` });
  }

  const cmdSnap = await db
    .collection('agent_commands')
    .where('agentId', '==', ctx.agent.id)
    .where('status', '==', 'pending')
    .limit(20)
    .get();
  const commands = cmdSnap.docs.map((d) => ({ id: d.id, type: d.get('type') as AgentCommandType, args: d.get('args') ?? {} }));

  return {
    disabled: ctx.disabled,
    config: ctx.agent.config,
    authorizedCidrs: ctx.disabled ? [] : ctx.site.authorizedCidrs ?? [],
    commands,
    serverTimeMs: nowMs,
  };
}

export async function ackCommand(db: Firestore, ctx: AgentContext, commandId: string, body: Record<string, unknown>) {
  if (!/^cmd_[A-Za-z0-9_]{8,80}$/.test(commandId)) throw new HttpError(400, 'Invalid command id');
  const ref = db.collection('agent_commands').doc(commandId);
  const snap = await ref.get();
  if (!snap.exists || snap.get('agentId') !== ctx.agent.id) throw new HttpError(404, 'Command not found');
  const ok = body.ok !== false;
  await ref.update({ status: ok ? 'done' : 'failed', ackedAtMs: Date.now(), result: str(body.result, 300) });
  if (snap.get('type') === 'disconnect') {
    // The agent has deleted its key: revoke it so the old key can never be used again.
    await db.collection('agents').doc(ctx.agent.id).update({ status: 'revoked', pendingDisconnect: false });
    await audit(db, { orgId: ctx.org.id, actor: ctx.agent.id, action: 'agent.disconnected', target: `agents/${ctx.agent.id}` });
  }
  return { ok: true };
}

export async function issueCommand(
  db: Firestore,
  agent: Pick<Agent, 'id' | 'orgId'>,
  type: AgentCommandType,
  issuedBy: string,
  args: Record<string, unknown> = {}
) {
  const id = `cmd_${Date.now().toString(36)}_${crypto.randomBytes(6).toString('hex')}`;
  await db.collection('agent_commands').doc(id).set({
    orgId: agent.orgId,
    agentId: agent.id,
    type,
    args,
    status: 'pending',
    issuedBy,
    issuedAtMs: Date.now(),
    ackedAtMs: 0,
  });
  return id;
}

export function sanitizeConfig(input: Partial<AgentConfig>, current: AgentConfig): AgentConfig {
  return {
    scanIntervalSec: clampInt(input.scanIntervalSec, 60, 86_400, current.scanIntervalSec),
    heartbeatIntervalSec: clampInt(input.heartbeatIntervalSec, 30, 600, current.heartbeatIntervalSec),
    maxConcurrency: clampInt(input.maxConcurrency, 1, 64, current.maxConcurrency),
    portAllowlist: current.portAllowlist,
  };
}

// ---------------------------------------------------------------------------
// Discovery
// ---------------------------------------------------------------------------

export function deviceIdFor(siteId: string, identityKey: string) {
  return `dev_${sha256Hex(`${siteId}|${identityKey}`).slice(0, 24)}`;
}

export async function ingestDiscovery(db: Firestore, ctx: AgentContext, input: unknown, nowMs = Date.now()) {
  if (ctx.disabled) throw new HttpError(423, 'Scanning is disabled for this agent');
  const report = input as DiscoveryReport;
  const cidrCheck = validateScanCidr(String(report?.cidr || ''));
  if (!cidrCheck.ok) throw new HttpError(400, cidrCheck.reason);
  const cidr = cidrCheck.cidr;
  // Explicit scan authorisation: refuse data for ranges nobody approved.
  if (!(ctx.site.authorizedCidrs ?? []).includes(cidr)) throw new HttpError(403, `Range ${cidr} is not authorised for this site`);
  if (!Array.isArray(report.hosts)) throw new HttpError(400, 'hosts must be an array');

  const allowedPorts = new Set(ctx.agent.config?.portAllowlist ?? DEFAULT_AGENT_CONFIG.portAllowlist);
  const seenIps = new Set<string>();
  const hosts = report.hosts
    .slice(0, MAX_HOSTS_PER_REPORT)
    .filter((h) => h && typeof h.ip === 'string' && ipInCidr(h.ip, cidr) && !seenIps.has(h.ip) && seenIps.add(h.ip));

  const existingSnap = await db.collection('devices').where('siteId', '==', ctx.site.id).limit(4000).get();
  const byKey = new Map<string, Device>();
  const byIp = new Map<string, Device>();
  for (const d of existingSnap.docs) {
    const dev = { id: d.id, ...(d.data() as Omit<Device, 'id'>) };
    byKey.set(dev.identityKey, dev);
    if (dev.ip) byIp.set(dev.ip, dev);
  }

  const baselineDone = (ctx.site.baselineCompletedAtMs ?? 0) > 0;
  const ops: Array<(b: WriteBatch) => void> = [];
  const newDevices: Device[] = [];
  const touched = new Set<string>();
  let updated = 0;

  for (const h of hosts) {
    const mac = normalizeMac(h.mac);
    const hostname = str(h.hostname, 120).replace(/\.$/, '');
    const openPorts = (Array.isArray(h.openPorts) ? h.openPorts : []).filter((p) => allowedPorts.has(p)).slice(0, 32);
    const key = deviceIdentityKey(h.ip, mac);
    // A device first seen by IP that now reports a MAC keeps its record.
    let existing = byKey.get(key) ?? (mac ? byIp.get(h.ip) : undefined);
    if (existing && mac && existing.mac && existing.mac !== mac) existing = undefined; // different hardware on that IP
    const vendor = vendorFromLookup(mac, lookupVendor);
    const category = estimateCategory({ ip: h.ip, gatewayIp: ctx.site.gatewayIp ?? '', vendor: vendor.value, hostname, openPorts });
    const services = openPorts.map((port) => ({ port, proto: 'tcp' as const, name: PORT_NAMES[port] ?? `TCP ${port}` }));

    if (!existing) {
      const dev: Omit<Device, 'id'> = {
        orgId: ctx.org.id,
        siteId: ctx.site.id,
        identityKey: key,
        ip: h.ip,
        mac,
        macRandomized: mac ? isRandomizedMac(mac) : false,
        hostname,
        label: '',
        vendor,
        category,
        services,
        trust: 'unknown',
        notes: '',
        online: true,
        firstSeenAtMs: nowMs,
        lastSeenAtMs: nowMs,
        lastAgentId: ctx.agent.id,
      };
      const id = deviceIdFor(ctx.site.id, key);
      ops.push((b) => b.set(db.collection('devices').doc(id), dev));
      ops.push((b) => b.set(db.collection('device_events').doc(`dev_evt_${id}_${nowMs}`), { orgId: ctx.org.id, siteId: ctx.site.id, deviceId: id, type: 'joined', atMs: nowMs, before: '', after: h.ip }));
      newDevices.push({ id, ...dev });
      touched.add(id);
      continue;
    }

    touched.add(existing.id);
    const changes: Record<string, unknown> = {};
    const events: Array<{ type: string; before: string; after: string }> = [];
    if (existing.ip !== h.ip) {
      changes.ip = h.ip;
      events.push({ type: 'ip_changed', before: existing.ip, after: h.ip });
    }
    if (mac && !existing.mac) {
      changes.mac = mac;
      changes.identityKey = key;
      changes.macRandomized = isRandomizedMac(mac);
    }
    if (hostname && hostname !== existing.hostname) changes.hostname = hostname;
    if (vendor.value !== existing.vendor?.value) changes.vendor = vendor;
    if (category.value !== existing.category?.value || category.source !== existing.category?.source) changes.category = category;
    const before = (existing.services ?? []).map((s) => s.port).sort((a, b) => a - b).join(',');
    const after = openPorts.slice().sort((a, b) => a - b).join(',');
    if (before !== after) {
      changes.services = services;
      events.push({ type: 'services_changed', before, after });
    }
    if (!existing.online) changes.online = true;
    if (Object.keys(changes).length || nowMs - existing.lastSeenAtMs >= LAST_SEEN_WRITE_GRANULARITY_MS) {
      changes.lastSeenAtMs = nowMs;
      changes.lastAgentId = ctx.agent.id;
      ops.push((b) => b.update(db.collection('devices').doc(existing!.id), changes));
      updated++;
    }
    for (const e of events) {
      ops.push((b) =>
        b.set(db.collection('device_events').doc(`dev_evt_${existing!.id}_${nowMs}_${e.type}`), {
          orgId: ctx.org.id,
          siteId: ctx.site.id,
          deviceId: existing!.id,
          type: e.type,
          atMs: nowMs,
          before: e.before,
          after: e.after,
        })
      );
    }
  }

  // A complete sweep proves absence: devices in this range that didn't answer go offline.
  let wentOffline = 0;
  if (report.complete) {
    for (const d of byKey.values()) {
      if (d.online && !touched.has(d.id) && d.ip && ipInCidr(d.ip, cidr)) {
        ops.push((b) => b.update(db.collection('devices').doc(d.id), { online: false }));
        wentOffline++;
      }
    }
  }

  await commitChunked(db, ops);

  const scanDurationMs = clampInt(report.durationMs, 0, 3_600_000, 0);
  const siteUpdate: Record<string, unknown> = {};
  if (report.complete && !baselineDone) siteUpdate.baselineCompletedAtMs = nowMs;
  if (Object.keys(siteUpdate).length) await db.collection('sites').doc(ctx.site.id).update(siteUpdate);
  await db.collection('agents').doc(ctx.agent.id).update({ 'health.lastScanMs': nowMs, 'health.lastScanDurationMs': scanDurationMs });

  // New devices after the baseline are worth a look; the first scan is the baseline.
  let alerted = 0;
  if (baselineDone) {
    for (const dev of newDevices) {
      const who = dev.hostname || (dev.vendor.value !== 'Unknown' ? dev.vendor.value : '') || dev.ip;
      const { isNew } = await raiseEvent(db, {
        orgId: ctx.org.id,
        siteId: ctx.site.id,
        type: 'unknown_device',
        severity: 'medium',
        summary: `New device joined ${ctx.site.name}: ${who}`,
        evidence: `IP ${dev.ip}${dev.mac ? `, MAC ${dev.mac}${dev.macRandomized ? ' (private address)' : ''}` : ''}, vendor ${dev.vendor.value}, likely ${dev.category.value}`,
        dedupeKey: `unknown_device:${dev.id}`,
        deviceId: dev.id,
        agentId: ctx.agent.id,
        atMs: nowMs,
      });
      if (isNew) {
        alerted++;
        await notifyNetworkEvent(db, {
          orgId: ctx.org.id,
          event: 'unknown_device',
          severity: 'medium',
          title: `New device: ${who}`,
          siteName: ctx.site.name,
          detail: `${dev.ip}, ${dev.vendor.value}, likely ${dev.category.value}. Review it in Network → Devices.`,
          refId: dev.id,
        });
      }
    }
  }

  return { cidr, received: hosts.length, new: newDevices.length, updated, wentOffline, alerted, baseline: !baselineDone && report.complete };
}

// ---------------------------------------------------------------------------
// Network samples (connectivity, latency, loss)
// ---------------------------------------------------------------------------

export async function ingestNetworkReport(db: Firestore, ctx: AgentContext, input: unknown, nowMs = Date.now()) {
  const r = (input ?? {}) as Partial<NetworkReport>;
  const num = (v: unknown, lo: number, hi: number) => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : 0;
  };
  const hourStartMs = Math.floor(nowMs / 3_600_000) * 3_600_000;
  const ref = db.collection('network_samples').doc(`${ctx.site.id}_${hourStartMs}`);
  const snap = await ref.get();
  const prev = snap.exists ? snap.data()! : null;
  const latP50 = num(r.latencyP50Ms, 0, 60_000);
  const latP95 = num(r.latencyP95Ms, 0, 60_000);
  const loss = num(r.lossPct, 0, 100);
  await ref.set({
    orgId: ctx.org.id,
    siteId: ctx.site.id,
    hourStartMs,
    samples: (prev?.samples ?? 0) + 1,
    internetUpSamples: (prev?.internetUpSamples ?? 0) + (r.internetUp ? 1 : 0),
    latencyP50SumMs: Math.round((prev?.latencyP50SumMs ?? 0) + latP50),
    latencyP95MaxMs: Math.round(Math.max(prev?.latencyP95MaxMs ?? 0, latP95)),
    lossPctSum: Number(((prev?.lossPctSum ?? 0) + loss).toFixed(2)),
    onlineDevicesMax: Math.max(prev?.onlineDevicesMax ?? 0, 0),
    lastAtMs: nowMs,
  });

  // Facts about the network itself. Detected ranges are offered for authorisation,
  // never auto-authorised.
  const detected = (Array.isArray(r.detectedCidrs) ? r.detectedCidrs : [])
    .map((c) => validateScanCidr(String(c)))
    .filter((v): v is { ok: true; cidr: string } => v.ok)
    .map((v) => v.cidr)
    .slice(0, 8);
  const dns = (Array.isArray(r.dnsServers) ? r.dnsServers : []).map((s) => str(s, 64)).filter(Boolean).slice(0, 6);
  await db.collection('sites').doc(ctx.site.id).update({
    gatewayIp: str(r.gatewayIp, 64),
    gatewayMac: normalizeMac(r.gatewayMac),
    dnsServers: dns,
    detectedCidrs: Array.from(new Set([...(ctx.site.detectedCidrs ?? []), ...detected])).slice(0, 8),
  });
  return { ok: true, hourStartMs };
}

// ---------------------------------------------------------------------------
// Offline sweep (minute cron)
// ---------------------------------------------------------------------------

export async function sweepAgents(db: Firestore, nowMs = Date.now()) {
  const snap = await db.collection('agents').where('status', '==', 'active').limit(500).get();
  let markedOffline = 0;
  for (const d of snap.docs) {
    const agent = { id: d.id, ...(d.data() as Omit<Agent, 'id'>) };
    if (!isAgentOffline(agent.lastHeartbeatAtMs, agent.config?.heartbeatIntervalSec ?? 60, nowMs)) continue;
    await d.ref.update({ status: 'disconnected' });
    markedOffline++;
    const siteSnap = await db.collection('sites').doc(agent.siteId).get();
    const siteName = String(siteSnap.get('name') || 'your network');
    const minutes = Math.round((nowMs - agent.lastHeartbeatAtMs) / 60_000);
    const { isNew } = await raiseEvent(db, {
      orgId: agent.orgId,
      siteId: agent.siteId,
      type: 'agent_offline',
      severity: 'medium',
      summary: `Agent "${agent.name}" stopped reporting`,
      evidence: `Last heartbeat ${minutes} min ago (${new Date(agent.lastHeartbeatAtMs).toISOString()})`,
      dedupeKey: `agent_offline:${agent.id}`,
      deviceId: '',
      agentId: agent.id,
      atMs: nowMs,
    });
    if (isNew) {
      await notifyNetworkEvent(db, {
        orgId: agent.orgId,
        event: 'agent_offline',
        severity: 'medium',
        title: `Agent offline: ${agent.name}`,
        siteName,
        detail: `No heartbeat for ${minutes} minutes. The Mac may be asleep, off, or offline.`,
        refId: agent.id,
      });
    }
  }
  // Expired replay-protection nonces.
  const old = await db.collection('agent_nonces').where('expiresAtMs', '<', nowMs).limit(400).get();
  if (!old.empty) {
    const batch = db.batch();
    old.docs.forEach((n) => batch.delete(n.ref));
    await batch.commit();
  }
  return { checked: snap.size, markedOffline, noncesDeleted: old.size };
}

/**
 * Retention for network data (daily cron): device history and hourly samples
 * 90 days, finished commands 30 days, audit log 365 days. Batches of 400 per run.
 */
export async function pruneNetworkData(db: Firestore, nowMs = Date.now()) {
  const day = 86_400_000;
  const plan: Array<[string, string, number]> = [
    ['device_events', 'atMs', nowMs - 90 * day],
    ['network_samples', 'hourStartMs', nowMs - 90 * day],
    ['agent_commands', 'issuedAtMs', nowMs - 30 * day],
    ['audit_logs', 'atMs', nowMs - 365 * day],
  ];
  const deleted: Record<string, number> = {};
  for (const [coll, field, cutoff] of plan) {
    const snap = await db.collection(coll).where(field, '<', cutoff).limit(400).get();
    if (!snap.empty) {
      const batch = db.batch();
      snap.docs.forEach((d) => batch.delete(d.ref));
      await batch.commit();
    }
    deleted[coll] = snap.size;
  }
  return deleted;
}

export function siteSummary(site: Site) {
  return { id: site.id, name: site.name, authorizedCidrs: site.authorizedCidrs };
}
