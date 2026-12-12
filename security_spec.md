# Security Specification — PulseGuard Uptime Monitor

## 1. Data Invariants

1. **Ownership & Verified Identity**: Every private document in `/users/{userId}`, `/monitors/{monitorId}`, `/monitors/{monitorId}/checks/{checkId}`, `/incidents/{incidentId}`, `/integrations/{integrationId}`, `/alert_logs/{logId}`, and `/api_tokens/{tokenId}` MUST belong to `request.auth.uid` with `request.auth.token.email_verified == true`.
2. **Master Gate Relational Sync**: A `MonitorCheck` in `/monitors/{monitorId}/checks/{checkId}` cannot exist or be accessed unless its parent `/monitors/{monitorId}` exists and is owned by `request.auth.uid`. An `Incident` cannot be created unless its referenced `monitorId` exists and is owned by `request.auth.uid`. A `ScrapeFeed` in `/scrape_feeds/{tokenHash}` cannot be created unless its parent `/api_tokens/{tokenId}` exists, is owned by `request.auth.uid`, and matches `tokenHash`.
3. **PII Isolation & Secret Hashing**: User emails (`/users/{userId}`) and notification targets such as SMS phone numbers and webhook secrets (`/integrations/{integrationId}`) are strictly owner-only on read and write. Plaintext API tokens are never stored in Firestore; `/api_tokens/{tokenId}` stores only the SHA-256 digest and prefix for owner management, while `/scrape_feeds/{tokenHash}` disables `list` queries and serves non-PII metric snapshots only for unrevoked 256-bit token hashes. Public status collections (`/public_status/{monitorId}` and `/public_workspaces/{ownerId}`) contain zero PII and allow reads only when `isPublic == true`.
4. **Immutable Ownership & Timestamps**: `ownerId` and `createdAt` cannot be modified after creation. `createdAt` must equal `request.time` on creation, and `updatedAt` must equal `request.time` on both creation and update.
5. **Terminal State Locking**: Once an `/incidents/{incidentId}` document reaches `status == 'resolved'`, or an `/api_tokens/{tokenId}` reaches `status == 'revoked'`, or a `/scrape_feeds/{tokenHash}` reaches `revoked == true`, it cannot be reverted.
6. **Strict Key & Size Guards**: Every document enforces `keys().hasAll(...) && keys().hasOnly(...)` on creation and `affectedKeys().hasOnly(...)` on action-scoped updates. Every string has an explicit `.size()` bound, hex colors match `^#[0-9a-fA-F]{6}$`, and every path ID matches `^[a-zA-Z0-9_-]+$` (or `^[a-f0-9]{64}$` for SHA-256 feed hashes).

## 2. The "Dirty Dozen" Adversarial Payloads

1. **Identity Spoofing on Monitor Create**: Authenticated user `attacker` creates `/monitors/m1` with `ownerId: "victim"`. -> `PERMISSION_DENIED`.
2. **Unverified Email Write**: Authenticated user with `email_verified: false` attempts to create `/monitors/m1`. -> `PERMISSION_DENIED`.
3. **Shadow Field Injection on Monitor**: Owner creates `/monitors/m1` including extra ghost field `isAdmin: true`. -> `PERMISSION_DENIED`.
4. **ID Poisoning**: Owner tries to read/write `/monitors/../../../etc/passwd` or a 200-char invalid ID. -> `PERMISSION_DENIED`.
5. **Orphaned Incident Create**: Attacker creates `/incidents/i1` referencing `monitorId: "victim_monitor"` owned by another user. -> `PERMISSION_DENIED`.
6. **Terminal State Tampering**: Owner attempts to update `/incidents/i1` after `status` is already `'resolved'` to alter `durationSec` or reopen it. -> `PERMISSION_DENIED`.
7. **Timestamp Forgery**: Owner creates `/monitors/m1` with client-supplied `createdAt` in the past instead of `request.time`. -> `PERMISSION_DENIED`.
8. **Immutable Owner Swap**: Owner attempts to update `/monitors/m1` changing `ownerId` to another UID. -> `PERMISSION_DENIED`.
9. **PII Read Leak on Integrations**: Authenticated `attacker` attempts `get` or `list` on `/integrations` belonging to `victim` to steal SMS phone numbers or Slack webhook URLs. -> `PERMISSION_DENIED`.
10. **Array Exhaustion on Integration Events**: Owner creates `/integrations/int1` with 20 elements in `events` or non-allowlisted event `'admin_override'`. -> `PERMISSION_DENIED`.
11. **Public Status PII Injection**: Owner attempts to write an extra `phoneNumber` or `email` field into `/public_status/m1`. -> `PERMISSION_DENIED`.
12. **Blanket List Query Scraping**: Authenticated `attacker` queries `/incidents` or `/monitors` without filtering `where('ownerId', '==', attackerUid)`. -> `PERMISSION_DENIED`.
