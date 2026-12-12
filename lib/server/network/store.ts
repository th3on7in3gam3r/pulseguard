// Network Intelligence server helpers: feature flag, personal orgs, roles, audit
// log, security events and alert delivery. Admin SDK only (bypasses rules).

import crypto from 'node:crypto';
import { FieldValue, type Firestore } from 'firebase-admin/firestore';
import { deliverToChannels } from '@/lib/server/alert-delivery';
import type { Integration } from '@/lib/types';
import type { NetEventSeverity, Org, OrgRole, SecurityEvent, Site } from '@/lib/network/types';

export function isNetworkEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return (env.NETWORK_INTELLIGENCE_ENABLED || '').trim().toLowerCase() === 'true';
}

export const ROLE_RANK: Record<OrgRole, number> = { viewer: 0, analyst: 1, admin: 2, owner: 3 };

export class HttpError extends Error {
  constructor(
    public status: number,
    message: string
  ) {
    super(message);
  }
}

export function sha256Hex(input: string | Buffer): string {
  return crypto.createHash('sha256').update(input).digest('hex');
}

export function newId(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}_${crypto.randomBytes(8).toString('hex')}`;
}

/**
 * Every user owns a personal org whose id is their uid, so existing uptime data
 * (keyed by ownerId) never needs migrating.
 */
export async function ensurePersonalOrg(db: Firestore, uid: string, email: string): Promise<Org> {
  const ref = db.collection('orgs').doc(uid);
  const snap = await ref.get();
  if (snap.exists) return { id: uid, ...(snap.data() as Omit<Org, 'id'>) };
  const org: Omit<Org, 'id'> = {
    name: email ? `${email.split('@')[0]}'s networks` : 'My networks',
    kind: 'personal',
    ownerUid: uid,
    emergencyDisabled: false,
    retentionDays: 90,
    createdAtMs: Date.now(),
  };
  await ref.set(org);
  await ref.collection('members').doc(uid).set({ role: 'owner', addedBy: uid, addedAtMs: Date.now() });
  await audit(db, { orgId: uid, actor: uid, action: 'org.create', target: `orgs/${uid}` });
  return { id: uid, ...org };
}

export async function requireRole(db: Firestore, orgId: string, uid: string, min: OrgRole): Promise<OrgRole> {
  const snap = await db.collection('orgs').doc(orgId).collection('members').doc(uid).get();
  const role = (snap.exists ? snap.get('role') : null) as OrgRole | null;
  if (!role || ROLE_RANK[role] < ROLE_RANK[min]) throw new HttpError(403, 'Not allowed for your role');
  return role;
}

export async function loadSiteForOrg(db: Firestore, siteId: string, orgId: string): Promise<Site> {
  if (!/^[A-Za-z0-9_-]{1,80}$/.test(siteId)) throw new HttpError(400, 'Invalid site id');
  const snap = await db.collection('sites').doc(siteId).get();
  if (!snap.exists || snap.get('orgId') !== orgId) throw new HttpError(404, 'Site not found');
  return { id: snap.id, ...(snap.data() as Omit<Site, 'id'>) };
}

/** Append-only audit trail. Never pass secrets or credential values in `meta`. */
export async function audit(
  db: Firestore,
  entry: { orgId: string; actor: string; action: string; target: string; meta?: Record<string, string | number | boolean> }
) {
  try {
    await db.collection('audit_logs').doc(newId('aud')).set({
      orgId: entry.orgId,
      actor: entry.actor.slice(0, 128),
      action: entry.action.slice(0, 64),
      target: entry.target.slice(0, 200),
      meta: entry.meta ?? {},
      atMs: Date.now(),
    });
  } catch (err) {
    console.error('[network] audit write failed', err);
  }
}

/**
 * Raise (or bump) a security event. The same dedupeKey while the event is open
 * increments its count instead of creating a new one — and returns isNew=false
 * so callers don't alert twice.
 */
