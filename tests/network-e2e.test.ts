// Network Intelligence end-to-end: the REAL Go agent binary talks to the REAL
// agent API route handlers (served over HTTP) backed by the in-memory Firestore.
// Device discovery is fed with correctly signed requests built here, because this
// sandbox has no private LAN to scan (the scanner itself is covered by `go test`).

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { NextRequest } from 'next/server';
import type { Firestore } from 'firebase-admin/firestore';
import { FakeFirestore } from './helpers/fake-firestore';
import { __setAdminDbForTests } from '@/lib/server/firebase-admin';
import { ensurePersonalOrg } from '@/lib/server/network/store';
import { agentAction, createEnrollmentCode, createSite, setOrgEmergency, updateDevice, updateSite } from '@/lib/server/network/console-service';
import { pruneNetworkData, sweepAgents } from '@/lib/server/network/agent-service';
import * as enrollRoute from '@/app/api/agent/v1/enroll/route';
import * as heartbeatRoute from '@/app/api/agent/v1/heartbeat/route';
import * as discoveryRoute from '@/app/api/agent/v1/report/discovery/route';
import * as networkRoute from '@/app/api/agent/v1/report/network/route';
import * as ackRoute from '@/app/api/agent/v1/commands/[id]/ack/route';

const run = promisify(execFile);
const db = new FakeFirestore();
const fdb = db as unknown as Firestore;
const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-agent-'));
const AGENT_BIN = path.join(os.tmpdir(), 'pg-agent-e2e');
let server: http.Server;
let base = '';
let site: { id: string };
const owner = { db: fdb, uid: 'owner1', orgId: 'owner1', role: 'owner' as const };
const stranger = { db: fdb, uid: 'owner2', orgId: 'owner2', role: 'owner' as const };

async function agentCli(...args: string[]) {
  try {
    const { stdout, stderr } = await run(AGENT_BIN, args, { env: { ...process.env, PULSEGUARD_AGENT_HOME: HOME }, timeout: 60_000 });
    return { code: 0, out: stdout + stderr };
  } catch (err) {
    const e = err as { code?: number; stdout?: string; stderr?: string };
    return { code: e.code ?? 1, out: `${e.stdout ?? ''}${e.stderr ?? ''}` };
  }
}

const agentState = () => JSON.parse(fs.readFileSync(path.join(HOME, 'agent.json'), 'utf8'));

/** Build a request signed exactly like the Go agent does. */
function signed(pathname: string, body: unknown, opts: { pem?: string; agentId?: string; ts?: number; nonce?: string } = {}) {
  const st = fs.existsSync(path.join(HOME, 'agent.json')) ? agentState() : {};
  const raw = JSON.stringify(body);
  const ts = String(opts.ts ?? Date.now());
  const nonce = opts.nonce ?? crypto.randomBytes(18).toString('base64url');
  const msg = `POST\n${pathname}\n${ts}\n${nonce}\n${crypto.createHash('sha256').update(raw).digest('hex')}`;
  const sig = crypto.sign('sha256', Buffer.from(msg), { key: opts.pem ?? st.privateKeyPem, dsaEncoding: 'der' }).toString('base64');
  return { raw, headers: { 'content-type': 'application/json', 'x-pg-agent': opts.agentId ?? st.agentId, 'x-pg-timestamp': ts, 'x-pg-nonce': nonce, 'x-pg-signature': sig } };
}

async function post(pathname: string, req: { raw: string; headers: Record<string, string> }) {
  const res = await fetch(`${base}${pathname}`, { method: 'POST', headers: req.headers, body: req.raw });
  return { status: res.status, json: (await res.json()) as Record<string, any> };
}

