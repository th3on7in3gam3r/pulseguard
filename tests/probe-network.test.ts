// End-to-end: real probe agents (separate Node processes) + the coordinator.
// Targets are live public URLs, so this test needs outbound internet.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import path from 'node:path';
import { runProbeRound, readProbeNetworkConfig } from '@/lib/server/probe-network';
import { signPayload, validateResponseBody, verifySignature } from '@/probe-agent/probe-core.mjs';

const SECRET = 'test-secret-0123456789abcdef';
const UP_URL = 'https://registry.npmjs.org/-/ping';
const DOWN_URL = 'https://registry.npmjs.org/pulseguard-definitely-missing-pkg-zz9';
const agents: ChildProcess[] = [];

function startAgent(port: number, region: string) {
  return new Promise<void>((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(process.cwd(), 'probe-agent/server.mjs')], {
      env: { ...process.env, PORT: String(port), PROBE_REGION: region, PROBE_AGENT_SECRET: SECRET },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    agents.push(child);
    child.stdout!.on('data', (d) => String(d).includes('listening') && resolve());
    child.stderr!.on('data', (d) => reject(new Error(String(d))));
  });
}

before(async () => {
  await Promise.all([
    startAgent(18081, 'us-east'),
    startAgent(18082, 'eu-central'),
    startAgent(18083, 'ap-northeast'),
    startAgent(18084, 'us-east'), // deliberately mislabelled: pretends to be sa-east
  ]);
});

after(() => agents.forEach((a) => a.kill()));

const cfg = () =>
  readProbeNetworkConfig({
    PROBE_AGENT_SECRET: SECRET,
    PROBE_REQUIRE_AGENTS: 'true',
    PROBE_AGENTS: JSON.stringify({
      'us-east': 'http://127.0.0.1:18081',
      'eu-central': 'http://127.0.0.1:18082',
      'ap-northeast': 'http://127.0.0.1:18083',
      'sa-east': 'http://127.0.0.1:18084',
    }),
  } as unknown as NodeJS.ProcessEnv);

const base = { timeoutMs: 8000, keywordMode: 'none' as const, keywordRule: '' };

test('healthy site from 3 agents => UP, every region served by its own agent', async () => {
  const round = await runProbeRound({ ...base, url: UP_URL, regions: ['us-east', 'eu-central', 'ap-northeast'] }, cfg());
  assert.equal(round.verdict.status, 'up', round.verdict.error);
  for (const r of round.results) {
    assert.equal(r.source, 'agent');
    assert.equal(r.servedFrom, r.region);
    assert.equal(r.httpCode, 200);
  }
});

test('site failing from all 3 agents => confirmed DOWN', async () => {
  const round = await runProbeRound({ ...base, url: DOWN_URL, regions: ['us-east', 'eu-central', 'ap-northeast'] }, cfg());
  assert.equal(round.verdict.status, 'down');
  assert.equal(round.verdict.confirmedDownRegions.length, 3);
  assert.match(round.verdict.error, /HTTP 404/);
});

test('misrouted agent (attests wrong region) is inconclusive, so 2 failures stay unconfirmed', async () => {
  const round = await runProbeRound({ ...base, url: DOWN_URL, regions: ['us-east', 'eu-central', 'sa-east'] }, cfg());
  const sa = round.results.find((r) => r.region === 'sa-east')!;
  assert.equal(sa.inconclusive, true);
  assert.match(sa.error, /routed to us-east instead of sa-east/);
  assert.equal(round.verdict.status, 'degraded');
});

test('region without an agent is inconclusive when agents are required', async () => {
  const round = await runProbeRound({ ...base, url: DOWN_URL, regions: ['us-east', 'eu-central', 'eu-west'] }, cfg());
  assert.equal(round.results.find((r) => r.region === 'eu-west')!.inconclusive, true);
  assert.equal(round.verdict.status, 'degraded');
});

test('dead agent is inconclusive, not "site down"', async () => {
  const c = cfg();
  c.agents['ap-northeast'] = { url: 'http://127.0.0.1:18999', headers: {} };
  const round = await runProbeRound({ ...base, url: DOWN_URL, regions: ['us-east', 'eu-central', 'ap-northeast'] }, c);
  assert.equal(round.results.find((r) => r.region === 'ap-northeast')!.inconclusive, true);
  assert.equal(round.verdict.status, 'degraded');
});

test('agent rejects unsigned / wrongly signed / replayed requests', async () => {
  const body = JSON.stringify({ url: UP_URL, timeoutMs: 3000 });
  const unsigned = await fetch('http://127.0.0.1:18081/probe', { method: 'POST', body });
  assert.equal(unsigned.status, 401);
  const ts = String(Date.now());
  const bad = await fetch('http://127.0.0.1:18081/probe', {
    method: 'POST',
    body,
    headers: { 'x-pulseguard-timestamp': ts, 'x-pulseguard-signature': signPayload('wrong-secret-xxxxxxxx', ts, body) },
  });
  assert.equal(bad.status, 401);
  const old = String(Date.now() - 5 * 60_000);
  const replay = await fetch('http://127.0.0.1:18081/probe', {
    method: 'POST',
    body,
    headers: { 'x-pulseguard-timestamp': old, 'x-pulseguard-signature': signPayload(SECRET, old, body) },
  });
  assert.equal(replay.status, 401);
});

test('agent refuses SSRF targets (private / metadata addresses)', async () => {
  const round = await runProbeRound({ ...base, url: 'http://169.254.169.254/latest/meta-data', regions: ['us-east', 'eu-central', 'ap-northeast'] }, cfg());
  for (const r of round.results) assert.match(r.error, /blocked/i);
});

test('keyword validation runs inside each region', async () => {
  const round = await runProbeRound(
    { url: UP_URL, timeoutMs: 8000, keywordMode: 'substring', keywordRule: 'this-will-not-be-there', regions: ['us-east', 'eu-central', 'ap-northeast'] },
    cfg()
  );
  assert.equal(round.verdict.status, 'down');
  assert.match(round.verdict.error, /Keyword missing/);
});

test('local fallback (no agents) still works and is labelled local', async () => {
  const round = await runProbeRound(
    { ...base, url: UP_URL, regions: ['us-east', 'eu-central', 'ap-northeast'] },
    readProbeNetworkConfig({} as unknown as NodeJS.ProcessEnv)
  );
  assert.equal(round.verdict.status, 'up');
  assert.ok(round.results.every((r) => r.source === 'local'));
});

test('probe-core helpers', () => {
  const ts = String(Date.now());
  assert.ok(verifySignature(SECRET, ts, `sha256=${signPayload(SECRET, ts, 'x')}`, 'x'));
  assert.ok(!verifySignature(SECRET, ts, signPayload(SECRET, ts, 'x'), 'y'));
  assert.deepEqual(validateResponseBody('{"a":{"b":[1,{"c":"ok"}]}}', 'json_key', 'a.b.1.c=ok'), { ok: true });
  assert.equal(validateResponseBody('{"a":1}', 'json_key', 'a=2').ok, false);
});
