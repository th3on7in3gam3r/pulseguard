import { NextRequest, NextResponse } from 'next/server';
import { isAuthorizedCron } from '@/lib/server/cron-auth';
import { isAdminConfigured } from '@/lib/server/firebase-admin';
import { runDueChecks } from '@/lib/server/monitor-runner';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/** Runs every monitor whose check interval has elapsed. Schedule once per minute. */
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
  const monitorId = req.nextUrl.searchParams.get('monitorId') || undefined;
  const summary = await runDueChecks({ budgetMs: 45_000, monitorId });
  return NextResponse.json({ ok: true, ...summary });
}

export const GET = handle;
export const POST = handle;
