// Server scheduler end-to-end: real probe agents + live targets + in-memory Firestore.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import path from 'node:path';
import type { Firestore } from 'firebase-admin/firestore';
import { FakeFirestore } from './helpers/fake-firestore';
import { __setAdminDbForTests } from '@/lib/server/firebase-admin';
import { runDueChecks, runDailySslSweep } from '@/lib/server/monitor-runner';

const SECRET = 'runner-secret-0123456789abcdef';
const UP_URL = 'https://registry.npmjs.org/-/ping';
const DOWN_URL = 'https://registry.npmjs.org/pulseguard-definitely-missing-pkg-zz9';
const agents: ChildProcess[] = [];
const db = new FakeFirestore();

// Field lists copied from firestore.rules (isValidMonitor / isValidMonitorCheck / isValidIncident / isValidAlertLog).
const MONITOR_KEYS = ['ownerId', 'name', 'url', 'status', 'normalIntervalSec', 'downRetrySec', 'timeoutMs', 'lastStatusCode', 'lastLatencyMs', 'lastError', 'uptime24h', 'uptime30d', 'isPublic', 'simulatedDown', 'activeIncidentId', 'lastCheckedAtMs', 'regions', 'regionSummary', 'sslWarnDays', 'sslStatus', 'sslExpiresAtMs', 'sslDaysRemaining', 'sslIssuer', 'sslSubject', 'sslError', 'sslLastAlertedAtMs', 'sslLastCheckedAtMs', 'sslLastAlertMilestone', 'keywordMode', 'keywordRule', 'createdAt', 'updatedAt'];
const MONITOR_INTS = ['normalIntervalSec', 'downRetrySec', 'timeoutMs', 'lastStatusCode', 'lastLatencyMs', 'lastCheckedAtMs', 'sslWarnDays', 'sslExpiresAtMs', 'sslDaysRemaining', 'sslLastAlertedAtMs', 'sslLastCheckedAtMs'];
const CHECK_KEYS = ['ownerId', 'monitorId', 'status', 'httpCode', 'latencyMs', 'checkedAtMs', 'error', 'isRecoveryProbe', 'regionsChecked', 'regionDetail', 'createdAt'];
const INCIDENT_KEYS = ['ownerId', 'monitorId', 'monitorName', 'monitorUrl', 'status', 'cause', 'httpCode', 'startedAtMs', 'resolvedAtMs', 'durationSec', 'retryCount', 'notificationsSummary', 'isPublic', 'createdAt', 'updatedAt'];
const ALERT_KEYS = ['ownerId', 'incidentId', 'monitorId', 'monitorName', 'channelType', 'channelName', 'event', 'deliveryStatus', 'detail', 'dispatchedAtMs', 'createdAt'];

function assertShape(doc: Record<string, unknown>, keys: string[], ints: string[] = []) {
  const extra = Object.keys(doc).filter((k) => k !== 'path' && !keys.includes(k));
  assert.deepEqual(extra, [], `unexpected keys ${extra}`);
  for (const k of keys) assert.ok(k in doc, `missing ${k}`);
  for (const k of ints) assert.ok(Number.isInteger(doc[k]), `${k} must be int, got ${doc[k]}`);
}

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

const monitorPath = 'monitors/mon_test1';
const monitor = () => db.store.get(monitorPath)!;
const age = (patch: Record<string, unknown> = {}) =>
  db.store.set(monitorPath, { ...monitor(), lastCheckedAtMs: Date.now() - 10 * 60_000, ...patch });

