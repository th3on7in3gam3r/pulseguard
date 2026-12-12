// Shared wrappers for Network Intelligence routes: feature flag, body limits,
// agent signatures / user auth + role, and uniform error responses.

import { NextRequest, NextResponse } from 'next/server';
import { adminDb, isAdminConfigured } from '@/lib/server/firebase-admin';
import { verifyBearerAuth } from '@/lib/server-auth';
import { authenticateAgent, readSignedHeaders, type AgentContext } from '@/lib/server/network/agent-auth';
import { ensurePersonalOrg, HttpError, isNetworkEnabled, requireRole } from '@/lib/server/network/store';
import type { Org, OrgRole } from '@/lib/network/types';
import type { Firestore } from 'firebase-admin/firestore';

const MAX_AGENT_BODY_BYTES = 512 * 1024;
const MAX_CONSOLE_BODY_BYTES = 16 * 1024;

function fail(err: unknown) {
  if (err instanceof HttpError) return NextResponse.json({ error: err.message }, { status: err.status });
  // Misconfigured credentials: say so (the message never contains the secret).
  if (err instanceof Error && err.message.startsWith('FIREBASE_SERVICE_ACCOUNT')) {
    console.error('[network] server not configured:', err.message);
    return NextResponse.json({ error: `Server not configured: ${err.message}` }, { status: 503 });
  }
  console.error('[network] unhandled error', err);
  return NextResponse.json({ error: 'Internal error' }, { status: 500 });
}

function gate(): NextResponse | null {
  if (!isNetworkEnabled()) return NextResponse.json({ error: 'Network Intelligence is not enabled' }, { status: 503 });
  if (!isAdminConfigured()) return NextResponse.json({ error: 'Server not configured (FIREBASE_SERVICE_ACCOUNT)' }, { status: 503 });
  return null;
}

async function readBody(req: NextRequest, max: number): Promise<{ raw: string; json: Record<string, unknown> }> {
  const raw = await req.text();
  if (Buffer.byteLength(raw) > max) throw new HttpError(413, 'Request body too large');
  if (!raw) return { raw, json: {} };
  try {
    const json = JSON.parse(raw);
    if (!json || typeof json !== 'object' || Array.isArray(json)) throw new Error();
    return { raw, json };
  } catch {
    throw new HttpError(400, 'Body must be a JSON object');
  }
}

/** Unauthenticated agent route (only /enroll): the handler verifies proof of possession itself. */
export function enrollRoute(
  handler: (db: Firestore, body: Record<string, unknown>, raw: string, headers: ReturnType<typeof readSignedHeaders>) => Promise<unknown>
) {
  return async (req: NextRequest) => {
    const g = gate();
    if (g) return g;
    try {
      const { raw, json } = await readBody(req, 8 * 1024);
      return NextResponse.json(await handler(adminDb(), json, raw, readSignedHeaders(req.headers)));
    } catch (err) {
      return fail(err);
    }
  };
}

/** Signed agent route. `path` must be the exact path the agent signed. */
export function agentRoute(
  handler: (db: Firestore, ctx: AgentContext, body: Record<string, unknown>, req: NextRequest) => Promise<unknown>
) {
  return async (req: NextRequest) => {
    const g = gate();
    if (g) return g;
    try {
      const { raw, json } = await readBody(req, MAX_AGENT_BODY_BYTES);
      const db = adminDb();
      const ctx = await authenticateAgent(db, req.method, req.nextUrl.pathname, req.headers, raw);
      return NextResponse.json(await handler(db, ctx, json, req));
    } catch (err) {
      return fail(err);
    }
  };
}

export interface ConsoleContext {
  db: Firestore;
  uid: string;
  email: string;
  org: Org;
  role: OrgRole;
}

/** Signed-in console route: verified Firebase user + ALLOWED_EMAILS + role in their org. */
export function consoleRoute<P extends Record<string, string> = Record<string, string>>(
  minRole: OrgRole,
  handler: (ctx: ConsoleContext, body: Record<string, unknown>, params: P) => Promise<unknown>
) {
  return async (req: NextRequest, routeCtx: { params: Promise<P> }) => {
    const g = gate();
    if (g) return g;
    try {
      const user = await verifyBearerAuth(req);
      if (!user) throw new HttpError(401, 'Unauthorized');
      const db = adminDb();
      const org = await ensurePersonalOrg(db, user.uid, user.email ?? '');
      const role = await requireRole(db, org.id, user.uid, minRole);
      const { json } = req.method === 'GET' ? { json: {} } : await readBody(req, MAX_CONSOLE_BODY_BYTES);
      const params = (await routeCtx?.params) ?? ({} as P);
      return NextResponse.json(await handler({ db, uid: user.uid, email: user.email ?? '', org, role }, json, params));
    } catch (err) {
      return fail(err);
    }
  };
}
