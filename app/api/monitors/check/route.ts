import { NextRequest, NextResponse } from 'next/server';
import { verifyBearerAuth, validateOutboundUrl } from '@/lib/server-auth';
import { inspectSslCertificate } from '@/lib/ssl-check';
import { ensureMinRegions } from '@/lib/monitoring-core';
import { describeProbeNetwork, runProbeRound } from '@/lib/server/probe-network';
import type { KeywordValidationMode } from '@/lib/types';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const VALID_KEYWORD_MODES = new Set<KeywordValidationMode>(['none', 'substring', 'json_key']);

export async function POST(req: NextRequest) {
  const user = await verifyBearerAuth(req);
  if (!user) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  let body: {
    url?: unknown;
    timeoutMs?: unknown;
    simulatedDown?: unknown;
    regions?: unknown;
    sslWarnDays?: unknown;
    checkSsl?: unknown;
    keywordMode?: unknown;
    keywordRule?: unknown;
  };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON request body' }, { status: 400 });
  }

  if (typeof body.url !== 'string' || body.url.length < 8 || body.url.length > 500) {
    return NextResponse.json({ error: 'A valid target URL is required' }, { status: 400 });
  }

  const timeoutMs =
    typeof body.timeoutMs === 'number' && Number.isFinite(body.timeoutMs)
      ? Math.min(Math.max(Math.round(body.timeoutMs), 1000), 15000)
      : 8000;
  const sslWarnDays =
    typeof body.sslWarnDays === 'number' && Number.isFinite(body.sslWarnDays)
      ? Math.min(Math.max(Math.round(body.sslWarnDays), 1), 90)
      : 30;
  const keywordMode: KeywordValidationMode =
    typeof body.keywordMode === 'string' && VALID_KEYWORD_MODES.has(body.keywordMode as KeywordValidationMode)
      ? (body.keywordMode as KeywordValidationMode)
      : 'none';
  const keywordRule = keywordMode !== 'none' && typeof body.keywordRule === 'string' ? body.keywordRule.slice(0, 200) : '';
  const regions = ensureMinRegions(Array.isArray(body.regions) ? (body.regions as string[]) : []);

  const urlCheck = await validateOutboundUrl(body.url);
  if (!urlCheck.ok) {
    return NextResponse.json({ error: urlCheck.reason }, { status: 400 });
  }
  const target = urlCheck.url.toString();

  const [round, ssl] = await Promise.all([
    runProbeRound({
      url: target,
      regions,
      timeoutMs,
      keywordMode,
      keywordRule,
      simulatedDown: body.simulatedDown === true,
    }),
    body.checkSsl !== false ? inspectSslCertificate(target, sslWarnDays) : Promise.resolve({ skipped: true as const }),
  ]);

  const { verdict } = round;
  return NextResponse.json({
    status: verdict.status,
    httpCode: verdict.httpCode,
    latencyMs: verdict.latencyMs,
    error: verdict.error,
    checkedAtMs: round.roundStartedAtMs,
    regions,
    regionResults: round.results,
    quorum: {
      required: verdict.quorum,
      confirmedDownRegions: verdict.confirmedDownRegions,
      healthyRegions: verdict.healthyRegions,
      inconclusiveRegions: verdict.inconclusiveRegions,
      coverageOk: verdict.coverageOk,
    },
    network: describeProbeNetwork(),
    ssl,
  });
}

/** Lightweight status endpoint so the dashboard can show which regions have real agents. */
export async function GET(req: NextRequest) {
  const user = await verifyBearerAuth(req);
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  return NextResponse.json({ network: describeProbeNetwork() });
}
