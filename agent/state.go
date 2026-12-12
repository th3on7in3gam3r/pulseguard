package main

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/x509"
	"encoding/base64"
	"encoding/json"
	"encoding/pem"
	"errors"
	"fmt"
	"os"
	"path/filepath"
)

// State is everything the agent keeps on disk, in ~/.pulseguard/agent.json (mode 0600).
// The private key never leaves this file. (The signed macOS app keeps it in the
// Secure Enclave instead; this CLI is the development / Linux agent.)
type State struct {
	Server        string `json:"server"`
	AgentID       string `json:"agentId"`
	OrgID         string `json:"orgId"`
	SiteID        string `json:"siteId"`
	PrivateKeyPEM string `json:"privateKeyPem"`
	Config        Config `json:"config"`
	Paused        bool   `json:"paused"`
	// VercelBypass is the "Protection Bypass for Automation" secret, needed only
	// when PulseGuard runs on a protected Vercel preview deployment.
	VercelBypass string `json:"vercelBypass,omitempty"`
}

type Config struct {
	ScanIntervalSec      int   `json:"scanIntervalSec"`
	HeartbeatIntervalSec int   `json:"heartbeatIntervalSec"`
	MaxConcurrency       int   `json:"maxConcurrency"`
	PortAllowlist        []int `json:"portAllowlist"`
}

func defaultConfig() Config {
	return Config{ScanIntervalSec: 300, HeartbeatIntervalSec: 60, MaxConcurrency: 32,
		PortAllowlist: []int{22, 53, 80, 443, 445, 548, 631, 3389, 5000, 7000, 8008, 8009, 8080, 9100, 62078}}
}

func (c Config) sane() Config {
	d := defaultConfig()
	if c.ScanIntervalSec < 60 {
		c.ScanIntervalSec = d.ScanIntervalSec
	}
	if c.HeartbeatIntervalSec < 30 {
		c.HeartbeatIntervalSec = d.HeartbeatIntervalSec
	}
	if c.MaxConcurrency < 1 || c.MaxConcurrency > 64 {
		c.MaxConcurrency = d.MaxConcurrency
	}
	if len(c.PortAllowlist) == 0 {
		c.PortAllowlist = d.PortAllowlist
	}
	return c
}

func stateDir() string {
	if d := os.Getenv("PULSEGUARD_AGENT_HOME"); d != "" {
		return d
	}
	home, err := os.UserHomeDir()
	if err != nil {
		return ".pulseguard"
	}
	return filepath.Join(home, ".pulseguard")
}

func statePath() string { return filepath.Join(stateDir(), "agent.json") }

func loadState() (*State, error) {
	b, err := os.ReadFile(statePath())
	if errors.Is(err, os.ErrNotExist) {
		return nil, fmt.Errorf("not enrolled yet — run: pg-agent enroll --server <url> --code <code>")
	}
	if err != nil {
		return nil, err
	}
	var s State
	if err := json.Unmarshal(b, &s); err != nil {
		return nil, fmt.Errorf("agent state is corrupt: %w", err)
	}
	s.Config = s.Config.sane()
	return &s, nil
}

func saveState(s *State) error {
	if err := os.MkdirAll(stateDir(), 0o700); err != nil {
		return err
	}
	b, err := json.MarshalIndent(s, "", "  ")
	if err != nil {
		return err
	}
	tmp := statePath() + ".tmp"
	if err := os.WriteFile(tmp, b, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, statePath())
}

func deleteState() error {
	err := os.Remove(statePath())
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	return err
}

func newKey() (*ecdsa.PrivateKey, string, error) {
	k, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		return nil, "", err
	}
	der, err := x509.MarshalPKCS8PrivateKey(k)
	if err != nil {
		return nil, "", err
	}
	return k, string(pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: der})), nil
}

func parseKey(p string) (*ecdsa.PrivateKey, error) {
	block, _ := pem.Decode([]byte(p))
	if block == nil {
		return nil, errors.New("invalid private key PEM")
	}
	k, err := x509.ParsePKCS8PrivateKey(block.Bytes)
	if err != nil {
		return nil, err
	}
	ek, ok := k.(*ecdsa.PrivateKey)
	if !ok {
		return nil, errors.New("private key is not ECDSA")
	}
	return ek, nil
}

// publicJWK returns {kty, crv, x, y} for a P-256 key.
func publicJWK(k *ecdsa.PrivateKey) (map[string]string, error) {
	pub, err := k.PublicKey.ECDH()
	if err != nil {
		return nil, err
	}
	raw := pub.Bytes() // 0x04 || X(32) || Y(32)
	if len(raw) != 65 {
		return nil, errors.New("unexpected public key length")
	}
	enc := base64.RawURLEncoding
	return map[string]string{"kty": "EC", "crv": "P-256", "x": enc.EncodeToString(raw[1:33]), "y": enc.EncodeToString(raw[33:])}, nil
}
