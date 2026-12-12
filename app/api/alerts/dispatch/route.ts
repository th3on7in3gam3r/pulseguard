import { NextRequest, NextResponse } from 'next/server';
import { verifyBearerAuth } from '@/lib/server-auth';
import { deliverToChannels, type DispatchPayload } from '@/lib/server/alert-delivery';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
  const user = await verifyBearerAuth(req);
  if (!user) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  let body: DispatchPayload;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }

  if (
    !body ||
    !Array.isArray(body.channels) ||
    typeof body.monitorName !== 'string' ||
    typeof body.monitorUrl !== 'string'
  ) {
    return NextResponse.json({ error: 'Missing required dispatch payload fields' }, { status: 400 });
  }

  const results = await deliverToChannels(body, body.channels);
  return NextResponse.json({ results });
}