before(async () => {
  await Promise.all([startAgent(18181, 'us-east'), startAgent(18182, 'eu-central'), startAgent(18183, 'ap-northeast')]);
  process.env.PROBE_AGENT_SECRET = SECRET;
  process.env.PROBE_REQUIRE_AGENTS = 'true';
  process.env.PROBE_AGENTS = JSON.stringify({
    'us-east': 'http://127.0.0.1:18181',
    'eu-central': 'http://127.0.0.1:18182',
    'ap-northeast': 'http://127.0.0.1:18183',
  });
  __setAdminDbForTests(db as unknown as Firestore);

  db.store.set(monitorPath, {
    ownerId: 'owner1', name: 'npm registry', url: UP_URL, status: 'up', normalIntervalSec: 60, downRetrySec: 30,
    timeoutMs: 8000, lastStatusCode: 0, lastLatencyMs: 0, lastError: '', uptime24h: 100, uptime30d: 100,
    isPublic: true, simulatedDown: false, activeIncidentId: '', lastCheckedAtMs: 0,
    regions: ['us-east', 'eu-central'], // legacy 2-region monitor: runner must pad to 3
    regionSummary: '', sslWarnDays: 30, sslStatus: 'unknown', sslExpiresAtMs: 0, sslDaysRemaining: 0, sslIssuer: '',
    sslSubject: '', sslError: '', sslLastAlertedAtMs: 0, sslLastCheckedAtMs: 0, sslLastAlertMilestone: 0,
    keywordMode: 'none', keywordRule: '', createdAt: { __serverTimestamp: true }, updatedAt: { __serverTimestamp: true },
  });
  db.store.set('public_status/mon_test1', { ownerId: 'owner1', status: 'up', isPublic: true });
  db.store.set('integrations/int_sms', {
    ownerId: 'owner1', type: 'sms', name: 'On-call phone', target: '+15551234567', enabled: true,
    events: ['down', 'recovery', 'ssl_expiry'], secretHeader: '', lastTriggeredAtMs: 0, lastStatus: 'Ready',
  });
});

after(() => {
  agents.forEach((a) => a.kill());
  __setAdminDbForTests(null);
});

test('healthy site: UP from 3 regions, legacy monitor padded to 3 regions, SSL scanned, rule-valid docs', async () => {
  const r = await runDueChecks({ budgetMs: 30_000 });
  assert.equal(r.ran, 1);
  const m = monitor();
  assert.equal(m.status, 'up', m.lastError);
  assert.equal(m.regions.length, 3);
  assert.match(m.regionSummary, /us-east: 200 .* · eu-central: 200 .* · ap-northeast: 200/);
  assert.ok(m.sslLastCheckedAtMs > 0 && m.sslIssuer, 'ssl fields populated');
  assertShape(m, MONITOR_KEYS, MONITOR_INTS);
  const checks = db.docs('monitors/mon_test1/checks/');
  assert.equal(checks.length, 1);
  assertShape(checks[0], CHECK_KEYS, ['httpCode', 'latencyMs', 'checkedAtMs']);
  assert.equal(db.store.get('public_status/mon_test1')!.status, 'up');
});

test('not-due monitor is skipped', async () => {
  const r = await runDueChecks({ budgetMs: 10_000 });
  assert.equal(r.due, 0);
});

test('outage confirmed by 3 regions opens one incident and sends one DOWN alert', async () => {
  age({ url: DOWN_URL });
  await runDueChecks({ budgetMs: 30_000 });
  let m = monitor();
  assert.equal(m.status, 'down');
  assert.ok(m.activeIncidentId);
  const inc = db.store.get(`incidents/${m.activeIncidentId}`)!;
  assertShape(inc, INCIDENT_KEYS, ['httpCode', 'startedAtMs', 'resolvedAtMs', 'durationSec', 'retryCount']);
  assert.match(inc.cause, /Confirmed down from 3 regions/);
  const downAlerts = db.docs('alert_logs/').filter((a) => a.event === 'down');
  assert.equal(downAlerts.length, 1);
  assertShape(downAlerts[0], ALERT_KEYS, ['dispatchedAtMs']);
  assert.equal(downAlerts[0].deliveryStatus, 'simulated'); // no Twilio creds in test
  assert.match(String(db.store.get('public_status/mon_test1')!.activeIncidentMessage), /Outage detected/);

  // Still down on the next 30s retry: no second alert, retry count increments.
  age();
  await runDueChecks({ budgetMs: 30_000 });
  m = monitor();
  assert.equal(db.docs('alert_logs/').filter((a) => a.event === 'down').length, 1);
  assert.equal(db.store.get(`incidents/${m.activeIncidentId}`)!.retryCount, 2);
});