before(async () => {
  process.env.NETWORK_INTELLIGENCE_ENABLED = 'true';
  process.env.FIREBASE_SERVICE_ACCOUNT = process.env.FIREBASE_SERVICE_ACCOUNT || 'test-placeholder';
  __setAdminDbForTests(fdb);

  await run('go', ['build', '-o', AGENT_BIN, '.'], { cwd: path.join(process.cwd(), 'agent'), timeout: 120_000 });

  server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const url = `http://127.0.0.1${req.url}`;
    const nreq = new NextRequest(url, { method: req.method, headers: req.headers as Record<string, string>, body: Buffer.concat(chunks) });
    const p = new URL(url).pathname;
    const handler =
      p === '/api/agent/v1/enroll' ? enrollRoute.POST
      : p === '/api/agent/v1/heartbeat' ? heartbeatRoute.POST
      : p === '/api/agent/v1/report/discovery' ? discoveryRoute.POST
      : p === '/api/agent/v1/report/network' ? networkRoute.POST
      : /^\/api\/agent\/v1\/commands\/[^/]+\/ack$/.test(p) ? ackRoute.POST
      : null;
    const out = handler ? await handler(nreq) : new Response('{"error":"not found"}', { status: 404 });
    res.writeHead(out.status, { 'content-type': 'application/json' });
    res.end(await out.text());
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;

  await ensurePersonalOrg(fdb, 'owner1', 'me@example.com');
  await ensurePersonalOrg(fdb, 'owner2', 'someone@example.com');
  site = await createSite(owner, { name: 'Home', type: 'home' });
  db.store.set('integrations/int_sms', {
    ownerId: 'owner1', type: 'sms', name: 'My phone', target: '+15551234567', enabled: true,
    events: ['down', 'unknown_device', 'agent_offline'], secretHeader: '', lastTriggeredAtMs: 0, lastStatus: 'Ready',
  });
});

after(() => {
  server?.close();
  __setAdminDbForTests(null);
  fs.rmSync(HOME, { recursive: true, force: true });
});

const agentDoc = () => db.docs('agents/')[0];
const alerts = (event: string) => db.docs('alert_logs/').filter((l) => l.event === event);

test('enroll: the Go agent pairs with a one-time code; the code cannot be reused', async () => {
  const { code } = await createEnrollmentCode(owner, { siteId: site.id });
  assert.match(code, /^[A-Z2-9]{5}-[A-Z2-9]{5}$/);
  const r = await agentCli('enroll', '--server', base, '--code', code, '--name', 'Test Mac');
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /Enrolled as Test Mac/);
  const a = agentDoc();
  assert.equal(a.status, 'active');
  assert.equal(a.siteId, site.id);
  assert.equal(a.publicKeyJwk.crv, 'P-256');
  assert.ok(!JSON.stringify(a).includes('PRIVATE KEY'), 'private key never reaches the server');
  assert.equal(fs.statSync(path.join(HOME, 'agent.json')).mode & 0o777, 0o600);
  assert.ok(db.docs('agent_enrollments/')[0].usedAtMs > 0);
  assert.ok(!db.docs('agent_enrollments/')[0].code, 'only the hash of the code is stored');

  // Same code again, from a fresh install → refused.
  const other = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-agent2-'));
  const again = await run(AGENT_BIN, ['enroll', '--server', base, '--code', code], { env: { ...process.env, PULSEGUARD_AGENT_HOME: other } }).catch((e) => e);
  assert.match(String(again.stderr), /already used/);
  fs.rmSync(other, { recursive: true, force: true });
});

test('first cycle: heartbeat + network report; nothing is scanned until a range is authorised', async () => {
  const r = await agentCli('once');
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /No network range authorised yet/);
  assert.ok(agentDoc().lastHeartbeatAtMs > Date.now() - 10_000);
  const sample = db.docs('network_samples/')[0];
  assert.equal(sample.siteId, site.id);
  assert.equal(sample.samples, 1);
  assert.ok(Array.isArray(db.store.get(`sites/${site.id}`)!.dnsServers));
});

test('scan authorisation: needs explicit confirmation, private range, /22 or smaller', async () => {
  await assert.rejects(updateSite(owner, site.id, { action: 'authorize', cidr: '192.168.50.0/24' }), /Confirm/);
  await assert.rejects(updateSite(owner, site.id, { action: 'authorize', cidr: '8.8.8.0/24', confirm: true }), /private/);
  await assert.rejects(updateSite(owner, site.id, { action: 'authorize', cidr: '10.0.0.0/16', confirm: true }), /too large/);
  const ok = await updateSite(owner, site.id, { action: 'authorize', cidr: '192.168.50.9/24', confirm: true });
  assert.deepEqual(ok.authorizedCidrs, ['192.168.50.0/24']);
  assert.ok(db.docs('audit_logs/').some((l) => l.action === 'site.scan_authorize'));
});

const D = '/api/agent/v1/report/discovery';
const report = (hosts: unknown[], complete = true) => ({ cidr: '192.168.50.0/24', scannedAtMs: Date.now(), durationMs: 1200, complete, hosts });

