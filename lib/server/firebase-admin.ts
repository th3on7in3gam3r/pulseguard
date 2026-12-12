// Firebase Admin initialisation for server-side jobs (scheduler, daily SSL sweep).
// Admin writes bypass Firestore security rules, so this module must never be
// imported from client components.

import { cert, getApps, initializeApp, applicationDefault, type App } from 'firebase-admin/app';
import { getFirestore, type Firestore } from 'firebase-admin/firestore';
import firebaseConfig from '../../firebase-applet-config.json';

let cached: Firestore | null = null;

function readServiceAccount(): Record<string, string> | null {
  return parseServiceAccount(process.env.FIREBASE_SERVICE_ACCOUNT || '');
}

/**
 * Accepts the service account as raw JSON or base64 JSON, tolerating common
 * paste mistakes (surrounding quotes, a leading `FIREBASE_SERVICE_ACCOUNT=`,
 * whitespace/newlines inside base64). Throws a clear error otherwise — never
 * echoing the value itself.
 */
export function parseServiceAccount(input: string): Record<string, string> | null {
  let raw = input.trim();
  if (!raw) return null;
  raw = raw.replace(/^FIREBASE_SERVICE_ACCOUNT\s*=\s*/, '').trim();
  if ((raw.startsWith('"') && raw.endsWith('"')) || (raw.startsWith("'") && raw.endsWith("'"))) raw = raw.slice(1, -1).trim();
  const json = raw.startsWith('{') ? raw : Buffer.from(raw.replace(/\s+/g, ''), 'base64').toString('utf8').trim();
  let parsed: Record<string, string>;
  try {
    parsed = JSON.parse(json) as Record<string, string>;
  } catch {
    throw new Error(
      'FIREBASE_SERVICE_ACCOUNT is not valid: paste the service-account JSON file contents, or that JSON base64-encoded (one line, no quotes or variable name).'
    );
  }
  if (!parsed || typeof parsed !== 'object' || !parsed.private_key || !parsed.client_email) {
    throw new Error('FIREBASE_SERVICE_ACCOUNT is missing private_key/client_email — use the full service-account JSON key file.');
  }
  if (parsed.private_key) parsed.private_key = parsed.private_key.replace(/\\n/g, '\n');
  return parsed;
}

export function isAdminConfigured(): boolean {
  return Boolean(process.env.FIREBASE_SERVICE_ACCOUNT?.trim() || process.env.GOOGLE_APPLICATION_CREDENTIALS?.trim());
}

/**
 * Admin Firestore handle bound to the same (named) database the web app uses.
 * Credentials: FIREBASE_SERVICE_ACCOUNT (JSON or base64 JSON), or
 * GOOGLE_APPLICATION_CREDENTIALS / workload identity on Google Cloud.
 */
/** Test hook: inject an in-memory Firestore double. */
export function __setAdminDbForTests(db: Firestore | null) {
  cached = db;
}

export function adminDb(): Firestore {
  if (cached) return cached;
  let app: App;
  if (getApps().length) {
    app = getApps()[0];
  } else {
    const sa = readServiceAccount();
    app = initializeApp({
      credential: sa ? cert(sa as Parameters<typeof cert>[0]) : applicationDefault(),
      projectId: process.env.FIREBASE_PROJECT_ID || firebaseConfig.projectId,
    });
  }
  const databaseId = process.env.FIREBASE_DATABASE_ID || firebaseConfig.firestoreDatabaseId || '(default)';
  cached = databaseId === '(default)' ? getFirestore(app) : getFirestore(app, databaseId);
  return cached;
}
