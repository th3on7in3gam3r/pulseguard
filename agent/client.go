package main

import (
	"bytes"
	"crypto/ecdsa"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"
)

// Client signs every request with the agent's key:
//
//	ES256( "METHOD\npath\ntimestampMs\nnonce\nsha256hex(body)" ), DER-encoded, base64.
//
// The server rejects requests older than 60 s and any reused nonce.
type Client struct {
	base    *url.URL
	agentID string
	key     *ecdsa.PrivateKey
	http    *http.Client
	bypass  string
}

// HTTPError is a non-2xx answer from PulseGuard.
type HTTPError struct {
	Status  int
	Message string
}

func (e *HTTPError) Error() string { return fmt.Sprintf("HTTP %d: %s", e.Status, e.Message) }

func newClient(server, agentID string, key *ecdsa.PrivateKey) (*Client, error) {
	u, err := url.Parse(strings.TrimRight(server, "/"))
	if err != nil || u.Host == "" {
		return nil, fmt.Errorf("invalid server URL %q", server)
	}
	host := u.Hostname()
	local := host == "localhost" || host == "127.0.0.1" || host == "::1"
	if u.Scheme != "https" && !(u.Scheme == "http" && local) {
		return nil, errors.New("server URL must use https:// (plain http is only allowed for localhost testing)")
	}
	return &Client{base: u, agentID: agentID, key: key, http: &http.Client{Timeout: 45 * time.Second}}, nil
}

func randomNonce() string {
	b := make([]byte, 24)
	_, _ = rand.Read(b)
	return base64.RawURLEncoding.EncodeToString(b)
}

func (c *Client) post(path string, payload any, out any) error {
	body, err := json.Marshal(payload)
	if err != nil {
		return err
	}
	fullPath := c.base.Path + path
	req, err := http.NewRequest(http.MethodPost, c.base.Scheme+"://"+c.base.Host+fullPath, bytes.NewReader(body))
	if err != nil {
		return err
	}
	ts := strconv.FormatInt(time.Now().UnixMilli(), 10)
	nonce := randomNonce()
	sum := sha256.Sum256(body)
	message := "POST\n" + fullPath + "\n" + ts + "\n" + nonce + "\n" + hex.EncodeToString(sum[:])
	digest := sha256.Sum256([]byte(message))
	sig, err := ecdsa.SignASN1(rand.Reader, c.key, digest[:])
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("User-Agent", "pg-agent/"+version)
	if c.agentID != "" {
		req.Header.Set("X-PG-Agent", c.agentID)
	}
	if c.bypass != "" {
		req.Header.Set("x-vercel-protection-bypass", c.bypass)
	}
	req.Header.Set("X-PG-Timestamp", ts)
	req.Header.Set("X-PG-Nonce", nonce)
	req.Header.Set("X-PG-Signature", base64.StdEncoding.EncodeToString(sig))

	res, err := c.http.Do(req)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	data, _ := io.ReadAll(io.LimitReader(res.Body, 1<<20))
	if res.StatusCode < 200 || res.StatusCode > 299 {
		var e struct {
			Error string `json:"error"`
		}
		_ = json.Unmarshal(data, &e)
		if e.Error == "" {
			e.Error = strings.TrimSpace(string(data))
		}
		return &HTTPError{Status: res.StatusCode, Message: e.Error}
	}
	if out != nil {
		return json.Unmarshal(data, out)
	}
	return nil
}
