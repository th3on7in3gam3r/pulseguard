// PulseGuard probe core — shared by the regional probe agent (server.mjs) and the
// main Next.js app (local fallback). Plain ESM with zero dependencies so the agent
// can run on any Node >= 20 host without a build step.

import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import net from 'node:net';

export const PROBE_USER_AGENT = 'PulseGuard-UptimeMonitor/2.0 (+multi-region)';
export const MAX_BODY_INSPECT_CHARS = 262_144;
export const SIGNATURE_MAX_SKEW_MS = 60_000;

/**
 * PulseGuard region code -> Fly.io region code. Used both to route requests to a
 * single multi-region Fly app (fly-prefer-region header) and to let an agent
 * attest which region it is actually running in.
 */
export const REGION_FLY_MAP = Object.freeze({
  'us-east': 'iad',
  'us-west': 'sjc',
  'eu-central': 'fra',
  'eu-west': 'lhr',
  'ap-northeast': 'nrt',
  'ap-southeast': 'sin',
  'sa-east': 'gru',
});

export const REGION_CODES = Object.freeze(Object.keys(REGION_FLY_MAP));

/** @param {string} flyRegion */
export function regionFromFlyCode(flyRegion) {
  const code = String(flyRegion || '').toLowerCase();
  for (const [region, fly] of Object.entries(REGION_FLY_MAP)) {
    if (fly === code) return region;
  }
  return '';
}

/** @param {string} ip */
export function isPrivateOrBlockedIp(ip) {
  const clean = ip.replace(/^\[|\]$/g, '').toLowerCase();
  if (net.isIPv4(clean)) {
    const [a, b] = clean.split('.').map(Number);
    if (a === 0 || a === 10 || a === 127) return true;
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
    if (clean.startsWith('::ffff:')) return isPrivateOrBlockedIp(clean.slice(7));
    return false;
  }
  return true;
}

/**
 * SSRF guard: only public http(s) targets.
 * DNS failures are allowed through so they surface as an honest "unreachable" probe.
 * @param {string} rawUrl
 * @returns {Promise<{ok: true, url: URL} | {ok: false, reason: string}>}
 */
export async function validateTargetUrl(rawUrl) {
  let parsed;
  try {
    parsed = new URL(String(rawUrl).trim());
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
    hostname.endsWith('.internal') ||
    hostname === 'metadata'
  ) {
    return { ok: false, reason: 'Local and internal hostnames are blocked' };
  }
  const bare = hostname.replace(/^\[|\]$/g, '');
  if (net.isIP(bare)) {
    return isPrivateOrBlockedIp(bare)
      ? { ok: false, reason: 'Private or loopback IP addresses are blocked' }
      : { ok: true, url: parsed };
  }
  try {
    const records = await dns.lookup(hostname, { all: true });
    for (const rec of records) {
      if (isPrivateOrBlockedIp(rec.address)) {
        return { ok: false, reason: 'Resolved IP belongs to a restricted private network' };
      }
    }
  } catch {
    // Let the probe itself report the DNS failure.
  }
  return { ok: true, url: parsed };
}

/**
 * @param {string} bodyText
 * @param {'none'|'substring'|'json_key'} mode
 * @param {string} rule
 * @returns {{ok: true} | {ok: false, reason: string}}
 */
export function validateResponseBody(bodyText, mode, rule) {
  const cleanRule = String(rule || '').trim();
  if (mode === 'none' || !cleanRule) return { ok: true };

  if (mode === 'substring') {
    return bodyText.includes(rule)
      ? { ok: true }
      : { ok: false, reason: `Keyword missing: "${cleanRule.slice(0, 60)}" not found in HTTP response` };
  }

  let parsed;
  try {
    parsed = JSON.parse(bodyText);
  } catch {
    return { ok: false, reason: `Invalid JSON response (expected "${cleanRule.slice(0, 60)}")` };
  }

  const eqIdx = cleanRule.indexOf('=');
  const keyPath = (eqIdx > 0 ? cleanRule.slice(0, eqIdx) : cleanRule).trim();
  const expectedValue = eqIdx > 0 ? cleanRule.slice(eqIdx + 1).trim() : null;
  if (!keyPath) return { ok: true };

  const missing = { ok: false, reason: `JSON key "${keyPath.slice(0, 60)}" missing from response` };
  let current = parsed;
  for (const seg of keyPath.split('.').filter(Boolean)) {
    if (current === null || current === undefined || typeof current !== 'object') return missing;
    if (Array.isArray(current)) {
      const idx = Number(seg);
      if (!Number.isInteger(idx) || idx < 0 || idx >= current.length) return missing;
      current = current[idx];
    } else {
      if (!Object.prototype.hasOwnProperty.call(current, seg) || current[seg] === undefined) return missing;
      current = current[seg];
    }
  }

  if (expectedValue !== null) {
    const actual = current !== null && typeof current === 'object' ? JSON.stringify(current) : String(current);
    if (actual !== expectedValue) {
      return {
        ok: false,
        reason: `JSON "${keyPath.slice(0, 36)}" expected "${expectedValue.slice(0, 36)}", got "${actual.slice(0, 36)}"`,
      };
    }
  }
  return { ok: true };
}

