/**
 * Security Rules Specification & Adversarial Payload Matrix
 * Verifies all 12 Dirty Dozen invariants against firestore.rules constraints.
 */

export interface AdversarialTestCase {
  id: string;
  name: string;
  collectionPath: string;
  operation: 'get' | 'list' | 'create' | 'update' | 'delete';
  actor: { uid: string; emailVerified: boolean } | null;
  payload?: Record<string, unknown>;
  expectedResult: 'PERMISSION_DENIED';
  violatedInvariant: string;
}

export const DIRTY_DOZEN_PAYLOADS: AdversarialTestCase[] = [
  {
    id: 'DD-01',
    name: 'Identity Spoofing on Monitor Create',
    collectionPath: 'monitors/mon_spoof',
    operation: 'create',
    actor: { uid: 'attacker_uid', emailVerified: true },
    payload: { ownerId: 'victim_uid', name: 'Spoofed', url: 'https://example.com' },
    expectedResult: 'PERMISSION_DENIED',
    violatedInvariant: 'ownerId == request.auth.uid',
  },
  {
    id: 'DD-02',
    name: 'Unverified Email Write',
    collectionPath: 'monitors/mon_unverified',
    operation: 'create',
    actor: { uid: 'user_unverified', emailVerified: false },
    payload: { ownerId: 'user_unverified', name: 'Site', url: 'https://example.com' },
    expectedResult: 'PERMISSION_DENIED',
    violatedInvariant: 'request.auth.token.email_verified == true',
  },
  {
    id: 'DD-03',
    name: 'Shadow Field Injection on Monitor',
    collectionPath: 'monitors/mon_shadow',
    operation: 'create',
    actor: { uid: 'owner_uid', emailVerified: true },
    payload: { ownerId: 'owner_uid', name: 'Site', url: 'https://example.com', isAdmin: true },
    expectedResult: 'PERMISSION_DENIED',
    violatedInvariant: 'keys().hasOnly(...) blocks shadow fields',
  },
  {
    id: 'DD-04',
    name: 'Path Variable ID Poisoning',
    collectionPath: 'monitors/invalid$id$with$symbols',
    operation: 'get',
    actor: { uid: 'owner_uid', emailVerified: true },
    expectedResult: 'PERMISSION_DENIED',
    violatedInvariant: 'isValidId(monitorId)',
  },
  {
    id: 'DD-05',
    name: 'Orphaned Incident Referencing Victim Monitor',
    collectionPath: 'incidents/inc_orphan',
    operation: 'create',
    actor: { uid: 'attacker_uid', emailVerified: true },
    payload: { ownerId: 'attacker_uid', monitorId: 'victim_mon_1', status: 'down' },
    expectedResult: 'PERMISSION_DENIED',
    violatedInvariant: 'Parent monitor ownership verified via get()',
  },
  {
    id: 'DD-06',
    name: 'Terminal State Tampering on Resolved Incident',
    collectionPath: 'incidents/inc_resolved',
    operation: 'update',
    actor: { uid: 'owner_uid', emailVerified: true },
    payload: { status: 'down', durationSec: 0 },
    expectedResult: 'PERMISSION_DENIED',
    violatedInvariant: "existing().status != 'resolved'",
  },
  {
    id: 'DD-07',
    name: 'Client Timestamp Forgery',
    collectionPath: 'monitors/mon_time',
    operation: 'create',
    actor: { uid: 'owner_uid', emailVerified: true },
    payload: { ownerId: 'owner_uid', createdAt: '2020-01-01T00:00:00Z' },
    expectedResult: 'PERMISSION_DENIED',
    violatedInvariant: 'incoming().createdAt == request.time',
  },
  {
    id: 'DD-08',
    name: 'Immutable OwnerId Swap on Update',
    collectionPath: 'monitors/mon_1',
    operation: 'update',
    actor: { uid: 'owner_uid', emailVerified: true },
    payload: { ownerId: 'other_uid' },
    expectedResult: 'PERMISSION_DENIED',
    violatedInvariant: 'incoming().ownerId == existing().ownerId',
  },
  {
    id: 'DD-09',
    name: 'Cross-Tenant Integration PII Read',
    collectionPath: 'integrations/victim_sms',
    operation: 'get',
    actor: { uid: 'attacker_uid', emailVerified: true },
    expectedResult: 'PERMISSION_DENIED',
    violatedInvariant: 'existing().ownerId == request.auth.uid',
  },
  {
    id: 'DD-10',
    name: 'Array Exhaustion / Invalid Event on Integration',
    collectionPath: 'integrations/int_bad',
    operation: 'create',
    actor: { uid: 'owner_uid', emailVerified: true },
    payload: { ownerId: 'owner_uid', events: ['down', 'hack_event'] },
    expectedResult: 'PERMISSION_DENIED',
    violatedInvariant: "events.hasOnly(['down', 'recovery', 'degraded']) && events.size() <= 3",
  },
  {
    id: 'DD-11',
    name: 'PII Field Injection into Public Status',
    collectionPath: 'public_status/mon_1',
    operation: 'create',
    actor: { uid: 'owner_uid', emailVerified: true },
    payload: { ownerId: 'owner_uid', phone: '+15551234567', isPublic: true },
    expectedResult: 'PERMISSION_DENIED',
    violatedInvariant: 'PublicStatus keys().hasOnly(...) forbids PII',
  },
  {
    id: 'DD-12',
    name: 'Unscoped Blanket List Query on Incidents',
    collectionPath: 'incidents',
    operation: 'list',
    actor: { uid: 'attacker_uid', emailVerified: true },
    expectedResult: 'PERMISSION_DENIED',
    violatedInvariant: 'resource.data.ownerId == request.auth.uid',
  },
  {
    id: 'DD-13',
    name: 'Re-activating a Revoked API Token',
    collectionPath: 'api_tokens/tok_revoked',
    operation: 'update',
    actor: { uid: 'owner_uid', emailVerified: true },
    payload: { status: 'active' },
    expectedResult: 'PERMISSION_DENIED',
    violatedInvariant: "existing().status == 'active' && incoming().status == 'revoked'",
  },
  {
    id: 'DD-14',
    name: 'Unauthenticated List Query on Scrape Feeds',
    collectionPath: 'scrape_feeds',
    operation: 'list',
    actor: null,
    expectedResult: 'PERMISSION_DENIED',
    violatedInvariant: 'allow list: if false on scrape_feeds',
  },
];
