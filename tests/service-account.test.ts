import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseServiceAccount } from '@/lib/server/firebase-admin';

const sa = { type: 'service_account', client_email: 'x@p.iam.gserviceaccount.com', private_key: '-----BEGIN PRIVATE KEY-----\\nabc\\n-----END PRIVATE KEY-----\\n' };
const json = JSON.stringify(sa);
const b64 = Buffer.from(json).toString('base64');

test('parses raw JSON and base64 JSON', () => {
  assert.equal(parseServiceAccount(json)?.client_email, sa.client_email);
  assert.equal(parseServiceAccount(b64)?.client_email, sa.client_email);
  assert.ok(parseServiceAccount(b64)?.private_key.includes('\n'));
});

test('tolerates common paste mistakes', () => {
  for (const v of [`"${b64}"`, `'${json}'`, `FIREBASE_SERVICE_ACCOUNT=${b64}`, `  ${b64.slice(0, 40)}\n${b64.slice(40)}  `]) {
    assert.equal(parseServiceAccount(v)?.client_email, sa.client_email, v.slice(0, 30));
  }
});

test('empty is null; garbage throws a clear error without echoing the value', () => {
  assert.equal(parseServiceAccount('  '), null);
  assert.throws(() => parseServiceAccount('not-a-key-SECRETVALUE'), (e: Error) => e.message.startsWith('FIREBASE_SERVICE_ACCOUNT is not valid') && !e.message.includes('SECRETVALUE'));
  assert.throws(() => parseServiceAccount('{"type":"x"}'), /missing private_key/);
});
