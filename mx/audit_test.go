package main

import (
	"errors"
	"io"
	"net"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/emersion/go-smtp"
)

// A sender that keeps sending is never cut off, however long the message
// takes in all; one that stops is, after the idle time.
func TestProgressConnMovesTheDeadlineWithTheBytes(t *testing.T) {
	const idle = 120 * time.Millisecond
	sender, raw := net.Pipe()
	defer sender.Close()
	conn := &progressConn{Conn: raw, idle: idle}
	defer conn.Close()

	// What the library does before a command: a deadline, then a read.
	// Without a push after every read this deadline would end the transfer
	// a few pieces in.
	raw.SetReadDeadline(time.Now().Add(idle))

	go func() {
		for i := 0; i < 8; i++ {
			if _, err := io.WriteString(sender, "line\r\n"); err != nil {
				return
			}
			time.Sleep(idle / 3)
		}
	}()
	buf := make([]byte, 6)
	got := ""
	for len(got) < 8*len("line\r\n") {
		n, err := conn.Read(buf)
		if err != nil {
			t.Fatalf("after %d bytes of a transfer %v long: %v", len(got), 8*idle/3, err)
		}
		got += string(buf[:n])
	}
	if got != strings.Repeat("line\r\n", 8) {
		t.Fatalf("read %q", got)
	}

	// The sender stops: the idle time after its last byte ends the wait.
	start := time.Now()
	if n, err := conn.Read(buf); err == nil {
		t.Fatalf("a read after the sender stopped returned %q", buf[:n])
	}
	if waited := time.Since(start); waited < idle/2 || waited > 5*idle {
		t.Fatalf("waited %v after the sender stopped, want about the idle time %v", waited, idle)
	}
}

func TestLogoutGivesTheConnectionBackOnce(t *testing.T) {
	released := 0
	s := dataSession()
	s.release = func() { released++ }
	s.Logout()
	s.Logout()
	if released != 1 {
		t.Errorf("the connection was given back %d times, want once", released)
	}
}

// A connection that ends by QUIT gives its place back (the library calls
// Logout on its way out).
func TestAConnectionIsGivenBackWhenTheSenderQuits(t *testing.T) {
	limit := 2
	f := startSMTP(t, &Config{Server: ServerConfig{MaxConnectionsPerIP: &limit}}, 30*time.Second, nil)

	client := dialSMTP(t, f.addr)
	client.want("EHLO", client.cmd("EHLO client.test"), "250")
	client.want("QUIT", client.cmd("QUIT"), "221")
	if n := waitForAddressConnections("127.0.0.1", 0); n != 0 {
		t.Fatalf("%d connections still counted after QUIT", n)
	}
}

func TestLoadConfigRefusesNegativeNumbers(t *testing.T) {
	tests := []struct{ section, name string }{
		{"server", "mx_port"},
		{"server", "max_message_size_mb"},
		{"server", "max_connections"},
		{"database", "pool_size"},
		{"tempmail", "max_emails_per_address"},
		{"tempmail", "max_storage_mb"},
	}
	for _, tt := range tests {
		t.Run(tt.section+"."+tt.name, func(t *testing.T) {
			path := filepath.Join(t.TempDir(), "config.yaml")
			// pool_size belongs to the section the URL is in.
			body := "domains:\n  - temp.test\ndatabase:\n  url: postgresql://localhost/tempmail\n"
			if tt.section == "database" {
				body += "  " + tt.name + ": -1\n"
			} else {
				body += tt.section + ":\n  " + tt.name + ": -1\n"
			}
			if err := os.WriteFile(path, []byte(body), 0644); err != nil {
				t.Fatalf("writing the config: %v", err)
			}
			_, err := LoadConfig(path)
			if err == nil || !strings.Contains(err.Error(), tt.section+"."+tt.name) {
				t.Fatalf("LoadConfig() with a negative %s = %v, want an error naming it", tt.name, err)
			}
		})
	}
}

