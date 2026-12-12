package main

import (
	"bufio"
	"context"
	"encoding/binary"
	"errors"
	"net"
	"os"
	"os/exec"
	"regexp"
	"runtime"
	"sort"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"
)

// Everything here works WITHOUT root: TCP connects, the system ping tool, the
// ARP cache and the system resolver. No raw packets, no packet capture.

type Host struct {
	IP        string `json:"ip"`
	MAC       string `json:"mac,omitempty"`
	Hostname  string `json:"hostname,omitempty"`
	RttMs     int    `json:"rttMs,omitempty"`
	OpenPorts []int  `json:"openPorts,omitempty"`
}

// ---- local network facts ------------------------------------------------------

func isPrivate(ip net.IP) bool {
	ip4 := ip.To4()
	if ip4 == nil {
		return false
	}
	switch {
	case ip4[0] == 10:
		return true
	case ip4[0] == 172 && ip4[1] >= 16 && ip4[1] <= 31:
		return true
	case ip4[0] == 192 && ip4[1] == 168:
		return true
	case ip4[0] == 100 && ip4[1] >= 64 && ip4[1] <= 127:
		return true
	}
	return false
}

// detectedCIDRs lists the private IPv4 networks this machine is on. Ranges larger
// than /22 are narrowed to the /24 around our own address (the server refuses
// anything bigger). These are only OFFERED for authorisation, never scanned.
func detectedCIDRs() []string {
	var out []string
	ifaces, _ := net.Interfaces()
	for _, ifc := range ifaces {
		if ifc.Flags&net.FlagUp == 0 || ifc.Flags&net.FlagLoopback != 0 {
			continue
		}
		addrs, _ := ifc.Addrs()
		for _, a := range addrs {
			ipnet, ok := a.(*net.IPNet)
			if !ok || ipnet.IP.To4() == nil || !isPrivate(ipnet.IP) {
				continue
			}
			ones, _ := ipnet.Mask.Size()
			if ones < 22 {
				ones = 24
			}
			mask := net.CIDRMask(ones, 32)
			n := &net.IPNet{IP: ipnet.IP.To4().Mask(mask), Mask: mask}
			out = append(out, n.String())
		}
	}
	sort.Strings(out)
	return dedupe(out)
}

func dedupe(in []string) []string {
	seen := map[string]bool{}
	var out []string
	for _, s := range in {
		if !seen[s] {
			seen[s] = true
			out = append(out, s)
		}
	}
	return out
}

func run(timeout time.Duration, name string, args ...string) string {
	ctx, cancel := context.WithTimeout(context.Background(), timeout)
	defer cancel()
	out, _ := exec.CommandContext(ctx, name, args...).Output()
	return string(out)
}

var ipRe = regexp.MustCompile(`\b(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})\b`)

func defaultGateway() string {
	var out string
	switch runtime.GOOS {
	case "darwin":
		out = run(3*time.Second, "route", "-n", "get", "default")
		for _, line := range strings.Split(out, "\n") {
			if strings.Contains(line, "gateway:") {
				if m := ipRe.FindString(line); m != "" {
					return m
				}
			}
		}
	default:
		out = run(3*time.Second, "ip", "route", "show", "default")
		if m := ipRe.FindString(out); m != "" {
			return m
		}
	}
	return ""
}

func dnsServers() []string {
	f, err := os.Open("/etc/resolv.conf")
	if err != nil {
		return nil
	}
	defer f.Close()
	var out []string
	sc := bufio.NewScanner(f)
	for sc.Scan() {
		fields := strings.Fields(sc.Text())
		if len(fields) >= 2 && fields[0] == "nameserver" {
			out = append(out, fields[1])
		}
	}
	return dedupe(out)
}

// ---- ARP cache -----------------------------------------------------------------

var arpRe = regexp.MustCompile(`\((\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})\) at ([0-9a-fA-F]{1,2}(?::[0-9a-fA-F]{1,2}){5})`)

// arpTable reads IP→MAC from the OS cache (filled by the sweep). Read-only.
func arpTable() map[string]string {
	table := map[string]string{}
	if runtime.GOOS == "linux" {
		if b, err := os.ReadFile("/proc/net/arp"); err == nil {
			for _, line := range strings.Split(string(b), "\n")[1:] {
				f := strings.Fields(line)
				if len(f) >= 4 && f[3] != "00:00:00:00:00:00" {
					table[f[0]] = f[3]
				}
			}
			return table
		}
	}
	// macOS/BSD: read the kernel table directly, then fill gaps from `arp -an`
	// (absolute path first so a minimal PATH can't hide it; generous timeout
	// because the table is large right after a sweep).
	for ip, mac := range nativeARP() {
		table[ip] = mac
	}
	arpBin := "arp"
	if _, err := os.Stat("/usr/sbin/arp"); err == nil {
		arpBin = "/usr/sbin/arp"
	}
	for _, m := range arpRe.FindAllStringSubmatch(run(20*time.Second, arpBin, "-an"), -1) {
		if _, ok := table[m[1]]; !ok {
			table[m[1]] = m[2]
		}
	}
	return table
}

// ---- sweep ------------------------------------------------------------------------

func hostsIn(cidr string) ([]string, error) {
	_, n, err := net.ParseCIDR(cidr)
	if err != nil {
		return nil, err
	}
	ones, bits := n.Mask.Size()
	if bits != 32 || ones < 22 {
		return nil, errors.New("only IPv4 ranges of /22 or smaller")
	}
	start := binary.BigEndian.Uint32(n.IP.To4())
	size := uint32(1) << (32 - ones)
	var out []string
	for i := uint32(1); i < size-1; i++ { // skip network and broadcast
		ip := make(net.IP, 4)
		binary.BigEndian.PutUint32(ip, start+i)
		out = append(out, ip.String())
	}
	return out, nil
}

