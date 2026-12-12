// Console (dashboard) operations on network data. Every function assumes the
// caller already passed auth + role checks (lib/server/network/http.ts) and is
// scoped to that caller's org. Every change is written to the audit log.

import type { Firestore } from 'firebase-admin/firestore';
import { validateScanCidr } from '@/lib/network/core';
import type { Agent, AgentConfig, DeviceTrust, NetEventStatus, OrgRole, Site, SiteType } from '@/lib/network/types';
import { generateEnrollmentCode, hashEnrollmentCode } from '@/lib/server/network/agent-auth';
import { issueCommand, sanitizeConfig } from '@/lib/server/network/agent-service';
import { audit, HttpError, loadSiteForOrg, newId, ROLE_RANK } from '@/lib/server/network/store';

const SITE_TYPES: SiteType[] = ['home', 'office', 'church', 'datacenter', 'vps', 'branch'];
const TRUST: DeviceTrust[] = ['trusted', 'unknown', 'guest', 'investigating'];
const ENROLLMENT_TTL_MS = 15 * 60_000;
const MAX_SITES = 20;

const text = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

export interface Actor {
  db: Firestore;
  uid: string;
  orgId: string;
  role: OrgRole;
}

function need(actor: Actor, min: OrgRole) {
  if (ROLE_RANK[actor.role] < ROLE_RANK[min]) throw new HttpError(403, 'Not allowed for your role');
}

// ---- Sites -------------------------------------------------------------------

export async function createSite(a: Actor, body: Record<string, unknown>) {
  need(a, 'admin');
  const name = text(body.name, 80);
  if (!name) throw new HttpError(400, 'Give the network a name, e.g. Home');
  const type = SITE_TYPES.includes(body.type as SiteType) ? (body.type as SiteType) : 'home';
  const existing = await a.db.collection('sites').where('orgId', '==', a.orgId).limit(MAX_SITES + 1).get();
  if (existing.size >= MAX_SITES) throw new HttpError(400, `Limit of ${MAX_SITES} networks reached`);
  const id = newId('site');
  const site: Omit<Site, 'id'> = {
    orgId: a.orgId,
    name,
    type,
    emergencyDisabled: false,
    authorizedCidrs: [],
    detectedCidrs: [],
    baselineCompletedAtMs: 0,
    gatewayIp: '',
    gatewayMac: '',
    dnsServers: [],
    createdAtMs: Date.now(),
    createdBy: a.uid,
  };
  await a.db.collection('sites').doc(id).set(site);
  await audit(a.db, { orgId: a.orgId, actor: a.uid, action: 'site.create', target: `sites/${id}`, meta: { name, type } });
  return { id, ...site };
}

export async function updateSite(a: Actor, siteId: string, body: Record<string, unknown>) {
  const site = await loadSiteForOrg(a.db, siteId, a.orgId);
  const ref = a.db.collection('sites').doc(site.id);
  const action = String(body.action || '');

  if (action === 'authorize' || action === 'unauthorize') {
    need(a, 'admin');
    if (body.confirm !== true && action === 'authorize') {
      throw new HttpError(400, 'Confirm that you own or administer this network');
    }
    const v = validateScanCidr(String(body.cidr || ''));
    if (!v.ok) throw new HttpError(400, v.reason);
    const next =
      action === 'authorize'
        ? Array.from(new Set([...(site.authorizedCidrs ?? []), v.cidr])).slice(0, 8)
        : (site.authorizedCidrs ?? []).filter((c) => c !== v.cidr);
    await ref.update({ authorizedCidrs: next });
    await audit(a.db, { orgId: a.orgId, actor: a.uid, action: `site.scan_${action}`, target: `sites/${site.id}`, meta: { cidr: v.cidr } });
    return { ok: true, authorizedCidrs: next };
  }
  if (action === 'emergency') {
    need(a, 'analyst'); // stopping must never be blocked by role friction
    const disabled = body.disabled === true;
    await ref.update({ emergencyDisabled: disabled });
    await audit(a.db, { orgId: a.orgId, actor: a.uid, action: disabled ? 'site.emergency_disable' : 'site.emergency_enable', target: `sites/${site.id}` });
    return { ok: true, emergencyDisabled: disabled };
  }
  if (action === 'rename') {
    need(a, 'admin');
    const name = text(body.name, 80);
    if (!name) throw new HttpError(400, 'Name required');
    await ref.update({ name });
    await audit(a.db, { orgId: a.orgId, actor: a.uid, action: 'site.rename', target: `sites/${site.id}`, meta: { name } });
    return { ok: true };
  }
  throw new HttpError(400, 'Unknown action');
}

