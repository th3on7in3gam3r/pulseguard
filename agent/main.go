// pg-agent — PulseGuard local network agent (development / Linux build).
//
// Outbound HTTPS only, no inbound ports, no root. Scans ONLY the ranges you
// authorise in the PulseGuard console. Never reads or sends passwords or packet
// contents.
//
//	pg-agent enroll --server https://<your-pulseguard> --code ABCDE-FGHJK [--name "MacBook"]
//	pg-agent run            # keep running (heartbeat every 60 s, scan every 5 min)
//	pg-agent once           # one heartbeat + network report + scan, then exit
//	pg-agent status         # show enrollment and local state
//	pg-agent pause|resume   # local emergency switch (works offline)
//	pg-agent uninstall      # delete the key and local state
package main

import (
	"errors"
	"flag"
	"fmt"
	"os"
	"os/signal"
	"runtime"
	"syscall"
	"time"
)

const version = "0.1.1"

func usage() {
	fmt.Fprintf(os.Stderr, `pg-agent %s — PulseGuard local network agent

Commands:
  enroll --server URL --code CODE [--name NAME] [--vercel-bypass SECRET]
                                                  pair this computer with a PulseGuard site
  run                                             run continuously
  once                                            one cycle, then exit
  status                                          show local state
  check-mac                                       show how many device MAC addresses this computer can see
  pause | resume                                  stop / restart scanning locally
  uninstall                                       remove the key and local state
`, version)
}

func main() {
	if len(os.Args) < 2 {
		usage()
		os.Exit(2)
	}
	var err error
	switch os.Args[1] {
	case "enroll":
		err = cmdEnroll(os.Args[2:])
	case "run":
		err = cmdRun(false)
	case "once":
		err = cmdRun(true)
	case "status":
		err = cmdStatus()
	case "pause", "resume":
		err = cmdPause(os.Args[1] == "pause")
	case "uninstall":
		err = deleteState()
		if err == nil {
			fmt.Println("Removed the agent key and local state. Revoke the agent in the console too if it still shows there.")
		}
	case "check-mac":
		native, all := nativeARP(), arpTable()
		fmt.Printf("MAC addresses found: %d (direct read: %d)\n", len(all), len(native))
		gw := defaultGateway()
		fmt.Printf("router %s → %s\n", gw, map[bool]string{true: all[gw], false: "not found"}[all[gw] != ""])
	case "version", "--version":
		fmt.Println(version)
	default:
		usage()
		os.Exit(2)
	}
	if err != nil {
		fmt.Fprintln(os.Stderr, "error:", err)
		os.Exit(1)
	}
}

func cmdEnroll(args []string) error {
	fs := flag.NewFlagSet("enroll", flag.ContinueOnError)
	server := fs.String("server", "", "PulseGuard URL, e.g. https://pulseguard-git-feature-….vercel.app")
	code := fs.String("code", "", "one-time enrollment code from Network → Agents")
	name := fs.String("name", "", "display name (default: hostname)")
	bypass := fs.String("vercel-bypass", os.Getenv("PULSEGUARD_VERCEL_BYPASS"), "Vercel 'Protection Bypass for Automation' secret (preview deployments only)")
	if err := fs.Parse(args); err != nil {
		return err
	}
	if *server == "" || *code == "" {
		return errors.New("--server and --code are required")
	}
	if _, err := loadState(); err == nil {
		return errors.New("already enrolled; run `pg-agent uninstall` first to pair again")
	}
	key, keyPEM, err := newKey()
	if err != nil {
		return err
	}
	jwk, err := publicJWK(key)
	if err != nil {
		return err
	}
	host, _ := os.Hostname()
	if *name == "" {
		*name = host
	}
	c, err := newClient(*server, "", key)
	if err != nil {
		return err
	}
	c.bypass = *bypass
	var res struct {
		AgentID string `json:"agentId"`
		OrgID   string `json:"orgId"`
		SiteID  string `json:"siteId"`
		Config  Config `json:"config"`
	}
	err = c.post("/api/agent/v1/enroll", map[string]any{
		"code": *code, "publicKeyJwk": jwk, "name": *name, "platform": runtime.GOOS + "/" + runtime.GOARCH,
		"version": version, "hostname": host,
	}, &res)
	if err != nil {
		return err
	}
	st := &State{Server: *server, AgentID: res.AgentID, OrgID: res.OrgID, SiteID: res.SiteID, PrivateKeyPEM: keyPEM, Config: res.Config.sane(), VercelBypass: *bypass}
	if err := saveState(st); err != nil {
		return err
	}
	fmt.Printf("Enrolled as %s (%s). Key stored in %s.\nNext: authorise your network range in the console, then run `pg-agent run`.\n", *name, res.AgentID, statePath())
	return nil
}

