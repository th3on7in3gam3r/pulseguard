# PulseGuard Uptime

Website uptime and SSL monitoring with multi-region outage confirmation, incidents, public status pages and alerts by SMS, Slack, PagerDuty and signed webhooks.

Next.js 15 + Firebase (Auth + Firestore). Originally generated in Google AI Studio; this version adds real multi-region probing, a server-side scheduler and daily SSL certificate monitoring.

## How it works

```
                    every minute                         once a day
cron ─────────► /api/cron/tick                cron ─────► /api/cron/ssl
                     │                                         │
                     ▼                                         ▼
          probe all regions at once                 TLS-inspect every HTTPS monitor
   ┌──────────┬──────────┬──────────┐               (validity, issuer, expiry)
   ▼          ▼          ▼          ▼                          │
 agent      agent      agent      agent …                      ▼
 Virginia   Frankfurt  Tokyo      São Paulo        alert at 30 / 15 / 7 days + on expiry
   └──────────┴────┬─────┴──────────┘
                   ▼
   DOWN only if ≥ 3 regions failed in the same round
   1–2 regions failing → "degraded (unconfirmed)", no incident
                   ▼
   incidents · alerts · status page · Firestore
```

### Multi-region downtime confirmation

- Every monitor probes from **at least 3 regions** (up to 7: US East, US West, EU Central, EU West, AP Northeast, AP Southeast, SA East).
- All regions are probed **simultaneously**. A region's result only counts if it finishes inside the round's window (2 × timeout + 5 s).
- Each region retries once before reporting failure, so a single dropped packet never counts.
- **Downtime is confirmed only when ≥ 3 distinct regions fail in the same round.** 1–2 failing regions are reported as *degraded* with an `Unconfirmed: …` explanation, with no incident and no DOWN alert.
- A region whose probe agent is unreachable, times out, or answers from the wrong region (each agent attests its own location) is **inconclusive**. It can neither confirm nor rule out an outage.

### SSL certificate monitoring

- Each HTTPS monitor's certificate is inspected at least **once every 24 hours**: chain validity, hostname match, self-signed detection, issuer, subject, valid-from and expiration date.
- Alerts go to every channel subscribed to **SSL expiry** at **30 days** before expiry, then 15 and 7 days, then once more if it expires or becomes invalid. Each fires once per certificate; a renewal re-arms them.
- Connection failures (site down, DNS) are reported as `unknown`. They never trigger a false "invalid certificate" alert.
- **Check SSL Now** on the dashboard forces an immediate scan.

## Setup

### 1. Run locally

```bash
npm install
cp .env.example .env.local     # fill in what you need
npm run dev
```

With no agents configured, every region is probed from the app server itself and labelled **[local]** on the dashboard. That's fine for development, but those aren't independent locations.

### 2. Deploy the probe agents (real multi-region)

The agent lives in `probe-agent/`: one file, no dependencies, Node ≥ 20. Requests from the app are HMAC-signed, so only your app can use it.

**Option A: one Fly.io app, one Machine per region (recommended)**

```bash
cd probe-agent
fly launch --no-deploy --copy-config --name pulseguard-probe-<yourname>
fly secrets set PROBE_AGENT_SECRET="$(openssl rand -hex 32)"   # keep this value
fly deploy
fly scale count 7 --region iad,sjc,fra,lhr,nrt,sin,gru --max-per-region 1
```

Then in the app's environment:

```
PROBE_AGENT_SECRET=<same value>
PROBE_AGENT_URL=https://pulseguard-probe-<yourname>.fly.dev
PROBE_REQUIRE_AGENTS=true
```

The app pins each request to its region with the `fly-force-region` header, and each Machine reports its `FLY_REGION`, so a misrouted probe is discarded rather than counted. To use fewer regions, scale only those, e.g. `--region iad,fra,nrt`. Monitors should then only select those regions.

| PulseGuard region | Fly region |
|---|---|
| us-east | iad (Virginia) |
| us-west | sjc (San Jose) |
| eu-central | fra (Frankfurt) |
| eu-west | lhr (London) |
| ap-northeast | nrt (Tokyo) |
| ap-southeast | sin (Singapore) |
| sa-east | gru (São Paulo) |

**Option B: any host per region** (Render, Railway, a VPS, …). Run `node server.mjs` (or the Dockerfile) with `PROBE_AGENT_SECRET` and `PROBE_REGION=<region code>`, then list them:

```
PROBE_AGENTS={"us-east":"https://probe-va.example.com","eu-central":"https://probe-de.example.com","ap-northeast":"https://probe-jp.example.com"}
```

Check an agent: `curl https://<agent>/health` → `{"ok":true,"region":"eu-central",…}`.

### 3. Turn on the server-side scheduler

Without this, checks only run while a dashboard tab is open.

1. Firebase console → Project settings → Service accounts → **Generate new private key**. Put the JSON (one line, or base64) in `FIREBASE_SERVICE_ACCOUNT`.
2. Set `CRON_SECRET` to a random string (16+ chars).
3. Schedule the two endpoints:

| Endpoint | Schedule | What it does |
|---|---|---|
| `/api/cron/tick` | every minute | runs every monitor whose interval has elapsed (30 s retry while down) |
| `/api/cron/ssl` | daily | SSL sweep and 30/15/7-day alerts (`?force=1` rescans everything) |

Both accept `Authorization: Bearer <CRON_SECRET>` or `x-cron-secret: <CRON_SECRET>`.