export async function setOrgEmergency(a: Actor, disabled: boolean) {
  need(a, 'analyst');
  await a.db.collection('orgs').doc(a.orgId).update({ emergencyDisabled: disabled });
  await audit(a.db, { orgId: a.orgId, actor: a.uid, action: disabled ? 'org.emergency_disable' : 'org.emergency_enable', target: `orgs/${a.orgId}` });
  return { ok: true, emergencyDisabled: disabled };
}

// ---- Enrollment ---------------------------------------------------------------

/** Returns the code ONCE. Only its hash is stored. */
export async function createEnrollmentCode(a: Actor, body: Record<string, unknown>) {
  need(a, 'admin');
  const site = await loadSiteForOrg(a.db, text(body.siteId, 80), a.orgId);
  const code = generateEnrollmentCode();
  const expiresAtMs = Date.now() + ENROLLMENT_TTL_MS;
  await a.db.collection('agent_enrollments').doc(hashEnrollmentCode(code)).set({
    orgId: a.orgId,
    siteId: site.id,
    createdBy: a.uid,
    createdAtMs: Date.now(),
    expiresAtMs,
    usedAtMs: 0,
  });
  await audit(a.db, { orgId: a.orgId, actor: a.uid, action: 'agent.enrollment_code', target: `sites/${site.id}` });
  return { code, expiresAtMs, siteId: site.id };
}

// ---- Agents -------------------------------------------------------------------

async function loadAgent(a: Actor, agentId: string): Promise<Agent> {
  if (!/^agt_[A-Za-z0-9_]{8,80}$/.test(agentId)) throw new HttpError(400, 'Invalid agent id');
  const snap = await a.db.collection('agents').doc(agentId).get();
  if (!snap.exists || snap.get('orgId') !== a.orgId) throw new HttpError(404, 'Agent not found');
  return { id: snap.id, ...(snap.data() as Omit<Agent, 'id'>) };
}

export async function agentAction(a: Actor, agentId: string, body: Record<string, unknown>) {
  const agent = await loadAgent(a, agentId);
  const ref = a.db.collection('agents').doc(agent.id);
  const action = String(body.action || '');
  const log = (act: string, meta?: Record<string, string | number | boolean>) =>
    audit(a.db, { orgId: a.orgId, actor: a.uid, action: `agent.${act}`, target: `agents/${agent.id}`, meta });

  switch (action) {
    case 'scan_now':
      need(a, 'analyst');
      if (agent.status !== 'active') throw new HttpError(409, 'Agent is not active');
      await issueCommand(a.db, agent, 'scan_now', a.uid);
      await log('scan_now');
      return { ok: true };
    case 'disable':
      need(a, 'analyst');
      await ref.update({ status: 'disabled' });
      await issueCommand(a.db, agent, 'disable', a.uid);
      await log('disable');
      return { ok: true };
    case 'enable':
      need(a, 'admin');
      if (agent.status !== 'disabled') throw new HttpError(409, 'Agent is not disabled');
      await ref.update({ status: 'active' });
      await issueCommand(a.db, agent, 'enable', a.uid);
      await log('enable');
      return { ok: true };
    case 'disconnect':
      // The agent deletes its key on its next heartbeat; the key is revoked when it
      // acknowledges. Use "revoke" to cut it off immediately instead.
      need(a, 'admin');
      if (agent.status === 'revoked') throw new HttpError(409, 'Agent already revoked');
      await issueCommand(a.db, agent, 'disconnect', a.uid);
      await ref.update({ pendingDisconnect: true });
      await log('disconnect');
      return { ok: true };
    case 'revoke':
      need(a, 'admin');
      await ref.update({ status: 'revoked' });
      await log('revoke');
      return { ok: true };
    case 'rename': {
      need(a, 'admin');
      const name = text(body.name, 80);
      if (!name) throw new HttpError(400, 'Name required');
      await ref.update({ name });
      await log('rename', { name });
      return { ok: true };
    }
    case 'configure': {
      need(a, 'admin');
      const config: AgentConfig = sanitizeConfig((body.config ?? {}) as Partial<AgentConfig>, agent.config);
      await ref.update({ config });
      await issueCommand(a.db, agent, 'update_config', a.uid, { config });
      await log('configure', { scanIntervalSec: config.scanIntervalSec });
      return { ok: true, config };
    }
    default:
      throw new HttpError(400, 'Unknown action');
  }
}

