package main

import (
	"strings"
	"testing"
)

// The MIME walk that replaced the old line counter is tested in
// mime_walk_test.go.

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
