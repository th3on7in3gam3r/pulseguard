import { NextRequest, NextResponse } from 'next/server';
import { verifyBearerAuth } from '@/lib/server-auth';
import { isEmailAllowed } from '@/lib/server/allowlist';
import { getSystemStatus } from '@/lib/server/system-status';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Scheduler heartbeat + probe agent health for the dashboard's System panel. */
export async function GET(req: NextRequest) {
  const user = await verifyBearerAuth(req, { enforceAllowlist: false });
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  if (!isEmailAllowed(user.email)) {
    return NextResponse.json({ error: 'not_allowed', email: user.email }, { status: 403 });
  }
  return NextResponse.json(await getSystemStatus());
}
