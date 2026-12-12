// Live TLS inspection against real hosts (needs outbound internet).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { inspectSslCertificate } from '@/lib/ssl-check';

test('reads validity, issuer, subject and expiry from a real certificate', async () => {
  const r = await inspectSslCertificate('https://registry.npmjs.org/', 30);
  assert.ok(['valid', 'expiring_soon'].includes(r.sslStatus), `${r.sslStatus}: ${r.sslError}`);
  assert.ok(r.sslIssuer && r.sslIssuer !== 'Unknown CA');
  assert.ok(r.sslSubject);
  assert.ok(r.sslExpiresAtMs > Date.now());
  assert.ok(r.sslValidFromMs > 0 && r.sslValidFromMs < Date.now());
  assert.equal(r.sslDaysRemaining, Math.floor((r.sslExpiresAtMs - Date.now()) / 86_400_000));
  console.log(`    registry.npmjs.org → ${r.sslIssuer}, expires ${new Date(r.sslExpiresAtMs).toISOString().slice(0, 10)} (${r.sslDaysRemaining}d)`);
});

test('plain HTTP is reported as not_https, never alerted', async () => {
  const r = await inspectSslCertificate('http://registry.npmjs.org/', 30);
  assert.equal(r.sslStatus, 'not_https');
  assert.equal(r.milestone, 0);
});

test('unreachable host is "unknown", not a false "invalid certificate" alert', async () => {
  const r = await inspectSslCertificate('https://pulseguard-nonexistent-host-zz9.example/', 30);
  assert.equal(r.sslStatus, 'unknown');
  assert.equal(r.milestone, 0);
});
