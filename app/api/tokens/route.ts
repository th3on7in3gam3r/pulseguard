import crypto from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { verifyBearerAuth } from '@/lib/server-auth';
import { BLUEPRINT_LIMITS } from '@/lib/types';

export async function POST(req: NextRequest) {
  const user = await verifyBearerAuth(req);
  if (!user) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  let body: { name?: unknown };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON request body' }, { status: 400 });
  }

  const rawName = typeof body.name === 'string' ? body.name.trim() : '';
  if (rawName.length < 1 || rawName.length > BLUEPRINT_LIMITS.MAX_NAME_LEN) {
    return NextResponse.json(
      { error: 'Token name must be between 1 and 100 characters.' },
      { status: 400 }
    );
  }

  const randomSecret = crypto.randomBytes(32).toString('base64url');
  const token = `pg_ro_${randomSecret}`;
  const tokenHash = crypto.createHash('sha256').update(token, 'utf8').digest('hex');
  const tokenPrefix = `${token.slice(0, 12)}...`;
  const tokenId = `tok_${Date.now().toString(36)}_${crypto.randomBytes(6).toString('hex')}`;

  return NextResponse.json({
    tokenId,
    token,
    tokenPrefix,
    tokenHash,
    name: rawName,
    scope: 'read:metrics',
  });
}