test('recovery resolves the incident and sends a RECOVERY alert', async () => {
  const incId = monitor().activeIncidentId;
  age({ url: UP_URL });
  await runDueChecks({ budgetMs: 30_000 });
  const m = monitor();
  assert.equal(m.status, 'up');
  assert.equal(m.activeIncidentId, '');
  const inc = db.store.get(`incidents/${incId}`)!;
  assert.equal(inc.status, 'resolved');
  assert.ok(inc.durationSec >= 1);
  assert.equal(db.docs('alert_logs/').filter((a) => a.event === 'recovery').length, 1);
  assertShape(m, MONITOR_KEYS, MONITOR_INTS);
});

test('only 2 of 3 regions failing (third agent down) => degraded, no incident, no DOWN alert', async () => {
  process.env.PROBE_AGENTS = JSON.stringify({
    'us-east': 'http://127.0.0.1:18181',
    'eu-central': 'http://127.0.0.1:18182',
    'ap-northeast': 'http://127.0.0.1:18999', // agent offline
  });
  const downBefore = db.docs('alert_logs/').filter((a) => a.event === 'down').length;
  age({ url: DOWN_URL });
  await runDueChecks({ budgetMs: 30_000 });
  const m = monitor();
  assert.equal(m.status, 'degraded');
  assert.equal(m.activeIncidentId, '');
  assert.match(m.lastError, /^Unconfirmed: 2\/2/);
  assert.match(m.regionSummary, /ap-northeast: N\/A/);
  assert.equal(db.docs('alert_logs/').filter((a) => a.event === 'down').length, downBefore);
  process.env.PROBE_AGENTS = JSON.stringify({
    'us-east': 'http://127.0.0.1:18181',
    'eu-central': 'http://127.0.0.1:18182',
    'ap-northeast': 'http://127.0.0.1:18183',
  });
  age({ url: UP_URL });
  await runDueChecks({ budgetMs: 30_000 });
});

test('daily SSL sweep: scans when 24h old, alerts at <=30 days once, never twice', async () => {
  db.store.set(monitorPath, { ...monitor(), sslLastCheckedAtMs: Date.now() - 25 * 3_600_000, sslLastAlertMilestone: 0 });
  const r1 = await runDailySslSweep({ budgetMs: 30_000 });
  assert.equal(r1.scanned, 1);
  const m = monitor();
  assertShape(m, MONITOR_KEYS, MONITOR_INTS);
  const sslAlerts = () => db.docs('alert_logs/').filter((a) => a.event === 'ssl_expiry');
  if (m.sslDaysRemaining <= 30) {
    // (In this sandbox the TLS gateway cert has < 30 days left, so this path runs.)
    assert.equal(r1.alertsSent, 1);
    assert.equal(m.sslLastAlertMilestone, m.sslDaysRemaining <= 7 ? 7 : m.sslDaysRemaining <= 15 ? 15 : 30);
    assert.match(sslAlerts()[0].detail, /SSL WARNING/);
  } else {
    assert.equal(r1.alertsSent, 0);
  }
  const before = sslAlerts().length;
  const r2 = await runDailySslSweep({ budgetMs: 30_000 });
  assert.equal(r2.due, 0, 'already scanned today');
  await runDailySslSweep({ budgetMs: 30_000, force: true });
  assert.equal(sslAlerts().length, before, 'same milestone never re-alerts');
});

// ---------------------------------------------------------------------------
// Alert control, heartbeat, retention, allowlist
// ---------------------------------------------------------------------------

const alerts = (event: string) => db.docs('alert_logs/').filter((a) => a.event === event).length;
const incidentOf = () => db.store.get(`incidents/${monitor().activeIncidentId}`)!;

test('scheduler writes a heartbeat the dashboard can read', async () => {
  age();
  await runDueChecks({ budgetMs: 30_000 });
  const hb = db.store.get('system/scheduler')!;
  assert.ok(Date.now() - hb.lastTickAtMs < 60_000);
  assert.equal(hb.lastTickRan, 1);
  assert.equal(hb.lastTickErrors, 0);
});

