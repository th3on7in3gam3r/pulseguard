import crypto from 'node:crypto';
import type { NextRequest } from 'next/server';

/**
 * Cron endpoints accept `Authorization: Bearer <CRON_SECRET>` (what Vercel Cron sends
 * automatically) or an `x-cron-secret` header (for cron-job.org, GitHub Actions, etc.).
 */
export function isAuthorizedCron(req: NextRequest): boolean {
  const secret = (process.env.CRON_SECRET || '').trim();
  if (secret.length < 16) return false;
  const bearer = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '').trim();
  const header = (req.headers.get('x-cron-secret') || '').trim();
  const given = bearer || header;
  if (!given) return false;
  const a = crypto.createHash('sha256').update(given).digest();
  const b = crypto.createHash('sha256').update(secret).digest();
  return crypto.timingSafeEqual(a, b);
}
