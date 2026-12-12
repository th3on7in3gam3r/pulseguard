import { NextRequest, NextResponse } from 'next/server';
import { isAuthorizedCron } from '@/lib/server/cron-auth';
import { isAdminConfigured } from '@/lib/server/firebase-admin';
import { runDailySslSweep } from '@/lib/server/monitor-runner';
import { adminDb } from '@/lib/server/firebase-admin';
import { isNetworkEnabled } from '@/lib/server/network/store';
import { pruneNetworkData } from '@/lib/server/network/agent-service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/**
 * Daily SSL certificate sweep (validity, issuer, expiry) with 30/15/7-day and
 * expired alerts. Schedule once per day. `?force=1` rescans every certificate now.
 */
async function handle(req: NextRequest) {
  if (!isAuthorizedCron(req)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  if (!isAdminConfigured()) {
    return NextResponse.json(
      { error: 'Server scheduler disabled: set FIREBASE_SERVICE_ACCOUNT' },
      { status: 503 }
    );
  }
  const force = req.nextUrl.searchParams.get('force') === '1';
  const summary = await runDailySslSweep({ budgetMs: 45_000, force });
  const networkRetention = isNetworkEnabled() ? await pruneNetworkData(adminDb()).catch((e) => ({ error: String(e) })) : null;
  return NextResponse.json({ ok: true, ...summary, networkRetention });
}

export const GET = handle;
export const POST = handle;
