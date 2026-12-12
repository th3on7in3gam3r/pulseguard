import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  computeSslMilestone,
  decideSslAlert,
  ensureMinRegions,
  evaluateRegionQuorum,
  formatRegionSummary,
} from '@/lib/monitoring-core';
import type { RegionCode, RegionProbeResult, SslAlertMilestone } from '@/lib/types';

const T0 = 1_700_000_000_000;
const WINDOW = 21_000;

function r(region: RegionCode, status: 'up' | 'down' | 'degraded', extra: Partial<RegionProbeResult> = {}): RegionProbeResult {
  return {
    region,
    status,
    httpCode: status === 'down' ? 503 : 200,
    latencyMs: status === 'down' ? 0 : 120,
    error: status === 'down' ? 'HTTP 503' : '',
    source: 'agent',
    startedAtMs: T0,
    finishedAtMs: T0 + 1000,
    ...extra,
  };
}

const evalQ = (results: RegionProbeResult[]) => evaluateRegionQuorum(results, { roundStartedAtMs: T0, windowMs: WINDOW });

test('3 of 3 regions down => confirmed DOWN', () => {
  const v = evalQ([r('us-east', 'down'), r('eu-central', 'down'), r('ap-northeast', 'down')]);
  assert.equal(v.status, 'down');
  assert.deepEqual(v.confirmedDownRegions, ['us-east', 'eu-central', 'ap-northeast']);
  assert.match(v.error, /Confirmed down from 3 regions simultaneously/);
});

test('2 of 3 regions down => only DEGRADED (not confirmed)', () => {
  const v = evalQ([r('us-east', 'down'), r('eu-central', 'down'), r('ap-northeast', 'up')]);
  assert.equal(v.status, 'degraded');
  assert.match(v.error, /^Unconfirmed: 2\/3/);
  assert.equal(v.httpCode, 200);
});

test('3 of 5 regions down => DOWN even with 2 healthy regions', () => {
  const v = evalQ([
    r('us-east', 'down'),
    r('us-west', 'up'),
    r('eu-central', 'down'),
    r('ap-northeast', 'down'),
    r('sa-east', 'up'),
  ]);
  assert.equal(v.status, 'down');
  assert.equal(v.confirmedDownRegions.length, 3);
});

test('unreachable/misrouted agents are inconclusive and never confirm an outage', () => {
  const v = evalQ([
    r('us-east', 'down'),
    r('eu-central', 'down'),
    r('ap-northeast', 'down', { inconclusive: true, error: 'Probe agent unreachable' }),
  ]);
  assert.equal(v.status, 'degraded');
  assert.deepEqual(v.inconclusiveRegions, ['ap-northeast']);
  assert.equal(v.coverageOk, false);
});

test('failures outside the simultaneity window do not count', () => {
  const v = evalQ([
    r('us-east', 'down'),
    r('eu-central', 'down'),
    r('ap-northeast', 'down', { finishedAtMs: T0 + WINDOW + 1 }),
  ]);
  assert.equal(v.status, 'degraded');
  assert.deepEqual(v.inconclusiveRegions, ['ap-northeast']);
});

test('the same region cannot vote twice', () => {
  const v = evalQ([r('us-east', 'down'), r('us-east', 'down'), r('us-east', 'down')]);
  assert.notEqual(v.status, 'down');
});

test('all healthy => UP with averaged latency', () => {
  const v = evalQ([
    r('us-east', 'up', { latencyMs: 100 }),
    r('eu-central', 'up', { latencyMs: 200 }),
    r('ap-northeast', 'up', { latencyMs: 300 }),
  ]);
  assert.equal(v.status, 'up');
  assert.equal(v.latencyMs, 200);
  assert.equal(v.error, '');
});

test('slow region => DEGRADED, not DOWN', () => {
  const v = evalQ([r('us-east', 'up'), r('eu-central', 'degraded', { error: 'Elevated latency (3100 ms)' }), r('ap-northeast', 'up')]);
  assert.equal(v.status, 'degraded');
});

test('ensureMinRegions pads to 3, dedupes and drops unknown codes', () => {
  assert.deepEqual(ensureMinRegions([]), ['us-east', 'eu-central', 'ap-northeast']);
  assert.deepEqual(ensureMinRegions(['sa-east', 'sa-east', 'mars-1']), ['sa-east', 'us-east', 'eu-central']);
  assert.equal(ensureMinRegions(['us-east', 'us-west', 'eu-central', 'eu-west', 'ap-northeast', 'ap-southeast', 'sa-east']).length, 7);
});

test('region summary marks local fallback and inconclusive regions', () => {
  const s = formatRegionSummary([r('us-east', 'up', { source: 'local' }), r('eu-central', 'down', { inconclusive: true })]);
  assert.equal(s, 'us-east: 200 (120ms) [local] · eu-central: N/A');
});

test('SSL milestones: first alert at exactly 30 days', () => {
  assert.equal(computeSslMilestone('valid', 31), 0);
  assert.equal(computeSslMilestone('expiring_soon', 30), 30);
  assert.equal(computeSslMilestone('expiring_soon', 16), 30);
  assert.equal(computeSslMilestone('expiring_soon', 15), 15);
  assert.equal(computeSslMilestone('expiring_soon', 8), 15);
  assert.equal(computeSslMilestone('expiring_soon', 7), 7);
  assert.equal(computeSslMilestone('expiring_soon', 1), 7);
  assert.equal(computeSslMilestone('expiring_soon', 0), 7);
  assert.equal(computeSslMilestone('expired', -2), -1);
  assert.equal(computeSslMilestone('invalid', 200), -1);
  assert.equal(computeSslMilestone('unknown', 5), 0);
});

test('SSL alerts fire once per milestone across a full daily lifecycle, and re-arm after renewal', () => {
  let prev: SslAlertMilestone = 0;
  const sent: number[] = [];
  // One scan per day from 45 days out to expiry, then renewed.
  for (let days = 45; days >= -1; days--) {
    const status = days < 0 ? 'expired' : days <= 30 ? 'expiring_soon' : 'valid';
    const d = decideSslAlert(prev, { sslStatus: status, milestone: computeSslMilestone(status, days) });
    if (d.sendAlert) sent.push(days);
    prev = d.nextMilestone;
  }
  assert.deepEqual(sent, [30, 15, 7, -1]);

  // Renewal: 90 days left re-arms; a later timeout does not change state.
  let d = decideSslAlert(prev, { sslStatus: 'valid', milestone: 0 });
  assert.equal(d.sendAlert, false);
  assert.equal(d.nextMilestone, 0);
  d = decideSslAlert(0, { sslStatus: 'unknown', milestone: 0 });
  assert.equal(d.nextMilestone, 0);
  d = decideSslAlert(15, { sslStatus: 'unknown', milestone: 0 });
  assert.equal(d.nextMilestone, 15);
});

test('SSL: replacement cert after expiry that is already inside 30 days alerts again', () => {
  const d = decideSslAlert(-1, { sslStatus: 'expiring_soon', milestone: 30 });
  assert.deepEqual(d, { sendAlert: true, nextMilestone: 30 });
});

test('SSL: first seen at 10 days left sends the 15-day alert once', () => {
  const a = decideSslAlert(0, { sslStatus: 'expiring_soon', milestone: 15 });
  assert.deepEqual(a, { sendAlert: true, nextMilestone: 15 });
  const b = decideSslAlert(15, { sslStatus: 'expiring_soon', milestone: 15 });
  assert.equal(b.sendAlert, false);
});
