import { NextRequest } from 'next/server';
import dns from 'node:dns/promises';
import net from 'node:net';
import firebaseConfig from '../firebase-applet-config.json';
import { isEmailAllowed } from '@/lib/server/allowlist';

export interface VerifiedUser {
  uid: string;
  email: string;
  emailVerified: boolean;
}

/**
 * Verifies the Firebase ID token. With `enforceAllowlist` (default) users outside
 * ALLOWED_EMAILS are rejected too; pass false to learn *who* is calling first.
 */
export async function verifyBearerAuth(
  req: NextRequest,
  opts: { enforceAllowlist?: boolean } = {}
): Promise<VerifiedUser | null> {
  const authHeader = req.headers.get('authorization');
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return null;
  }
  const idToken = authHeader.slice('Bearer '.length).trim();
  if (!idToken || idToken.length > 4096) {
    return null;
  }

  try {
    const res = await fetch(
      `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(firebaseConfig.apiKey)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ idToken }),
        cache: 'no-store',
      }
    );
    if (!res.ok) return null;
    const data = (await res.json()) as {
      users?: Array<{ localId?: string; email?: string; emailVerified?: boolean }>;
    };
    const user = data.users?.[0];
    if (!user?.localId || !user.emailVerified) {
      return null;
    }
    if (opts.enforceAllowlist !== false && !isEmailAllowed(user.email)) {
      return null;
    }
    return {
      uid: user.localId,
      email: user.email || '',
      emailVerified: Boolean(user.emailVerified),
    };
  } catch {
    return null;
  }
}

function isPrivateOrBlockedIp(ip: string): boolean {
  const clean = ip.replace(/^\[|\]$/g, '').toLowerCase();
  if (net.isIPv4(clean)) {
    const parts = clean.split('.').map(Number);
    const [a, b] = parts;
    if (a === 0) return true;
    if (a === 10) return true;
    if (a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a >= 224) return true;
    return false;
  }
  if (net.isIPv6(clean)) {
    if (clean === '::1' || clean === '::') return true;
    if (clean.startsWith('fc') || clean.startsWith('fd')) return true;
    if (clean.startsWith('fe80:')) return true;
    if (clean.startsWith('::ffff:')) {
      return isPrivateOrBlockedIp(clean.slice('::ffff:'.length));
    }
    return false;
  }
  return true;
}

export async function validateOutboundUrl(
  rawUrl: string,
  allowedHosts?: string[]
): Promise<{ ok: true; url: URL } | { ok: false; reason: string }> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return { ok: false, reason: 'Invalid URL format' };
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return { ok: false, reason: 'Only HTTP and HTTPS protocols are allowed' };
  }

  const hostname = parsed.hostname.toLowerCase();
  if (
    !hostname ||
    hostname === 'localhost' ||
    hostname.endsWith('.localhost') ||
    hostname.endsWith('.local') ||
    hostname === 'metadata.google.internal' ||
    hostname === 'metadata'
  ) {
    return { ok: false, reason: 'Local and internal metadata hostnames are blocked' };
  }

  if (allowedHosts && allowedHosts.length > 0 && !allowedHosts.includes(hostname)) {
    return { ok: false, reason: `Host ${hostname} is not in the expected provider allowlist` };
  }

  if (net.isIP(hostname.replace(/^\[|\]$/g, ''))) {
    if (isPrivateOrBlockedIp(hostname)) {
      return { ok: false, reason: 'Private or loopback IP addresses are blocked' };
    }
    return { ok: true, url: parsed };
  }

  try {
    const records = await dns.lookup(hostname, { all: true });
    if (!records.length) {
      return { ok: false, reason: 'Hostname could not be resolved' };
    }
    for (const rec of records) {
      if (isPrivateOrBlockedIp(rec.address)) {
        return { ok: false, reason: 'Resolved IP belongs to a restricted private network' };
      }
    }
  } catch {
    // Allow DNS failure to surface as an unreachable check result if caller is probing uptime,
    // except when an explicit host allowlist was required.
    if (allowedHosts && allowedHosts.length > 0) {
      return { ok: false, reason: 'Could not resolve integration host' };
    }
  }

  return { ok: true, url: parsed };
}