// tcpProbe: an answer of either "connected" or "connection refused" proves the
// host is there. Returns (alive, open, rtt).
func tcpProbe(ip string, port int, timeout time.Duration) (bool, bool, time.Duration) {
	start := time.Now()
	conn, err := net.DialTimeout("tcp", net.JoinHostPort(ip, strconv.Itoa(port)), timeout)
	rtt := time.Since(start)
	if err == nil {
		conn.Close()
		return true, true, rtt
	}
	if errors.Is(err, syscall.ECONNREFUSED) {
		return true, false, rtt
	}
	return false, false, 0
}

func pingOnce(ip string) bool {
	var args []string
	if runtime.GOOS == "darwin" {
		args = []string{"-c", "1", "-t", "1", ip}
	} else {
		args = []string{"-c", "1", "-W", "1", ip}
	}
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	return exec.CommandContext(ctx, "ping", args...).Run() == nil
}

var hasPing = func() bool { _, err := exec.LookPath("ping"); return err == nil }()

type ScanResult struct {
	CIDR       string
	Hosts      []Host
	DurationMs int64
	Complete   bool
}

// sweep finds live hosts in an authorised range, then checks the allow-listed
// ports on those hosts only. Concurrency is capped by the server-set budget.
func sweep(cidr string, cfg Config) (ScanResult, error) {
	started := time.Now()
	ips, err := hostsIn(cidr)
	if err != nil {
		return ScanResult{}, err
	}
	sem := make(chan struct{}, cfg.MaxConcurrency)
	var mu sync.Mutex
	alive := map[string]time.Duration{}
	var wg sync.WaitGroup

	for _, ip := range ips {
		wg.Add(1)
		sem <- struct{}{}
		go func(ip string) {
			defer wg.Done()
			defer func() { <-sem }()
			var rtt time.Duration
			ok := false
			for _, p := range []int{443, 80, 62078} {
				if a, _, r := tcpProbe(ip, p, 400*time.Millisecond); a {
					ok, rtt = true, r
					break
				}
			}
			if !ok && hasPing && pingOnce(ip) {
				ok = true
			}
			if ok {
				mu.Lock()
				alive[ip] = rtt
				mu.Unlock()
			}
		}(ip)
	}
	wg.Wait()

	// Anything the OS learned during the sweep (silent devices that still ARP) counts too.
	arp := arpTable()
	_, n, _ := net.ParseCIDR(cidr)
	for ip := range arp {
		if p := net.ParseIP(ip); p != nil && n.Contains(p) {
			if _, ok := alive[ip]; !ok {
				alive[ip] = 0
			}
		}
	}

	hosts := make([]Host, 0, len(alive))
	var hmu sync.Mutex
	for ip, rtt := range alive {
		wg.Add(1)
		sem <- struct{}{}
		go func(ip string, rtt time.Duration) {
			defer wg.Done()
			defer func() { <-sem }()
			h := Host{IP: ip, MAC: arp[ip], RttMs: int(rtt.Milliseconds())}
			for _, p := range cfg.PortAllowlist {
				if _, open, _ := tcpProbe(ip, p, 350*time.Millisecond); open {
					h.OpenPorts = append(h.OpenPorts, p)
				}
			}
			ctx, cancel := context.WithTimeout(context.Background(), 1500*time.Millisecond)
			if names, err := net.DefaultResolver.LookupAddr(ctx, ip); err == nil && len(names) > 0 {
				h.Hostname = strings.TrimSuffix(names[0], ".")
			}
			cancel()
			hmu.Lock()
			hosts = append(hosts, h)
			hmu.Unlock()
		}(ip, rtt)
	}
	wg.Wait()
	sort.Slice(hosts, func(i, j int) bool { return ipLess(hosts[i].IP, hosts[j].IP) })
	return ScanResult{CIDR: n.String(), Hosts: hosts, DurationMs: time.Since(started).Milliseconds(), Complete: true}, nil
}

func ipLess(a, b string) bool {
	x, y := net.ParseIP(a).To4(), net.ParseIP(b).To4()
	if x == nil || y == nil {
		return a < b
	}
	return binary.BigEndian.Uint32(x) < binary.BigEndian.Uint32(y)
}

// ---- connectivity -----------------------------------------------------------------

type Connectivity struct {
	InternetUp bool
	P50Ms      int
	P95Ms      int
	LossPct    float64
}

// measureConnectivity times TCP handshakes to well-known anycast resolvers
// (443 on Cloudflare and Google). No ICMP privileges needed.
func measureConnectivity() Connectivity {
	targets := []string{"1.1.1.1", "8.8.8.8"}
	var rtts []int
	attempts, ok := 0, 0
	for round := 0; round < 3; round++ {
		for _, t := range targets {
			attempts++
			if alive, _, rtt := tcpProbe(t, 443, 2*time.Second); alive {
				ok++
				rtts = append(rtts, int(rtt.Milliseconds()))
			}
		}
	}
	c := Connectivity{InternetUp: ok > 0, LossPct: float64(attempts-ok) * 100 / float64(attempts)}
	if len(rtts) > 0 {
		sort.Ints(rtts)
		c.P50Ms = rtts[len(rtts)/2]
		c.P95Ms = rtts[(len(rtts)*95+99)/100-1]
	}
	return c
}