func cmdStatus() error {
	st, err := loadState()
	if err != nil {
		return err
	}
	fmt.Printf("server:   %s\nagent:    %s\nsite:     %s\npaused:   %v\nscan:     every %d s\ndetected: %v\n",
		st.Server, st.AgentID, st.SiteID, st.Paused, st.Config.ScanIntervalSec, detectedCIDRs())
	return nil
}

func cmdPause(pause bool) error {
	st, err := loadState()
	if err != nil {
		return err
	}
	st.Paused = pause
	if err := saveState(st); err != nil {
		return err
	}
	if pause {
		fmt.Println("Paused: heartbeats continue, no scanning until `pg-agent resume`.")
	} else {
		fmt.Println("Resumed.")
	}
	return nil
}

type heartbeatResp struct {
	Disabled        bool     `json:"disabled"`
	Config          Config   `json:"config"`
	AuthorizedCidrs []string `json:"authorizedCidrs"`
	Commands        []struct {
		ID   string         `json:"id"`
		Type string         `json:"type"`
		Args map[string]any `json:"args"`
	} `json:"commands"`
}

type agent struct {
	st        *State
	c         *Client
	lastScan  time.Time
	lastNet   time.Time
	scanNow   bool
	scanCount int
}

func cmdRun(once bool) error {
	st, err := loadState()
	if err != nil {
		return err
	}
	key, err := parseKey(st.PrivateKeyPEM)
	if err != nil {
		return err
	}
	c, err := newClient(st.Server, st.AgentID, key)
	if err != nil {
		return err
	}
	c.bypass = st.VercelBypass
	a := &agent{st: st, c: c, scanNow: true}
	stop := make(chan os.Signal, 1)
	signal.Notify(stop, syscall.SIGINT, syscall.SIGTERM)

	for {
		exit, err := a.cycle()
		if err != nil {
			var he *HTTPError
			if errors.As(err, &he) && he.Status == 401 {
				return fmt.Errorf("PulseGuard rejected this agent (%s). It may have been revoked; run `pg-agent uninstall` and enroll again", he.Message)
			}
			fmt.Fprintln(os.Stderr, "cycle error:", err)
		}
		if exit || once {
			return err
		}
		select {
		case <-stop:
			fmt.Println("stopping")
			return nil
		case <-time.After(time.Duration(a.st.Config.HeartbeatIntervalSec) * time.Second):
		}
	}
}

