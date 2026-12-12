// Authenticates requests from local agents. Each agent owns a P-256 key pair; the
// server stores only the public key. Every request is signed (ES256) over
// method, path, timestamp, nonce and body hash, and each nonce is single-use.

import crypto from 'node:crypto';
import type { Firestore } from 'firebase-admin/firestore';
import { AGENT_SIGNATURE_MAX_SKEW_MS, canonicalAgentRequest } from '@/lib/network/core';
import type { Agent, Org, Site } from '@/lib/network/types';
import { HttpError, sha256Hex } from '@/lib/server/network/store';

export interface SignedHeaders {
  agentId: string;
  timestamp: string;
  nonce: string;
  signatureB64: string;
}

export function readSignedHeaders(headers: Headers): SignedHeaders {
  return {
    agentId: (headers.get('x-pg-agent') || '').trim(),
    timestamp: (headers.get('x-pg-timestamp') || '').trim(),
    nonce: (headers.get('x-pg-nonce') || '').trim(),
    signatureB64: (headers.get('x-pg-signature') || '').trim(),
  };
}

export function isValidP256Jwk(jwk: unknown): jwk is Agent['publicKeyJwk'] {
  if (!jwk || typeof jwk !== 'object') return false;
  const j = jwk as Record<string, unknown>;
  if (j.kty !== 'EC' || j.crv !== 'P-256' || typeof j.x !== 'string' || typeof j.y !== 'string') return false;
  try {
    crypto.createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: j.x, y: j.y }, format: 'jwk' });
    return true;
  } catch {
    return false;
  }
}

export function keyIdFor(jwk: Agent['publicKeyJwk']): string {
  // RFC 7638 thumbprint (members in lexicographic order).
  const canonical = JSON.stringify({ crv: jwk.crv, kty: jwk.kty, x: jwk.x, y: jwk.y });
  return crypto.createHash('sha256').update(canonical).digest('base64url');
}

/** Verifies an ES256 (DER-encoded) signature over the canonical request string. */
export function verifyAgentSignature(
  jwk: Agent['publicKeyJwk'],
  method: string,
  path: string,
  h: Pick<SignedHeaders, 'timestamp' | 'nonce' | 'signatureB64'>,
  rawBody: string,
  nowMs = Date.now()
): boolean {
  const ts = Number(h.timestamp);
  if (!Number.isFinite(ts) || Math.abs(nowMs - ts) > AGENT_SIGNATURE_MAX_SKEW_MS) return false;
  if (!/^[A-Za-z0-9_-]{16,64}$/.test(h.nonce)) return false;
  let sig: Buffer;
  try {
    sig = Buffer.from(h.signatureB64, 'base64');
  } catch {
    return false;
  }
  if (sig.length < 8 || sig.length > 80) return false;
  const message = canonicalAgentRequest(method, path, h.timestamp, h.nonce, sha256Hex(rawBody));
  try {
    const key = crypto.createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: jwk.x, y: jwk.y }, format: 'jwk' });
    return crypto.verify('sha256', Buffer.from(message), { key, dsaEncoding: 'der' }, sig);
  } catch {
    return false;
  }
}

export interface AgentContext {
  agent: Agent;
  site: Site;
  org: Org;
  /** Emergency stop: org flag, site flag, or this agent disabled. */
  disabled: boolean;
}

/**
 * Full check for an agent request: signature, freshness, single-use nonce,
 * agent not revoked. Throws HttpError with a safe message on failure.
 */
export async function authenticateAgent(
  db: Firestore,
  method: string,
  path: string,
  headers: Headers,
  rawBody: string,
  nowMs = Date.now()
): Promise<AgentContext> {
  const h = readSignedHeaders(headers);
  if (!/^agt_[A-Za-z0-9_]{8,80}$/.test(h.agentId)) throw new HttpError(401, 'Unknown agent');
  const agentSnap = await db.collection('agents').doc(h.agentId).get();
  if (!agentSnap.exists) throw new HttpError(401, 'Unknown agent');
  const agent = { id: agentSnap.id, ...(agentSnap.data() as Omit<Agent, 'id'>) };
  if (agent.status === 'revoked') throw new HttpError(401, 'Agent revoked');
  if (!verifyAgentSignature(agent.publicKeyJwk, method, path, h, rawBody, nowMs)) {
    throw new HttpError(401, 'Invalid or expired signature');
  }
  // Replay protection: create() fails if this nonce was already used.
  try {
    await db
      .collection('agent_nonces')
      .doc(`${agent.id}_${h.nonce}`)
      .create({ agentId: agent.id, expiresAtMs: nowMs + 5 * 60_000 });
  } catch {
    throw new HttpError(401, 'Replayed request');
  }

  const [siteSnap, orgSnap] = await Promise.all([
    db.collection('sites').doc(agent.siteId).get(),
    db.collection('orgs').doc(agent.orgId).get(),
  ]);
  if (!siteSnap.exists || !orgSnap.exists) throw new HttpError(401, 'Agent site no longer exists');
  const site = { id: siteSnap.id, ...(siteSnap.data() as Omit<Site, 'id'>) };
  const org = { id: orgSnap.id, ...(orgSnap.data() as Omit<Org, 'id'>) };
  const disabled = Boolean(org.emergencyDisabled || site.emergencyDisabled || agent.status === 'disabled');
  return { agent, site, org, disabled };
}

/** One-time enrollment codes: 10 characters, no look-alikes, shown once, stored hashed. */
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

export function generateEnrollmentCode(): string {
  const bytes = crypto.randomBytes(10);
  const chars = Array.from(bytes, (b) => CODE_ALPHABET[b % CODE_ALPHABET.length]).join('');
  return `${chars.slice(0, 5)}-${chars.slice(5)}`;
}

export function hashEnrollmentCode(code: string): string {
  return sha256Hex(`pg-enroll:${code.trim().toUpperCase().replace(/[^A-Z0-9]/g, '')}`);
}