// ---- Devices and events ---------------------------------------------------------

export async function updateDevice(a: Actor, deviceId: string, body: Record<string, unknown>) {
  need(a, 'analyst');
  if (!/^dev_[a-f0-9]{24}$/.test(deviceId)) throw new HttpError(400, 'Invalid device id');
  const ref = a.db.collection('devices').doc(deviceId);
  const snap = await ref.get();
  if (!snap.exists || snap.get('orgId') !== a.orgId) throw new HttpError(404, 'Device not found');
  const update: Record<string, unknown> = {};
  if (body.trust !== undefined) {
    if (!TRUST.includes(body.trust as DeviceTrust)) throw new HttpError(400, 'Invalid trust label');
    update.trust = body.trust;
  }
  if (body.label !== undefined) update.label = text(body.label, 80);
  if (body.notes !== undefined) update.notes = text(body.notes, 500);
  if (!Object.keys(update).length) throw new HttpError(400, 'Nothing to update');
  await ref.update(update);
  await audit(a.db, {
    orgId: a.orgId,
    actor: a.uid,
    action: 'device.update',
    target: `devices/${deviceId}`,
    meta: Object.fromEntries(Object.entries(update).filter(([k]) => k !== 'notes').map(([k, v]) => [k, String(v)])),
  });
  // Labelling a device as known closes its "new device" event.
  if (update.trust && update.trust !== 'unknown' && update.trust !== 'investigating') {
    const evts = await a.db.collection('security_events').where('deviceId', '==', deviceId).limit(10).get();
    await Promise.all(evts.docs.filter((d) => d.get('status') === 'open').map((d) => d.ref.update({ status: 'resolved' })));
  }
  return { ok: true };
}

export async function updateEvent(a: Actor, eventId: string, body: Record<string, unknown>) {
  need(a, 'analyst');
  if (!/^evt_[a-f0-9]{24}$/.test(eventId)) throw new HttpError(400, 'Invalid event id');
  const ref = a.db.collection('security_events').doc(eventId);
  const snap = await ref.get();
  if (!snap.exists || snap.get('orgId') !== a.orgId) throw new HttpError(404, 'Event not found');
  const map: Record<string, NetEventStatus> = { acknowledge: 'acknowledged', dismiss: 'dismissed', resolve: 'resolved', reopen: 'open' };
  const status = map[String(body.action || '')];
  if (!status) throw new HttpError(400, 'Unknown action');
  await ref.update({ status, statusBy: a.uid, statusAtMs: Date.now() });
  await audit(a.db, { orgId: a.orgId, actor: a.uid, action: `event.${status}`, target: `security_events/${eventId}` });
  return { ok: true, status };
}
