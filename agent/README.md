# pg-agent — PulseGuard local network agent

A small command-line agent that discovers devices on a network **you own or administer** and reports them to your PulseGuard. This is the development / Linux agent. The signed macOS menu-bar app (Secure Enclave key, Wi-Fi details) comes later and reuses the same API.

- **Outbound HTTPS only.** No open ports, no root, no packet capture.
- **Scans only what you authorise** in PulseGuard → Network (private ranges, /22 or smaller).
- **Never sends passwords or traffic contents.** It sends IP, MAC, host names, which allow-listed ports answer, and connectivity timings.
- Its private key stays in `~/.pulseguard/agent.json` (permissions 600) and never leaves the computer.

## Install

Pick the build for your computer: `pg-agent-darwin-arm64` (Apple silicon Mac), `pg-agent-darwin-amd64` (Intel Mac) or `pg-agent-linux-amd64`. Or build it yourself (Go 1.23+, standard library only):

```bash
cd agent
go build -o pg-agent .
```

A downloaded binary on macOS must be made runnable once:

```bash
chmod +x pg-agent-darwin-arm64
xattr -d com.apple.quarantine pg-agent-darwin-arm64   # unsigned dev build
mv pg-agent-darwin-arm64 pg-agent
```

## Connect it

1. In PulseGuard → **Network**, add your network, then **Connect a computer** to get a one-time code (valid 15 minutes).
2. Pair:
   ```bash
   ./pg-agent enroll --server https://YOUR-PULSEGUARD --code ABCDE-FGHJK --name "Office Mac"
   ```
   On a **protected Vercel preview** deployment, add `--vercel-bypass <secret>` (Vercel → Project → Settings → Deployment Protection → Protection Bypass for Automation).
3. Run it:
   ```bash
   ./pg-agent run
   ```
4. Back in PulseGuard, tick "I own this network…" and **Authorise** the range it found. The first scan becomes the baseline; devices that join after it raise a "New device" event and alert.

macOS 15+ asks once whether Terminal may "find devices on local networks". Allow it, or discovery finds nothing.

## Commands

| Command | What it does |
| --- | --- |
| `enroll --server URL --code CODE` | Pair with a PulseGuard network |
| `run` | Heartbeat every 60 s, network report every 5 min, scan on the configured interval |
| `once` | One cycle, then exit |
| `status` | Server, agent id, paused state, ranges seen locally |
| `pause` / `resume` | Local emergency switch: stops scanning, works offline |
| `uninstall` | Deletes the key and local state |

From the console you can also: scan now, change the scan interval, disable / enable, emergency-stop the whole network, disconnect (the agent deletes its key, then it is revoked) or revoke immediately.

## How requests are authenticated

Each request is signed with the agent's P-256 key (ES256) over `METHOD\npath\ntimestamp\nnonce\nsha256(body)`. PulseGuard rejects requests older than 60 seconds, reused nonces, unknown or revoked agents, and reports for ranges you didn't authorise.

## Limits (by design)

- Only the subnet the computer is on; VLANs, guest networks and client isolation hide devices.
- Phones often use **private (randomised) MAC addresses**: shown as "Private address", and a phone can look new when it changes it.
- Device type and OS are **estimates** (marked "est." with the reason on hover). Only "this is the default gateway" is confirmed.
- Manufacturer comes from the IEEE registry on the PulseGuard server and is marked confirmed.
