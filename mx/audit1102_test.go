package main

// Security audit of 1.10.1, the part found when the mail server's hot reload
// was read to its end. Nothing here asks anything of a network.

import (
	"bytes"
	"log"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// A failed hot-reload of config.yaml says why in the log, every few seconds
// for as long as the file stays broken. A YAML parser quotes the value it
// could not read back - a short one in full, the first eight characters of a
// long one - so a credential put under a key of another type reached the
// log. Startup masked its message; the reload did not.
func TestAFailedConfigReloadKeepsCredentialsOutOfTheLog(t *testing.T) {
	var lines bytes.Buffer
	log.SetOutput(&lines)
	defer log.SetOutput(os.Stderr)

	path := filepath.Join(t.TempDir(), "config.yaml")
	good := "database:\n  url: 'postgresql://user:LONGSECRET@db/x'\n"
	if err := os.WriteFile(path, []byte(good), 0o600); err != nil {
		t.Fatal(err)
	}
	if cfg := reloadIfChanged(path); cfg == nil {
		t.Fatal("the first load did not take")
	}
	lines.Reset()
	previous := GetCurrentConfig()
	t.Cleanup(func() { SetCurrentConfig(previous) })

	for _, broken := range []string{
		// A credential where a number belongs: quoted back in full.
		"database:\n  url: 'postgresql://user:LONGSECRET@db/x'\nserver:\n  max_message_size_mb: SHORTOK\n",
		// The same with a long one: its first eight characters are quoted.
		"database:\n  url: 'postgresql://user:LONGSECRET@db/x'\nserver:\n  max_message_size_mb: LONGSECRET\n",
		// The line of the database, broken.
		"database:\n  url: 'postgresql://user:LONGSECRET@db/x\n",
		"database:\n  url: 'postgresql://user:LONGSECRET@db/x'\nadmin:\n  token: [SHORTOK\n",
	} {
		if err := os.WriteFile(path, []byte(broken), 0o600); err != nil {
			t.Fatal(err)
		}
		if reloadIfChanged(path) != nil {
			t.Fatal("a broken file was taken")
		}
	}

	if GetCurrentConfig() != previous {
		t.Error("a failed reload changed the configuration")
	}
	said := lines.String()
	for _, secret := range []string{"SHORTOK", "LONGSECRET", "LONGSECR"} {
		if strings.Contains(said, secret) {
			t.Errorf("the log of a failed reload names %s", secret)
		}
	}
	if count := strings.Count(said, "Config reload failed"); count != 4 {
		t.Errorf("%d lines about the failed reload, want 4: %q", count, said)
	}

	// Repaired, with one setting changed (the file as it was would be no
	// change at all): taken again, and nothing of it is in the log.
	lines.Reset()
	repaired := good + "server:\n  max_message_size_mb: 25\n"
	if err := os.WriteFile(path, []byte(repaired), 0o600); err != nil {
		t.Fatal(err)
	}
	if cfg := reloadIfChanged(path); cfg == nil || cfg.Server.MaxMsgSizeMB != 25 {
		t.Error("the repaired file was not taken")
	}
	if GetCurrentConfig() == previous {
		t.Error("the repaired file did not become the configuration")
	}
	if strings.Contains(lines.String(), "LONGSECRET") {
		t.Error("the log of a reload names the password")
	}
}