// cycle = heartbeat → commands → network report (every 5 min) → scan when due.
func (a *agent) cycle() (exit bool, err error) {
	var hb heartbeatResp
	if err := a.c.post("/api/agent/v1/heartbeat", map[string]any{"version": version, "health": a.health()}, &hb); err != nil {
		return false, err
	}
	if hb.Config.ScanIntervalSec > 0 {
		a.st.Config = hb.Config.sane()
	}
	for _, cmd := range hb.Commands {
		result, ok := "ok", true
		switch cmd.Type {
		case "scan_now":
			a.scanNow = true
		case "disable", "enable", "update_config":
			// state is carried by the heartbeat itself; acknowledge
		case "disconnect":
			_ = a.c.post("/api/agent/v1/commands/"+cmd.ID+"/ack", map[string]any{"ok": true, "result": "credentials deleted"}, nil)
			_ = deleteState()
			fmt.Println("Disconnected by PulseGuard: key and local state deleted.")
			return true, nil
		default:
			result, ok = "unknown command", false
		}
		_ = a.c.post("/api/agent/v1/commands/"+cmd.ID+"/ack", map[string]any{"ok": ok, "result": result}, nil)
	}
	_ = saveState(a.st)

	if hb.Disabled {
		fmt.Println("Disabled from the console (emergency stop): not scanning.")
		return false, nil
	}

	if a.lastNet.IsZero() || time.Since(a.lastNet) >= 5*time.Minute {
		conn := measureConnectivity()
		err := a.c.post("/api/agent/v1/report/network", map[string]any{
			"atMs": time.Now().UnixMilli(), "gatewayIp": defaultGateway(), "gatewayMac": arpTable()[defaultGateway()],
			"dnsServers": dnsServers(), "internetUp": conn.InternetUp, "latencyP50Ms": conn.P50Ms, "latencyP95Ms": conn.P95Ms,
			"lossPct": conn.LossPct, "detectedCidrs": detectedCIDRs(),
		}, nil)
		if err != nil {
			return false, err
		}
		a.lastNet = time.Now()
	}

	if a.st.Paused {
		fmt.Println("Paused locally: not scanning.")
		return false, nil
	}
	if len(hb.AuthorizedCidrs) == 0 {
		fmt.Println("No network range authorised yet — approve one in PulseGuard → Network.")
		return false, nil
	}
	if !a.scanNow && time.Since(a.lastScan) < time.Duration(a.st.Config.ScanIntervalSec)*time.Second {
		return false, nil
	}
	a.scanNow = false
	for _, cidr := range hb.AuthorizedCidrs {
		res, err := sweep(cidr, a.st.Config)
		if err != nil {
			fmt.Fprintln(os.Stderr, "scan", cidr, "failed:", err)
			continue
		}
		var out map[string]any
		err = a.c.post("/api/agent/v1/report/discovery", map[string]any{
			"cidr": res.CIDR, "scannedAtMs": time.Now().UnixMilli(), "durationMs": res.DurationMs, "complete": res.Complete, "hosts": res.Hosts,
		}, &out)
		if err != nil {
			return false, err
		}
		a.scanCount++
		fmt.Printf("scanned %s: %d hosts in %d ms (new %v, updated %v, offline %v)\n", res.CIDR, len(res.Hosts), res.DurationMs, out["new"], out["updated"], out["wentOffline"])
	}
	a.lastScan = time.Now()
	return false, nil
}

func (a *agent) health() map[string]any {
	var m runtime.MemStats
	runtime.ReadMemStats(&m)
	return map[string]any{
		"cpuPct":     cpuPercent(),
		"memMb":      int(m.Sys / (1 << 20)),
		"lastScanMs": a.lastScan.UnixMilli(),
		"queueDepth": 0,
	}
}

var cpuLast struct {
	wall time.Time
	cpu  time.Duration
}

// cpuPercent: this process's CPU use since the previous heartbeat.
func cpuPercent() int {
	var ru syscall.Rusage
	if err := syscall.Getrusage(syscall.RUSAGE_SELF, &ru); err != nil {
		return 0
	}
	cpu := time.Duration(ru.Utime.Nano() + ru.Stime.Nano())
	now := time.Now()
	pct := 0
	if !cpuLast.wall.IsZero() {
		if wall := now.Sub(cpuLast.wall); wall > 0 {
			pct = int(100 * float64(cpu-cpuLast.cpu) / float64(wall) / float64(runtime.NumCPU()))
		}
	}
	cpuLast.wall, cpuLast.cpu = now, cpu
	return pct
}
