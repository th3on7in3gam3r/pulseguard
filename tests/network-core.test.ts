import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  canonicalAgentRequest,
  computeHealthScore,
  deviceIdentityKey,
  estimateCategory,
  ipInCidr,
  isAgentOffline,
  isPrivateCidr,
  isRandomizedMac,
  normalizeMac,
  parseCidr,
  validateScanCidr,
  vendorFromLookup,
} from '@/lib/network/core';

test('CIDR parsing normalises and checks membership', () => {
  assert.deepEqual(parseCidr('192.168.1.77/24'), { cidr: '192.168.1.0/24', network: 3232235776, prefix: 24, size: 256 });
  assert.equal(parseCidr('300.1.1.1/24'), null);
  assert.equal(parseCidr('192.168.1.0'), null);
  assert.ok(ipInCidr('192.168.1.200', '192.168.1.0/24'));
  assert.ok(!ipInCidr('192.168.2.1', '192.168.1.0/24'));
  assert.ok(ipInCidr('10.1.2.3', '10.0.0.0/8'));
});

test('only private ranges of /22 or smaller can be authorised for scanning', () => {
  assert.deepEqual(validateScanCidr('192.168.1.5/24'), { ok: true, cidr: '192.168.1.0/24' });
  assert.equal(validateScanCidr('10.0.0.0/22').ok, true);
  assert.equal(validateScanCidr('10.0.0.0/21').ok, false, 'too large');
  assert.equal(validateScanCidr('8.8.8.0/24').ok, false, 'public range');
  assert.equal(validateScanCidr('172.32.0.0/24').ok, false, 'just outside 172.16/12');
  assert.equal(validateScanCidr('nonsense').ok, false);
  assert.ok(isPrivateCidr('100.64.10.0/24'));
});

test('MAC normalisation and randomised (private) address detection', () => {
  assert.equal(normalizeMac('A4-2B-B0-1:2:3'), 'a4:2b:b0:01:02:03');
  assert.equal(normalizeMac('a:b:c:d:e:f'), '0a:0b:0c:0d:0e:0f');
  assert.equal(normalizeMac('ff:ff:ff:ff:ff:ff'), '');
  assert.equal(normalizeMac('(incomplete)'), '');
  assert.equal(isRandomizedMac('da:a1:19:00:00:01'), true); // 0xda has the local bit
  assert.equal(isRandomizedMac('a4:2b:b0:00:00:01'), false);
  assert.equal(deviceIdentityKey('192.168.1.9', 'a4:2b:b0:00:00:01'), 'mac:a4:2b:b0:00:00:01');
  assert.equal(deviceIdentityKey('192.168.1.9', ''), 'ip:192.168.1.9');
});

test('vendor: confirmed from the IEEE registry, never invented for private MACs', () => {
  const lookup = (p: string) => (p === 'A42BB0' ? 'TP-LINK' : undefined);
  assert.deepEqual(vendorFromLookup('a4:2b:b0:00:00:01', lookup).source, 'confirmed');
  assert.equal(vendorFromLookup('da:a1:19:00:00:01', lookup).value, 'Private address');
  assert.equal(vendorFromLookup('da:a1:19:00:00:01', lookup).source, 'estimated');
  assert.equal(vendorFromLookup('', lookup).value, 'Unknown');
});

test('category: gateway is confirmed, everything else is an estimate with a reason', () => {
  const base = { gatewayIp: '192.168.1.1', vendor: 'Unknown', hostname: '', openPorts: [] as number[] };
  const gw = estimateCategory({ ...base, ip: '192.168.1.1' });
  assert.equal(gw.value, 'router');
  assert.equal(gw.source, 'confirmed');
  assert.equal(estimateCategory({ ...base, ip: '192.168.1.30', openPorts: [9100] }).value, 'printer');
  assert.equal(estimateCategory({ ...base, ip: '192.168.1.31', hostname: 'Jerless-iPhone.local' }).value, 'mobile');
  assert.equal(estimateCategory({ ...base, ip: '192.168.1.32', openPorts: [8009] }).value, 'tv_media');
  assert.equal(estimateCategory({ ...base, ip: '192.168.1.33', vendor: 'Espressif Inc.' }).value, 'iot');
  assert.equal(estimateCategory({ ...base, ip: '192.168.1.34', openPorts: [3389] }).value, 'computer');
  const unknown = estimateCategory({ ...base, ip: '192.168.1.35' });
  assert.equal(unknown.value, 'unknown');
  assert.equal(unknown.source, 'estimated');
  for (const c of [unknown, gw]) assert.ok(c.basis.length > 5);
});

test('health score: 100 when healthy, explains every deduction, null without data', () => {
  const healthy = computeHealthScore({ agentOnline: true, availabilityPct: 100, latencyP95Ms: 40, lossPct: 0, newUnknownDevices: 0, openHighSeverityEvents: 0 });
  assert.deepEqual(healthy, { score: 100, parts: [] });
  const rough = computeHealthScore({ agentOnline: true, availabilityPct: 90, latencyP95Ms: 350, lossPct: 3, newUnknownDevices: 1, openHighSeverityEvents: 0 });
  assert.equal(rough.score, 100 - 15 - 10 - 12 - 5);
  assert.equal(rough.parts.length, 4);
  assert.deepEqual(computeHealthScore({ agentOnline: false, availabilityPct: null, latencyP95Ms: null, lossPct: null, newUnknownDevices: 0, openHighSeverityEvents: 0 }), { score: null, parts: [] });
});

test('agent offline after 3 missed heartbeats (min 3 minutes)', () => {
  assert.equal(isAgentOffline(0, 60, 179_000), false);
  assert.equal(isAgentOffline(0, 60, 181_000), true);
  assert.equal(isAgentOffline(0, 120, 300_000), false);
});

test('canonical signing string matches the Go agent format', () => {
  assert.equal(canonicalAgentRequest('post', '/api/agent/v1/heartbeat', '1700000000000', 'abc', 'ff'), 'POST\n/api/agent/v1/heartbeat\n1700000000000\nabc\nff');
});
