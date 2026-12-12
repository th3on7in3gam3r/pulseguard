package main

import (
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestHostsInExcludesNetworkAndBroadcast(t *testing.T) {
	h, err := hostsIn("192.168.1.0/30")
	if err != nil {
		t.Fatal(err)
	}
	if strings.Join(h, ",") != "192.168.1.1,192.168.1.2" {
		t.Fatalf("got %v", h)
	}
	if n, _ := hostsIn("10.0.0.0/24"); len(n) != 254 {
		t.Fatalf("/24 should have 254 hosts, got %d", len(n))
	}
}

func TestHostsInRefusesLargeRanges(t *testing.T) {
	if _, err := hostsIn("10.0.0.0/21"); err == nil {
		t.Fatal("a /21 (2,048 addresses) must be refused")
	}
}

func TestTCPProbeOpenAndRefused(t *testing.T) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()
	go func() {
		for {
			c, err := ln.Accept()
			if err != nil {
				return
			}
			c.Close()
		}
	}()
	port := ln.Addr().(*net.TCPAddr).Port
	if alive, open, _ := tcpProbe("127.0.0.1", port, time.Second); !alive || !open {
		t.Fatalf("listening port: alive=%v open=%v", alive, open)
	}
	// A closed port answers with a reset: the host is alive, the port is not open.
	ln2, _ := net.Listen("tcp", "127.0.0.1:0")
	closed := ln2.Addr().(*net.TCPAddr).Port
	ln2.Close()
	if alive, open, _ := tcpProbe("127.0.0.1", closed, time.Second); !alive || open {
		t.Fatalf("closed port: alive=%v open=%v (want alive, not open)", alive, open)
	}
}

func TestSweepFindsLoopbackHostAndAllowlistedPortOnly(t *testing.T) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()
	go func() {
		for {
			c, err := ln.Accept()
			if err != nil {
				return
			}
			c.Close()
		}
	}()
	port := ln.Addr().(*net.TCPAddr).Port
	cfg := Config{ScanIntervalSec: 300, HeartbeatIntervalSec: 60, MaxConcurrency: 4, PortAllowlist: []int{port}}
	res, err := sweep("127.0.0.0/30", cfg)
	if err != nil {
		t.Fatal(err)
	}
	var found *Host
	for i := range res.Hosts {
		if res.Hosts[i].IP == "127.0.0.1" {
			found = &res.Hosts[i]
		}
	}
	if found == nil {
		t.Fatalf("127.0.0.1 not found in %+v", res.Hosts)
	}
	if len(found.OpenPorts) != 1 || found.OpenPorts[0] != port {
		t.Fatalf("open ports = %v, want only the allow-listed %d", found.OpenPorts, port)
	}
	if !res.Complete || res.CIDR != "127.0.0.0/30" {
		t.Fatalf("unexpected result meta %+v", res)
	}
}

func TestDetectedCIDRsArePrivateAndNarrow(t *testing.T) {
	for _, c := range detectedCIDRs() {
		_, n, err := net.ParseCIDR(c)
		if err != nil || !isPrivate(n.IP) {
			t.Fatalf("detected %q is not a private range", c)
		}
		if ones, _ := n.Mask.Size(); ones < 22 {
			t.Fatalf("detected %q is wider than /22", c)
		}
	}
}

func TestKeyRoundTripAndJWK(t *testing.T) {
	k, pemStr, err := newKey()
	if err != nil {
		t.Fatal(err)
	}
	k2, err := parseKey(pemStr)
	if err != nil || !k.Equal(k2) {
		t.Fatalf("round trip failed: %v", err)
	}
	jwk, err := publicJWK(k)
	if err != nil || jwk["kty"] != "EC" || jwk["crv"] != "P-256" || len(jwk["x"]) != 43 || len(jwk["y"]) != 43 {
		t.Fatalf("bad jwk %v %v", jwk, err)
	}
}

func TestClientRefusesPlainHTTPExceptLocalhost(t *testing.T) {
	k, _, _ := newKey()
	if _, err := newClient("http://example.com", "", k); err == nil {
		t.Fatal("plain http to a remote host must be refused")
	}
	if _, err := newClient("http://127.0.0.1:3000", "", k); err != nil {
		t.Fatalf("localhost http should be allowed for testing: %v", err)
	}
}

func TestClientSendsVercelBypassHeaderWhenSet(t *testing.T) {
	var got string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		got = r.Header.Get("x-vercel-protection-bypass")
		w.Write([]byte(`{}`))
	}))
	defer srv.Close()
	k, _, _ := newKey()
	c, err := newClient(strings.Replace(srv.URL, "127.0.0.1", "localhost", 1), "agt_x", k)
	if err != nil {
		t.Fatal(err)
	}
	c.bypass = "s3cret"
	if err := c.post("/api/agent/v1/heartbeat", map[string]any{}, nil); err != nil {
		t.Fatal(err)
	}
	if got != "s3cret" {
		t.Fatalf("bypass header = %q", got)
	}
}
