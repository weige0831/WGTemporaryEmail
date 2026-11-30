package main

import (
	"bytes"
	"strings"
	"testing"
	"time"
)

// The streaming counter must agree with the old implementation (boundary lines
// longer than two bytes, counted from the start of a line).
func referenceCountMIMEParts(raw []byte) int {
	parts := 0
	for _, line := range bytes.Split(raw, []byte("\n")) {
		if len(line) > 2 && line[0] == '-' && line[1] == '-' {
			parts++
		}
	}
	return parts
}

func TestCountMIMEPartsMatchesReference(t *testing.T) {
	cases := map[string]string{
		"empty":               "",
		"plain text":          "hello\nworld\n",
		"one boundary":        "header\n--abc\nbody\n",
		"two boundaries":      "--a\nx\n--b\ny\n",
		"crlf":                "--a\r\nx\r\n--b\r\n",
		"dashes only":         "--\n--\n",
		"indented dashes":     " --a\n\t--b\n",
		"prefix not line":     "x--a\ny--b\n",
		"no trailing newline": "a\n--last",
	}
	for name, raw := range cases {
		got := countMIMEParts([]byte(raw))
		want := referenceCountMIMEParts([]byte(raw))
		if got != want {
			t.Errorf("%s: countMIMEParts=%d, reference=%d", name, got, want)
		}
	}
}

// A newline-only payload used to allocate ~24 bytes per line before any limit
// applied; it must now be a cheap scan and stop at the cap.
func TestCountMIMEPartsNewlineFlood(t *testing.T) {
	raw := bytes.Repeat([]byte("\n"), 10<<20)
	start := time.Now()
	if got := countMIMEParts(raw); got != 0 {
		t.Errorf("newline-only payload counted %d parts", got)
	}
	if elapsed := time.Since(start); elapsed > 2*time.Second {
		t.Errorf("scanning a 10 MB newline payload took %v", elapsed)
	}
}

func TestIsMultipartMessage(t *testing.T) {
	cases := map[string]struct {
		raw  string
		want bool
	}{
		"multipart":       {"Content-Type: multipart/mixed; boundary=x\r\n\r\n--x\r\n", true},
		"folded header":   {"Content-Type: multipart/alternative;\r\n boundary=x\r\n\r\nbody", true},
		"plain":           {"Content-Type: text/plain\r\n\r\n-- not a boundary\n-- another", false},
		"no content type": {"Subject: hello\n\n--x\n", false},
		"body only":       {"--x\n--y\n", false},
	}
	for name, tc := range cases {
		if got := isMultipartMessage([]byte(tc.raw)); got != tc.want {
			t.Errorf("%s: isMultipartMessage=%v, want %v", name, got, tc.want)
		}
	}
}

func TestCountMIMEPartsStopsAtCap(t *testing.T) {
	raw := []byte(strings.Repeat("--x\n", 200000))
	if got := countMIMEParts(raw); got != 100001 {
		t.Errorf("expected the cap to stop the count near 100001, got %d", got)
	}
}

func TestTXTCacheStoresAndResets(t *testing.T) {
	resetTXTCache()
	t.Cleanup(resetTXTCache)

	first, err := lookupTXTCached("example.com")
	if err != nil {
		t.Skipf("DNS unavailable: %v", err)
	}

	txtCacheMu.Lock()
	entries := len(txtCache)
	txtCacheMu.Unlock()
	if entries == 0 {
		t.Fatal("lookupTXTCached did not populate the cache")
	}

	second, err := lookupTXTCached("example.com")
	if err != nil {
		t.Fatalf("cached lookup failed: %v", err)
	}
	if strings.Join(first, "|") != strings.Join(second, "|") {
		t.Errorf("cached answer differs: %v vs %v", first, second)
	}

	resetTXTCache()
	txtCacheMu.Lock()
	entries = len(txtCache)
	txtCacheMu.Unlock()
	if entries != 0 {
		t.Errorf("resetTXTCache left %d entries", entries)
	}
}

func TestTXTCacheNormalizesNames(t *testing.T) {
	resetTXTCache()
	t.Cleanup(resetTXTCache)

	if _, err := lookupTXTCached("Example.COM."); err != nil {
		t.Skipf("DNS unavailable: %v", err)
	}
	txtCacheMu.Lock()
	_, ok := txtCache["example.com"]
	txtCacheMu.Unlock()
	if !ok {
		t.Error("cache key was not normalized to lowercase without a trailing dot")
	}
}