test('baseline scan: devices recorded, vendor/category marked confirmed vs estimated, NO alerts', async () => {
  db.store.set(`sites/${site.id}`, { ...db.store.get(`sites/${site.id}`)!, gatewayIp: '192.168.50.1' });
  const r = await post(D, signed(D, report([
    { ip: '192.168.50.1', mac: 'a4:2b:b0:11:22:33', openPorts: [53, 80, 443] },
    { ip: '192.168.50.20', mac: 'da:a1:19:aa:bb:cc', hostname: 'Jerless-iPhone.local', openPorts: [62078] },
    { ip: '192.168.50.30', mac: '00:1b:a9:00:00:01', hostname: 'office-printer', openPorts: [631, 9100, 23] },
  ])));
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.equal(r.json.new, 3);
  assert.equal(r.json.baseline, true);
  assert.equal(r.json.alerted, 0);
  const devs = db.docs('devices/');
  const gw = devs.find((d) => d.ip === '192.168.50.1')!;
  assert.equal(gw.category.value, 'router');
  assert.equal(gw.category.source, 'confirmed');
  assert.equal(gw.vendor.source, 'confirmed', `vendor ${gw.vendor.value}`);
  const phone = devs.find((d) => d.ip === '192.168.50.20')!;
  assert.equal(phone.macRandomized, true);
  assert.equal(phone.vendor.value, 'Private address');
  assert.equal(phone.category.value, 'mobile');
  const printer = devs.find((d) => d.ip === '192.168.50.30')!;
  assert.equal(printer.category.value, 'printer');
  assert.deepEqual(printer.services.map((s: { port: number }) => s.port), [631, 9100], 'port 23 is not on the allowlist and is dropped');
  assert.ok(devs.every((d) => d.trust === 'unknown' && d.online));
  assert.ok(db.store.get(`sites/${site.id}`)!.baselineCompletedAtMs > 0);
  assert.equal(alerts('unknown_device').length, 0);
});

test('after the baseline: a new device raises ONE event + alert; absent devices go offline', async () => {
  const hosts = [
    { ip: '192.168.50.1', mac: 'a4:2b:b0:11:22:33', openPorts: [53, 80, 443] },
    { ip: '192.168.50.20', mac: 'da:a1:19:aa:bb:cc', hostname: 'Jerless-iPhone.local', openPorts: [62078] },
    { ip: '192.168.50.44', mac: '24:0a:c4:00:00:44' },
  ];
  const r = await post(D, signed(D, report(hosts)));
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.equal(r.json.new, 1);
  assert.equal(r.json.wentOffline, 1);
  assert.equal(r.json.alerted, 1);
  const ev = db.docs('security_events/').find((e) => e.type === 'unknown_device')!;
  assert.match(ev.summary, /New device joined Home/);
  assert.equal(ev.status, 'open');
  const logs = alerts('unknown_device');
  assert.equal(logs.length, 1);
  assert.equal(logs[0].deliveryStatus, 'simulated');
  assert.equal(db.docs('devices/').find((d) => d.ip === '192.168.50.30')!.online, false);

  // Seen again: no second alert.
  const again = await post(D, signed(D, report(hosts)));
  assert.equal(again.json.alerted, 0);
  assert.equal(alerts('unknown_device').length, 1);
});

test('labelling the new device as trusted closes its event; other orgs cannot touch it', async () => {
  const dev = db.docs('devices/').find((d) => d.ip === '192.168.50.44')!;
  const id = dev.path.split('/')[1];
  await assert.rejects(updateDevice(stranger, id, { trust: 'trusted' }), /not found/);
  await assert.rejects(updateSite(stranger, site.id, { action: 'emergency', disabled: true }), /not found/);
  await assert.rejects(createEnrollmentCode(stranger, { siteId: site.id }), /not found/);
  await updateDevice(owner, id, { trust: 'trusted', label: 'Smart plug' });
  assert.equal(db.store.get(`devices/${id}`)!.trust, 'trusted');
  assert.equal(db.docs('security_events/').find((e) => e.deviceId === id)!.status, 'resolved');
});