test('muted monitor: outage is recorded but no DOWN alert; after unmute the still-ongoing outage alerts once', async () => {
  const downBefore = alerts('down');
  age({ url: DOWN_URL, mutedUntilMs: Date.now() + 3_600_000 });
  await runDueChecks({ budgetMs: 30_000 });
  assert.equal(monitor().status, 'down');
  assert.match(incidentOf().notificationsSummary, /^Muted until/);
  assert.equal(alerts('down'), downBefore);

  age({ mutedUntilMs: 0 });
  await runDueChecks({ budgetMs: 30_000 });
  assert.equal(alerts('down'), downBefore + 1, 'alert released after unmute');
  assert.match(incidentOf().notificationsSummary, /SMS \(simulated\)/);

  const recBefore = alerts('recovery');
  age({ url: UP_URL });
  await runDueChecks({ budgetMs: 30_000 });
  assert.equal(monitor().status, 'up');
  assert.equal(alerts('recovery'), recBefore + 1);
});

test('alert delay: held while short, sent once the outage outlasts the delay', async () => {
  const downBefore = alerts('down');
  age({ url: DOWN_URL, alertDelaySec: 300 });
  await runDueChecks({ budgetMs: 30_000 });
  assert.match(incidentOf().notificationsSummary, /^Alert pending: sends if still down after 5 min/);
  assert.equal(alerts('down'), downBefore);

  age();
  await runDueChecks({ budgetMs: 30_000 });
  assert.equal(alerts('down'), downBefore, 'still inside the 5-minute delay');

  // Pretend the outage started 6 minutes ago.
  const incPath = `incidents/${monitor().activeIncidentId}`;
  db.store.set(incPath, { ...db.store.get(incPath)!, startedAtMs: Date.now() - 6 * 60_000 });
  age();
  await runDueChecks({ budgetMs: 30_000 });
  assert.equal(alerts('down'), downBefore + 1);

  age({ url: UP_URL });
  await runDueChecks({ budgetMs: 30_000 });
  assert.equal(monitor().status, 'up');
});

test('alert delay: a blip that recovers inside the delay sends nothing at all', async () => {
  const downBefore = alerts('down');
  const recBefore = alerts('recovery');
  age({ url: DOWN_URL, alertDelaySec: 300 });
  await runDueChecks({ budgetMs: 30_000 });
  const incId = monitor().activeIncidentId;
  age({ url: UP_URL });
  await runDueChecks({ budgetMs: 30_000 });
  const inc = db.store.get(`incidents/${incId}`)!;
  assert.equal(inc.status, 'resolved');
  assert.match(inc.notificationsSummary, /within alert delay — no alerts sent/);
  assert.equal(alerts('down'), downBefore);
  assert.equal(alerts('recovery'), recBefore);
  assertShape(monitor(), [...MONITOR_KEYS, 'mutedUntilMs', 'alertDelaySec'], [...MONITOR_INTS, 'mutedUntilMs', 'alertDelaySec']);
  db.store.set(monitorPath, { ...monitor(), alertDelaySec: 0 });
});

test('daily sweep deletes checks older than 30 days and keeps recent ones', async () => {
  const old = Date.now() - 40 * 86_400_000;
  for (let i = 0; i < 5; i++) {
    db.store.set(`monitors/mon_test1/checks/chk_old_${i}`, { ownerId: 'owner1', monitorId: 'mon_test1', status: 'up', checkedAtMs: old + i });
  }
  const recentBefore = db.docs('monitors/mon_test1/checks/').filter((c) => c.checkedAtMs > old + 10).length;
  const r = await runDailySslSweep({ budgetMs: 30_000, force: true });
  assert.equal(r.pruned, 5);
  const left = db.docs('monitors/mon_test1/checks/');
  assert.equal(left.filter((c) => c.checkedAtMs <= old + 10).length, 0);
  assert.equal(left.length, recentBefore);
  assert.equal(db.store.get('system/scheduler')!.lastPrunedChecks, 5);
});

test('ALLOWED_EMAILS: the scheduler skips monitors of accounts not on the list', async () => {
  db.store.set('users/owner1', { uid: 'owner1', email: 'me@example.com' });
  process.env.ALLOWED_EMAILS = 'someone-else@example.com';
  try {
    age();
    const r = await runDueChecks({ budgetMs: 30_000 });
    assert.equal(r.ran, 0);
    assert.match(r.results[0].detail, /ALLOWED_EMAILS/);
    process.env.ALLOWED_EMAILS = 'ME@example.com';
    const r2 = await runDueChecks({ budgetMs: 30_000 });
    assert.equal(r2.ran, 1);
  } finally {
    delete process.env.ALLOWED_EMAILS;
  }
});