function describeFetchError(err, timeoutMs) {
  if (!(err instanceof Error)) return 'Connection failed';
  if (err.name === 'AbortError' || err.name === 'TimeoutError') return `Timed out after ${timeoutMs} ms`;
  const cause = /** @type {any} */ (err).cause;
  if (cause && typeof cause === 'object' && (cause.code || cause.message)) {
    return `${cause.code ? `${cause.code}: ` : ''}${cause.message || err.message}`;
  }
  return err.message;
}

/**
 * One HTTP attempt.
 * @param {{url: string, timeoutMs: number, keywordMode?: string, keywordRule?: string, region?: string, degradedLatencyMs?: number}} opts
 */
export async function attemptFetch(opts) {
  const { url, timeoutMs, keywordMode = 'none', keywordRule = '', region = '' } = opts;
  const degradedLatencyMs = opts.degradedLatencyMs ?? 2500;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const start = performance.now();
  try {
    const response = await fetch(url, {
      method: 'GET',
      redirect: 'follow',
      signal: controller.signal,
      cache: 'no-store',
      headers: {
        'User-Agent': PROBE_USER_AGENT,
        'X-PulseGuard-Region': region,
        Accept: 'text/html,application/json,*/*;q=0.8',
      },
    });
    const latencyMs = Math.max(1, Math.round(performance.now() - start));

    if (response.status >= 200 && response.status < 400) {
      if (keywordMode !== 'none' && String(keywordRule).trim()) {
        const bodyText = (await response.text()).slice(0, MAX_BODY_INSPECT_CHARS);
        const v = validateResponseBody(bodyText, /** @type {any} */ (keywordMode), keywordRule);
        if (!v.ok) {
          return { status: 'down', httpCode: response.status, latencyMs, error: v.reason.slice(0, 150) };
        }
      } else {
        // Release the socket without buffering the whole body.
        response.body?.cancel().catch(() => {});
      }
      const degraded = latencyMs > degradedLatencyMs;
      return {
        status: degraded ? 'degraded' : 'up',
        httpCode: response.status,
        latencyMs,
        error: degraded ? `Elevated latency (${latencyMs} ms)` : '',
      };
    }

    response.body?.cancel().catch(() => {});
    return {
      status: 'down',
      httpCode: response.status,
      latencyMs,
      error: `HTTP ${response.status} ${response.statusText || 'Error'}`.trim().slice(0, 150),
    };
  } catch (err) {
    return {
      status: 'down',
      httpCode: 0,
      latencyMs: Math.max(1, Math.round(performance.now() - start)),
      error: describeFetchError(err, timeoutMs).slice(0, 150),
    };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Probe a target from "here". A failure is retried once after a short pause so a
 * single dropped packet never counts as this region being down.
 * @param {{url: string, timeoutMs: number, keywordMode?: string, keywordRule?: string, region?: string}} opts
 */
export async function probeTarget(opts) {
  const startedAtMs = Date.now();
  const check = await validateTargetUrl(opts.url);
  if (!check.ok) {
    return { status: 'down', httpCode: 0, latencyMs: 0, error: check.reason, attempts: 0, startedAtMs, finishedAtMs: Date.now() };
  }
  const target = check.url.toString();
  let result = await attemptFetch({ ...opts, url: target });
  let attempts = 1;
  if (result.status === 'down') {
    await new Promise((r) => setTimeout(r, 400));
    result = await attemptFetch({ ...opts, url: target });
    attempts = 2;
  }
  return { ...result, attempts, startedAtMs, finishedAtMs: Date.now() };
}

// ---------------------------------------------------------------------------
// Request signing between the main app and probe agents (HMAC-SHA256).
// signature = hex(HMAC(secret, `${timestampMs}.${rawBody}`))
// ---------------------------------------------------------------------------

/** @param {string} secret @param {string|number} timestampMs @param {string} rawBody */
export function signPayload(secret, timestampMs, rawBody) {
  return crypto.createHmac('sha256', secret).update(`${timestampMs}.${rawBody}`).digest('hex');
}

/**
 * @param {string} secret
 * @param {string|null|undefined} timestampHeader
 * @param {string|null|undefined} signatureHeader
 * @param {string} rawBody
 * @param {number} [nowMs]
 */
export function verifySignature(secret, timestampHeader, signatureHeader, rawBody, nowMs = Date.now()) {
  if (!secret || !timestampHeader || !signatureHeader) return false;
  const ts = Number(timestampHeader);
  if (!Number.isFinite(ts) || Math.abs(nowMs - ts) > SIGNATURE_MAX_SKEW_MS) return false;
  const expected = Buffer.from(signPayload(secret, String(timestampHeader), rawBody), 'hex');
  const given = Buffer.from(String(signatureHeader).replace(/^sha256=/, ''), 'hex');
  return given.length === expected.length && crypto.timingSafeEqual(given, expected);
}
