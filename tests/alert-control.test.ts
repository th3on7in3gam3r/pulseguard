import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  MUTE_FOREVER_MS,
  alertSuppression,
  decideDownAlert,
  describeRecoveryWithoutAlert,
  downAlertWasSent,
  isMonitorMuted,
  pendingAlertSummary,
} from '@/lib/monitoring-core';
import { parseQuickUrl } from '@/lib/quick-add';
import { isEmailAllowed } from '@/lib/server/allowlist';

const NOW = 1_800_000_000_000;

test('mute: active until the timestamp, "forever" stays muted', () => {
  assert.equal(isMonitorMuted(0, NOW), false);
  assert.equal(isMonitorMuted(NOW + 1000, NOW), true);
  assert.equal(isMonitorMuted(NOW - 1, NOW), false);
  assert.equal(isMonitorMuted(MUTE_FOREVER_MS, NOW), true);
  assert.equal(alertSuppression({ nowMs: NOW, mutedUntilMs: MUTE_FOREVER_MS }), 'Muted (until unmuted)');
  assert.match(String(alertSuppression({ nowMs: NOW, mutedUntilMs: NOW + 3_600_000 })), /^Muted until 2027-/);
});

test('maintenance suppression wins over mute and names the window', () => {
  assert.equal(
    alertSuppression({ nowMs: NOW, mutedUntilMs: NOW + 1000, maintenance: { title: 'Deploy', suppressAlerts: true } }),
    'Alerts paused (Deploy)'
  );
  assert.equal(alertSuppression({ nowMs: NOW, maintenance: { title: 'Banner only', suppressAlerts: false } }), null);
});

test('no delay, nothing suppressing => alert immediately', () => {
  assert.deepEqual(decideDownAlert({ isNewIncident: true, startedAtMs: NOW, nowMs: NOW, alertDelaySec: 0, suppression: null }), {
    action: 'send',
  });
});

test('delay: new incident is held as pending, released once the delay elapses', () => {
  const first = decideDownAlert({ isNewIncident: true, startedAtMs: NOW, nowMs: NOW, alertDelaySec: 300, suppression: null });
  assert.equal(first.action, 'hold');
  const summary = (first as { summary: string }).summary;
  assert.equal(summary, pendingAlertSummary(300));
  assert.equal(decideDownAlert({ isNewIncident: false, currentSummary: summary, startedAtMs: NOW, nowMs: NOW + 120_000, alertDelaySec: 300, suppression: null }).action, 'none');
  assert.equal(decideDownAlert({ isNewIncident: false, currentSummary: summary, startedAtMs: NOW, nowMs: NOW + 300_000, alertDelaySec: 300, suppression: null }).action, 'send');
});

test('already alerted incident never re-sends a DOWN alert', () => {
  const d = decideDownAlert({ isNewIncident: false, currentSummary: 'SMS (sent)', startedAtMs: NOW, nowMs: NOW + 9e6, alertDelaySec: 0, suppression: null });
  assert.equal(d.action, 'none');
});

test('muted outage: held; still down after unmute => alert goes out', () => {
  const held = decideDownAlert({ isNewIncident: true, startedAtMs: NOW, nowMs: NOW, alertDelaySec: 0, suppression: 'Muted until x' });
  assert.deepEqual(held, { action: 'hold', summary: 'Muted until x' });
  assert.equal(decideDownAlert({ isNewIncident: false, currentSummary: 'Muted until x', startedAtMs: NOW, nowMs: NOW + 60_000, alertDelaySec: 0, suppression: 'Muted until x' }).action, 'none');
  assert.equal(decideDownAlert({ isNewIncident: false, currentSummary: 'Muted until x', startedAtMs: NOW, nowMs: NOW + 60_000, alertDelaySec: 0, suppression: null }).action, 'send');
});

test('recovery alert only if a DOWN alert was actually sent', () => {
  assert.equal(downAlertWasSent('SMS (sent), SLACK (failed)'), true);
  assert.equal(downAlertWasSent(pendingAlertSummary(120)), false);
  assert.equal(downAlertWasSent('Alerts paused (Deploy)'), false);
  assert.equal(downAlertWasSent('Muted (until unmuted)'), false);
  assert.equal(downAlertWasSent('No active channels'), false);
  assert.match(describeRecoveryWithoutAlert(pendingAlertSummary(120), 45), /within alert delay — no alerts sent/);
});

test('quick add: bare domains, paths and junk', () => {
  assert.deepEqual(parseQuickUrl('biblefunland.com'), { url: 'https://biblefunland.com/', name: 'biblefunland.com' });
  assert.deepEqual(parseQuickUrl('  https://www.example.com/health '), { url: 'https://www.example.com/health', name: 'example.com/health' });
  assert.deepEqual(parseQuickUrl('http://api.example.org'), { url: 'http://api.example.org/', name: 'api.example.org' });
  assert.ok('error' in parseQuickUrl('localhost'));
  assert.ok('error' in parseQuickUrl(''));
  assert.ok('error' in parseQuickUrl('not a url at all'));
});

test('allowlist: unset = open, set = case-insensitive exact match', () => {
  assert.equal(isEmailAllowed('a@b.com', {} as NodeJS.ProcessEnv), true);
  const env = { ALLOWED_EMAILS: 'Me@Example.com, partner@example.com' } as unknown as NodeJS.ProcessEnv;
  assert.equal(isEmailAllowed('me@example.com', env), true);
  assert.equal(isEmailAllowed('PARTNER@example.com', env), true);
  assert.equal(isEmailAllowed('stranger@example.com', env), false);
  assert.equal(isEmailAllowed('', env), false);
});