export async function raiseEvent(
  db: Firestore,
  e: Omit<SecurityEvent, 'id' | 'firstAtMs' | 'lastAtMs' | 'count' | 'status'> & { atMs: number }
): Promise<{ id: string; isNew: boolean }> {
  const id = `evt_${sha256Hex(`${e.orgId}|${e.dedupeKey}`).slice(0, 24)}`;
  const ref = db.collection('security_events').doc(id);
  const snap = await ref.get();
  if (snap.exists && (snap.get('status') === 'open' || snap.get('status') === 'acknowledged')) {
    await ref.update({ lastAtMs: e.atMs, count: FieldValue.increment(1), evidence: e.evidence.slice(0, 500) });
    return { id, isNew: false };
  }
  const { atMs, ...rest } = e;
  await ref.set({
    ...rest,
    summary: rest.summary.slice(0, 200),
    evidence: rest.evidence.slice(0, 500),
    firstAtMs: atMs,
    lastAtMs: atMs,
    count: 1,
    status: 'open',
  });
  return { id, isNew: true };
}

export async function resolveEvent(db: Firestore, orgId: string, dedupeKey: string) {
  const id = `evt_${sha256Hex(`${orgId}|${dedupeKey}`).slice(0, 24)}`;
  const ref = db.collection('security_events').doc(id);
  const snap = await ref.get();
  if (snap.exists && snap.get('status') !== 'resolved') await ref.update({ status: 'resolved', lastAtMs: Date.now() });
}

const SEVERITY_LABEL: Record<NetEventSeverity, string> = {
  critical: 'Critical',
  high: 'High',
  medium: 'Medium',
  low: 'Low',
  info: 'Info',
};

/**
 * Sends a network alert through the user's existing channels (SMS, Slack,
 * PagerDuty, webhooks) that subscribed to this event, and logs each delivery.
 */
export async function notifyNetworkEvent(
  db: Firestore,
  params: {
    orgId: string;
    event: 'unknown_device' | 'agent_offline';
    severity: NetEventSeverity;
    title: string;
    siteName: string;
    detail: string;
    refId: string;
  }
) {
  // Personal org: the owner's integrations. (Shared orgs: Phase 7.)
  const intSnap = await db.collection('integrations').where('ownerId', '==', params.orgId).limit(50).get();
  const channels = intSnap.docs
    .map((d) => ({ id: d.id, ...(d.data() as Omit<Integration, 'id'>) }))
    .filter((i) => i.enabled && Array.isArray(i.events) && (i.events as string[]).includes(params.event));
  if (!channels.length) return 'No channels subscribed';

  const results = await deliverToChannels(
    {
      event: params.event,
      monitorId: params.refId,
      monitorName: params.title,
      monitorUrl: params.siteName,
      httpCode: 0,
      latencyMs: 0,
      cause: `${SEVERITY_LABEL[params.severity]}: ${params.detail}`,
      incidentId: '',
    },
    channels.map((c) => ({ id: c.id, type: c.type, name: c.name, target: c.target, secretHeader: c.secretHeader }))
  );
  const batch = db.batch();
  for (const r of results) {
    batch.set(db.collection('alert_logs').doc(newId('log')), {
      ownerId: params.orgId,
      incidentId: '',
      monitorId: params.refId.slice(0, 128),
      monitorName: params.title.slice(0, 100) || 'Network',
      channelType: r.channelType,
      channelName: (r.channelName || r.channelType).slice(0, 100),
      event: params.event,
      deliveryStatus: r.deliveryStatus,
      detail: r.detail.slice(0, 500),
      dispatchedAtMs: Math.round(r.dispatchedAtMs),
      createdAt: FieldValue.serverTimestamp(),
    });
  }
  await batch.commit().catch((err) => console.error('[network] alert log write failed', err));
  return results.map((r) => `${r.channelType.toUpperCase()} (${r.deliveryStatus})`).join(', ');
}
