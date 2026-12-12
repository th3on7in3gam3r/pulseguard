// Firebase Admin initialisation for server-side jobs (scheduler, daily SSL sweep).
// Admin writes bypass Firestore security rules, so this module must never be
// imported from client components.

import { cert, getApps, initializeApp, applicationDefault, type App } from 'firebase-admin/app';
import { getFirestore, type Firestore } from 'firebase-admin/firestore';
import firebaseConfig from '../../firebase-applet-config.json';

let cached: Firestore | null = null;

function readServiceAccount(): Record<string, string> | null {
  const raw = (process.env.FIREBASE_SERVICE_ACCOUNT || '').trim();
  if (!raw) return null;
  const json = raw.startsWith('{') ? raw : Buffer.from(raw, 'base64').toString('utf8');
  const parsed = JSON.parse(json) as Record<string, string>;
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
