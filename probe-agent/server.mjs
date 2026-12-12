#!/usr/bin/env node
// PulseGuard regional probe agent.
//
// Deploy one copy per geographic region (or one Fly.io app with machines in several
// regions). The main PulseGuard app sends a signed POST /probe; the agent fetches the
// target from *its* location and reports which region it actually ran in, so the
// main app can refuse a result that was routed somewhere unexpected.
//
// Env:
//   PROBE_AGENT_SECRET  (required) shared HMAC secret, same value as the main app
//   PROBE_REGION        PulseGuard region code (us-east, eu-central, ...). Optional on
//                       Fly.io: derived from FLY_REGION automatically.
//   PORT                default 8080

import http from 'node:http';
import os from 'node:os';
import { probeTarget, regionFromFlyCode, verifySignature, REGION_CODES } from './probe-core.mjs';

const SECRET = (process.env.PROBE_AGENT_SECRET || '').trim();
const PORT = Number(process.env.PORT || 8080);
const FLY_REGION = (process.env.FLY_REGION || '').trim();
const REGION = (process.env.PROBE_REGION || regionFromFlyCode(FLY_REGION) || '').trim();
const AGENT_ID = `${REGION || 'unknown'}@${process.env.FLY_MACHINE_ID || os.hostname()}`;
const MAX_BODY_BYTES = 8 * 1024;
const MAX_CONCURRENT = Number(process.env.PROBE_MAX_CONCURRENT || 50);

if (!SECRET || SECRET.length < 16) {
  console.error('[probe-agent] PROBE_AGENT_SECRET must be set (16+ chars). Refusing to start.');
  process.exit(1);
}
if (!REGION_CODES.includes(REGION)) {
  console.error(
    `[probe-agent] Region unknown. Set PROBE_REGION to one of: ${REGION_CODES.join(', ')}` +
      (FLY_REGION ? ` (FLY_REGION=${FLY_REGION} has no mapping)` : '')
  );
  process.exit(1);
}

let inFlight = 0;

function send(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY_BYTES) {
        reject(new Error('Body too large'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

const server = http.createServer(async (req, res) => {
  const path = (req.url || '/').split('?')[0];

  if (req.method === 'GET' && (path === '/health' || path === '/')) {
    return send(res, 200, { ok: true, region: REGION, flyRegion: FLY_REGION || null, agentId: AGENT_ID });
  }

  if (req.method !== 'POST' || path !== '/probe') {
    return send(res, 404, { error: 'Not found' });
  }

  let raw;
  try {
    raw = await readBody(req);
  } catch {
    return send(res, 413, { error: 'Request body too large' });
  }

  if (!verifySignature(SECRET, req.headers['x-pulseguard-timestamp'], req.headers['x-pulseguard-signature'], raw)) {
    return send(res, 401, { error: 'Invalid or expired signature' });
  }

  if (inFlight >= MAX_CONCURRENT) {
    return send(res, 503, { error: 'Agent busy', region: REGION });
  }

  let body;
  try {
    body = JSON.parse(raw);
  } catch {
    return send(res, 400, { error: 'Invalid JSON' });
  }
  if (typeof body.url !== 'string' || body.url.length < 8 || body.url.length > 500) {
    return send(res, 400, { error: 'A valid target URL is required' });
  }
  const timeoutMs = Math.min(Math.max(Math.round(Number(body.timeoutMs) || 8000), 1000), 15000);
  const keywordMode = ['substring', 'json_key'].includes(body.keywordMode) ? body.keywordMode : 'none';
  const keywordRule = keywordMode === 'none' ? '' : String(body.keywordRule || '').slice(0, 200);

  inFlight += 1;
  try {
    const result = await probeTarget({ url: body.url, timeoutMs, keywordMode, keywordRule, region: REGION });
    return send(res, 200, {
      ...result,
      region: REGION,
      requestedRegion: typeof body.region === 'string' ? body.region : '',
      agentId: AGENT_ID,
      roundId: typeof body.roundId === 'string' ? body.roundId.slice(0, 64) : '',
    });
  } catch (err) {
    return send(res, 500, { error: err instanceof Error ? err.message.slice(0, 200) : 'Probe failed', region: REGION });
  } finally {
    inFlight -= 1;
  }
});

server.requestTimeout = 45_000;
server.listen(PORT, () => {
  console.log(`[probe-agent] ${AGENT_ID} listening on :${PORT}`);
});

for (const sig of ['SIGTERM', 'SIGINT']) {
  process.on(sig, () => server.close(() => process.exit(0)));
}