func TestConnectionsPerAddressLimitSemantics(t *testing.T) {
	cfg := &Config{}
	if got := cfg.GetMaxConnectionsPerIP(); got != 0 {
		t.Errorf("an absent limit = %d, want 0 (off)", got)
	}
	for _, value := range []int{0, -5} {
		cfg.Server.MaxConnectionsPerIP = &value
		if got := cfg.GetMaxConnectionsPerIP(); got != 0 {
			t.Errorf("a limit of %d = %d, want 0 (off)", value, got)
		}
	}
	four := 4
	cfg.Server.MaxConnectionsPerIP = &four
	if got := cfg.GetMaxConnectionsPerIP(); got != 4 {
		t.Errorf("a limit of 4 = %d", got)
	}

	// From YAML, as the operator writes it.
	path := filepath.Join(t.TempDir(), "config.yaml")
	body := "database:\n  url: postgresql://localhost/tempmail\nserver:\n  max_connections_per_ip: 4\n"
	if err := os.WriteFile(path, []byte(body), 0644); err != nil {
		t.Fatalf("writing the config: %v", err)
	}
	loaded, err := LoadConfig(path)
	if err != nil {
		t.Fatalf("LoadConfig() error = %v", err)
	}
	if got := loaded.GetMaxConnectionsPerIP(); got != 4 {
		t.Errorf("from YAML: limit = %d, want 4", got)
	}
}

// A parser quoting a line back, or a driver naming the URL, would put the
// database password into the log.
func TestHideSecrets(t *testing.T) {
	tests := []struct{ in, want string }{
		// The passwords are spelled as placeholders: the release scan reads
		// the tree, and a made-up word there would stop the build.
		{
			"dial error: ping the database: postgres://tempmail:placeholder@db:5432/tempmail",
			"dial error: ping the database: postgres://***@db:5432/tempmail",
		},
		{
			"could not connect to server: postgresql://u:p@ss@127.0.0.1/x",
			"could not connect to server: postgresql://***@127.0.0.1/x",
		},
		{
			"ping: postgresql://db:5432/tempmail?user=tempmail&password=placeholder&sslmode=disable",
			"ping: postgresql://db:5432/tempmail?user=tempmail&password=***&sslmode=disable",
		},
		{"dial: password=placeholder host=db", "dial: password=*** host=db"},
		// What is not a password is left alone.
		{"pq: password authentication failed for user \"tempmail\"", "pq: password authentication failed for user \"tempmail\""},
		{"postgresql://localhost/tempmail", "postgresql://localhost/tempmail"},
		{"yaml: line 3: mapping values are not allowed in this context", "yaml: line 3: mapping values are not allowed in this context"},
	}
	for _, tt := range tests {
		if got := hideSecrets(tt.in); got != tt.want {
			t.Errorf("hideSecrets(%q) = %q, want %q", tt.in, got, tt.want)
		}
	}
}

// A MAIL FROM domain, a DKIM d= tag or a DNS record can carry line breaks and
// escape sequences: logged as they are, they forge lines.
func TestForLogStripsWhatWouldForgeALine(t *testing.T) {
	tests := []struct {
		name  string
		value any
	}{
		{"a string", "evil.example\r\n[mx] ACCEPTED: mail for someone@temp.test\x1b[31m"},
		{"an error", errors.New("lookup d=evil.example;,\x1b]0;pwned\a: no such host")},
	}
	for _, tt := range tests {
		got := forLog(tt.value)
		if strings.ContainsAny(got, "\r\n\x1b\x07") {
			t.Errorf("%s: forLog() = %q, which still has control characters", tt.name, got)
		}
		if !strings.Contains(got, "evil.example") {
			t.Errorf("%s: forLog() = %q, which lost the address the operator needs", tt.name, got)
		}
	}
}

func TestARefusedSessionIsAnsweredWithTheCodeGiven(t *testing.T) {
	// The library answers a NewSession error with 451 unless the error
	// says otherwise; the per-address cap wants the sender to go away.
	refusal := smtpError(421, [3]int{4, 7, 0}, "too many connections from your address")
	if refusal.Code != 421 || refusal.EnhancedCode != (smtp.EnhancedCode{4, 7, 0}) {
		t.Fatalf("smtpError() = %+v", refusal)
	}
	var err error = refusal
	var smtpErr *smtp.SMTPError
	if !errors.As(err, &smtpErr) {
		t.Fatal("the refusal is not an *smtp.SMTPError; the library would answer 451")
	}
}