test('security: replayed, forged, stale and out-of-scope requests are refused', async () => {
  const req = signed(D, report([]));
  assert.equal((await post(D, req)).status, 200);
  assert.equal((await post(D, req)).status, 401, 'same nonce twice = replay');

  const { privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const forged = signed(D, report([]), { pem: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString() });
  assert.equal((await post(D, forged)).status, 401, 'wrong key');

  assert.equal((await post(D, signed(D, report([]), { ts: Date.now() - 5 * 60_000 }))).status, 401, 'stale timestamp');

  const tampered = signed(D, report([]));
  tampered.raw = tampered.raw.replace('"complete":true', '"complete":false');
  assert.equal((await post(D, tampered)).status, 401, 'body changed after signing');

  const outside = signed(D, { ...report([]), cidr: '192.168.99.0/24' });
  assert.equal((await post(D, outside)).status, 403, 'range not authorised');

  const unknownAgent = signed(D, report([]), { agentId: 'agt_doesnotexist000' });
  assert.equal((await post(D, unknownAgent)).status, 401);
});

test('commands: "scan now" is delivered on the next heartbeat and acknowledged', async () => {
  await agentAction(owner, agentDoc().path.split('/')[1], { action: 'scan_now' });
  const r = await agentCli('once');
  assert.equal(r.code, 0, r.out);
  const cmd = db.docs('agent_commands/').find((c) => c.type === 'scan_now')!;
  assert.equal(cmd.status, 'done');
});

test('emergency stop: org-wide disable stops scanning immediately, and can be undone', async () => {
  await setOrgEmergency(owner, true);
  const hb = await post('/api/agent/v1/heartbeat', signed('/api/agent/v1/heartbeat', { version: 'test' }));
  assert.equal(hb.json.disabled, true);
  assert.deepEqual(hb.json.authorizedCidrs, []);
  assert.equal((await post(D, signed(D, report([])))).status, 423);
  const r = await agentCli('once');
  assert.match(r.out, /emergency stop/);
  await setOrgEmergency(owner, false);
  assert.equal((await post(D, signed(D, report([])))).status, 200);
  assert.ok(db.docs('audit_logs/').some((l) => l.action === 'org.emergency_disable'));
});

test('agent offline: the minute cron marks it disconnected and alerts once; the next heartbeat reconnects it', async () => {
  const id = agentDoc().path.split('/')[1];
  db.store.set(`agents/${id}`, { ...db.store.get(`agents/${id}`)!, lastHeartbeatAtMs: Date.now() - 10 * 60_000 });
  const s1 = await sweepAgents(fdb);
  assert.equal(s1.markedOffline, 1);
  assert.equal(db.store.get(`agents/${id}`)!.status, 'disconnected');
  assert.equal(alerts('agent_offline').length, 1);
  assert.equal((await sweepAgents(fdb)).markedOffline, 0, 'no second alert while still offline');

  const r = await agentCli('once');
  assert.equal(r.code, 0, r.out);
  assert.equal(db.store.get(`agents/${id}`)!.status, 'active');
  assert.equal(db.docs('security_events/').find((e) => e.type === 'agent_offline')!.status, 'resolved');
});

test('disconnect: the agent deletes its key, then the server revokes it for good', async () => {
  const id = agentDoc().path.split('/')[1];
  const oldState = agentState();
  await agentAction(owner, id, { action: 'disconnect' });
  const r = await agentCli('once');
  assert.match(r.out, /Disconnected by PulseGuard/);
  assert.equal(fs.existsSync(path.join(HOME, 'agent.json')), false, 'local key deleted');
  assert.equal(db.store.get(`agents/${id}`)!.status, 'revoked');
  const reuse = signed('/api/agent/v1/heartbeat', {}, { pem: oldState.privateKeyPem, agentId: oldState.agentId });
  assert.equal((await post('/api/agent/v1/heartbeat', reuse)).status, 401, 'old key is dead');
});

test('feature flag off: every agent endpoint answers 503', async () => {
  process.env.NETWORK_INTELLIGENCE_ENABLED = 'false';
  try {
    const res = await fetch(`${base}/api/agent/v1/heartbeat`, { method: 'POST', body: '{}' });
    assert.equal(res.status, 503);
  } finally {
    process.env.NETWORK_INTELLIGENCE_ENABLED = 'true';
  }
});

test('retention: old device history, samples and audit entries are pruned; recent ones kept', async () => {
  const day = 86_400_000;
  db.store.set('device_events/old', { orgId: 'owner1', atMs: Date.now() - 100 * day });
  db.store.set('network_samples/old', { orgId: 'owner1', hourStartMs: Date.now() - 100 * day });
  db.store.set('audit_logs/old', { orgId: 'owner1', atMs: Date.now() - 400 * day });
  db.store.set('audit_logs/recent', { orgId: 'owner1', atMs: Date.now() - 100 * day });
  const r = await pruneNetworkData(fdb);
  assert.equal(r.device_events, 1);
  assert.equal(r.network_samples, 1);
  assert.equal(r.audit_logs, 1);
  assert.ok(db.store.has('audit_logs/recent'), 'audit log kept for a year');
});