- **Vercel (Pro):** `vercel.json` already schedules `/api/cron/tick` every minute and the SSL sweep daily — just set `CRON_SECRET`. On the Hobby plan, remove the tick entry (Hobby only allows daily crons) and use cron-job.org for it instead.
- **cron-job.org** (free, 1-minute): URL `https://<your-app>/api/cron/tick`, add header `x-cron-secret`.
- **GitHub Actions:** works for the daily sweep; its 5-minute minimum is too coarse for the tick.

4. Set `NEXT_PUBLIC_SERVER_SCHEDULER=true` and redeploy so open dashboards stop running their own check loop.

### 4. Deploy Firestore rules and indexes

The rules allow the 7 regions, require ≥ 3 regions when a monitor is created or edited, and allow the mute / alert-delay fields. The indexes make history load newest-first. `firebase.json` and `.firebaserc` already point at your project and database.

```bash
npx firebase login
npx firebase deploy --only firestore
```

Until the indexes finish building (a few minutes), the dashboard falls back to a slower query automatically.

### 5. Sign-in (email link + Google)

Firebase console → **Authentication → Sign-in method**:
1. Enable **Email/Password**, then turn on **Email link (passwordless sign-in)**.
2. Keep **Google** enabled if you want it.
3. **Settings → Authorized domains**: add your Vercel domain (and any custom domain).

On the sign-in screen, enter your email, tap the link in your inbox, and you stay signed in on that device. Set `ALLOWED_EMAILS` to make the instance private.

### 6. Optional: dead-man's switch

Create a free check at healthchecks.io with a 5-minute period, put its ping URL in `HEARTBEAT_URL`. Every scheduler run pings it; if PulseGuard stops running, healthchecks.io alerts you.

## Day-to-day

- **Quick add:** paste a URL at the top of Monitors → Add. Uses 3 regions, 60 s checks, daily SSL.
- **⋯ menu per monitor:** check now, test outage, mute (1h / 8h / 24h / 1 week / until unmuted), pause / resume, edit, delete (asks first).
- **Alert delay (Edit):** only send the DOWN alert if still down after 1–30 min. Blips that recover inside the delay are logged but send nothing — not even a recovery.
- **Severity:** Down = critical; SSL expiry and Degraded = warning; Recovery = info (sent only if you were told about the outage). Choose per channel which events it gets.
- **Alerts tab → Test all channels:** sends one labelled test to every enabled channel.
- **History tab:** incidents and alert deliveries by day, filter by monitor / type / 24h–30d, CSV export, failed deliveries highlighted.
- **System strip:** shows whether the scheduler ran recently, probe agent health, and the dead-man's switch. If the scheduler stalls for 3 minutes, an open dashboard takes over checking until it recovers.
- Old checks (>30 days) are deleted by the daily sweep.
- Add PulseGuard to your phone's home screen (Share → Add to Home Screen) for an app-like console.

## Network Intelligence (preview, Phase 1)

Built on the `feature/network-intelligence` branch, hidden unless both flags are on (see `.env.example`). Phase 1 adds:

- **Network workspace:** health score with its deductions, devices online / trusted / unknown, 24 h internet availability, latency and loss, security events, connected devices with confirmed vs estimated details and trust labels, and local agent management.
- **Local agent** (`agent/`, Go, standard library only): signed per-agent requests, one-time enrollment codes, heartbeats, discovery of authorised ranges only, commands, local pause, remote disconnect and emergency stop. See `agent/README.md`.
- **Alerts** through your existing channels for *New network device* and *Network agent offline*, deduplicated.
- **Security:** server-only writes (Firestore rules are read-only for browsers), org-scoped reads, explicit scan authorisation, replay protection, audit log, retention.

To try it on the branch's preview deployment:

1. Vercel → Settings → Environment Variables, **Preview only**: `NETWORK_INTELLIGENCE_ENABLED=true`, `NEXT_PUBLIC_NETWORK_INTELLIGENCE=true` (plus the existing variables ticked for Preview).
2. Firebase → Authentication → Authorized domains: add the preview domain.
3. Deploy the rules (additive: new read-only collections and two new alert event types): `npx firebase deploy --only firestore`.
4. Open the preview, go to **Network**, add your network and connect an agent.

## Tests

```bash
npm test            # web app + network API, incl. the Go agent end to end
npm run test:agent  # Go agent unit tests
```

48 tests, covering:

- quorum rules
- SSL alert lifecycle (alerts at exactly 30/15/7 days and on expiry, no repeats, re-arms after renewal)
- real probe agents started as separate processes (signature, replay and SSRF rejection, misrouted and dead agents)
- live TLS inspection
- the full server scheduler against an in-memory Firestore, checking every document it writes against the field rules in `firestore.rules`
- mute, alert delay, blip suppression, heartbeat, 30-day retention and the `ALLOWED_EMAILS` allowlist

The probe and SSL tests need outbound internet.

## Project map

| Path | Purpose |
|---|---|
| `probe-agent/` | Regional probe agent + shared probe logic (`probe-core.mjs`), Dockerfile, `fly.toml` |
| `lib/monitoring-core.ts` | Pure rules: region quorum, SSL milestones, maintenance windows |
| `lib/server/probe-network.ts` | Fans probes out to agents simultaneously, applies the quorum |
| `lib/server/monitor-runner.ts` | Server scheduler: checks, incidents, alerts, status page, SSL sweep |
| `lib/server/alert-delivery.ts` | SMS (Twilio), Slack, PagerDuty, signed webhooks |
| `lib/ssl-check.ts` | TLS certificate inspection |
| `app/api/cron/*` | Cron endpoints |
| `app/api/monitors/check` | On-demand multi-region check used by the dashboard |
| `lib/monitor-store.ts` | Browser-side Firestore access (dashboard) |
