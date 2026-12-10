package main

// Security audit of 1.10.1: what was changed in the MX, and what must not
// come back. Nothing here asks anything of a network: the DNS answers the
// checks need are put into the cache they read.

import (
	"bytes"
	"crypto/rand"
	"crypto/rsa"
	"crypto/x509"
	"encoding/base64"
	"errors"
	"net"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/emersion/go-msgauth/dkim"
	"gopkg.in/yaml.v3"
)

// foldedHeader is a message whose only header is "X:" followed by
// continuation lines of wire bytes each, up to about total bytes.
func foldedHeader(total, wire int) []byte {
	var b strings.Builder
	// 2 is a line that ends in LF alone, as some senders write.
	eol, fill := "\r\n", wire-3
	if wire == 2 {
		eol, fill = "\n", 0
	}
	b.WriteString("X: start" + eol)
	line := " " + strings.Repeat("a", fill) + eol
	for b.Len() < total {
		b.WriteString(line)
	}
	b.WriteString(eol + "body" + eol)
	return []byte(b.String())
}

// answerTXT is what a DNS server would say for a name, for the next minute.
func answerTXT(t *testing.T, name string, records ...string) {
	t.Helper()
	t.Cleanup(resetTXTCache)
	txtCacheMu.Lock()
	txtCache[name] = txtCacheEntry{records: records, expires: time.Now().Add(time.Minute)}
	txtCacheMu.Unlock()
}

// --- the DKIM check ---------------------------------------------------------

func TestDKIMHeaderShape(t *testing.T) {
	folded := dkimHeaderShape(foldedHeader(512<<10, 3))
	if folded.signed {
		t.Error("a header without DKIM-Signature is signed")
	}
	if folded.work <= maxDKIMHeaderWork {
		t.Errorf("512 KiB of 3-byte lines: work = %d, want more than %d", folded.work, maxDKIMHeaderWork)
	}

	normal := dkimHeaderShape([]byte("Received: from a (b) by c; Mon, 1 Dec 2026 00:00:00 +0000\r\n" +
		"DKIM-Signature: v=1; d=Example.COM; s=sel;\r\n\th=from:subject; b=xxx\r\n" +
		"From: a@example.com\r\nSubject: hi\r\n\r\nbody\r\n"))
	if !normal.signed {
		t.Error("DKIM-Signature with an upper-case S and a folded value is signed")
	}
	if normal.work > 4096 {
		t.Errorf("a header folded the way mail is: work = %d, want a few bytes", normal.work)
	}

	for name, raw := range map[string]string{
		"lower-case field name": "dkim-signature: v=1; d=x.test\r\n\r\nbody",
		"only LF ends":          "DKIM-Signature: v=1; d=x.test\n\nbody\n",
	} {
		if !dkimHeaderShape([]byte(raw)).signed {
			t.Errorf("%s: not seen as signed", name)
		}
	}
	if dkimHeaderShape([]byte("Subject: x\r\n\r\nDKIM-Signature: v=1; d=x.test\r\n")).signed {
		t.Error("a DKIM-Signature after the header, in the body, counts")
	}
	if dkimHeaderShape(nil).signed {
		t.Error("an empty message is signed")
	}
}

func TestAFoldedHeaderIsNotReadByTheDKIMLibrary(t *testing.T) {
	cfg := &Config{}
	cfg.Validation.CheckDKIM = true
	v := NewValidator(cfg)

	for name, raw := range map[string][]byte{
		// Before the look came first, half a MiB cost 13 s of one core, and
		// the cost grew with the square of the size.
		"unsigned, 2 MiB":  foldedHeader(2<<20, 3),
		"unsigned, LF":     foldedHeader(2<<20, 2),
		"signed, 1 MiB":    append([]byte("DKIM-Signature: v=1; d=x.test; s=a; h=from; b=x\r\n"), foldedHeader(1<<20, 3)...),
		"signed, one line": append([]byte("DKIM-Signature: v=1; d=x.test; s=a; h=from; b=x\r\n"), foldedHeader(256<<10, 2048)...),
	} {
		start := time.Now()
		result := v.ValidateEmail(raw, "a@b.test", "127.0.0.1", "client.test")
		if elapsed := time.Since(start); elapsed > 3*time.Second {
			t.Errorf("%s: the DKIM check took %s", name, elapsed)
		}
		if result.DKIMValid != nil && *result.DKIMValid {
			t.Errorf("%s: DKIM valid", name)
		}
	}
}

// --- DMARC: for the domain the mail says it is from -------------------------

func TestHeaderFromDomain(t *testing.T) {
	for _, c := range []struct{ raw, want string }{
		{"From: security@bank.test\r\nSubject: x\r\n\r\nbody\r\n", "bank.test"},
		{"From: \"Bank\" <SECURITY@Bank.Test>\r\n\r\nbody\r\n", "bank.test"},
		{"FROM: a@bank.test\r\n\r\nbody\r\n", "bank.test"},
		{"From: a@first.test,\r\n b@second.test\r\n\r\nbody\r\n", "first.test"},
		{"Received: by c\r\nFrom: a@bank.test\r\n\r\nFrom: in@the.body\r\n", "bank.test"},
		{"Subject: no sender\r\n\r\nbody\r\n", ""},
		// A header that never ends holds the field, body or none.
		{"From: in@the.header\r\n", "the.header"},
		{"Subject: x\n\nFrom: in@the.body\n", ""},
		{"", ""},
		{"From: not an address at all\r\n\r\nbody\r\n", ""},
	} {
		if got := headerFromDomain([]byte(c.raw)); got != c.want {
			t.Errorf("headerFromDomain(%q) = %q, want %q", c.raw, got, c.want)
		}
	}
}

func TestAlignedDomain(t *testing.T) {
	for _, pair := range [][2]string{
		{"bank.test", "bank.test"},
		{"mail.bank.test", "bank.test"},
		{"bank.test", "mail.bank.test"},
		{"example.co.uk", "sub.example.co.uk"},
		{"BANK.test.", "bank.TEST"},
	} {
		if !alignedDomain(pair[0], pair[1]) {
			t.Errorf("%s and %s are of one organisation, said not aligned", pair[0], pair[1])
		}
	}
	for _, pair := range [][2]string{
		{"attacker.test", "bank.test"},
		{"bank.test.attacker.test", "bank.test"},
		{"other.co.uk", "example.co.uk"},
		{"", "bank.test"},
		{"attacker.test", ""},
		{"", ""},
	} {
		if alignedDomain(pair[0], pair[1]) {
			t.Errorf("%s and %s are not of one organisation, said aligned", pair[0], pair[1])
		}
	}
}

func TestValidateDMARCAligned(t *testing.T) {
	answerTXT(t, "_dmarc.bank.test", "v=DMARC1; p=reject")
	v := NewValidator(&Config{})

	for _, c := range []struct {
		domain    string
		spf, dkim bool
		want      string
	}{
		{"bank.test", false, false, "fail"},
		{"bank.test", false, true, "pass"},
		{"bank.test", true, false, "pass"},
		{"bank.test", true, true, "pass"},
		{"", true, true, "none"},
	} {
		if got := v.validateDMARCAligned(c.domain, c.spf, c.dkim); got != c.want {
			t.Errorf("validateDMARCAligned(%q, spf=%v, dkim=%v) = %q, want %q", c.domain, c.spf, c.dkim, got, c.want)
		}
	}
}

// A mail signed by its real sender passes DKIM whatever From it carries. It
// must not pass DMARC for a From of another organisation: until 1.10.1 any
// valid signature, and any SPF pass of the envelope, made it pass.
func TestAMailSignedByAnotherDomainDoesNotPassDMARC(t *testing.T) {
	key, err := rsa.GenerateKey(rand.Reader, 1024)
	if err != nil {
		t.Fatalf("making a key: %v", err)
	}
	spki, err := x509.MarshalPKIXPublicKey(&key.PublicKey)
	if err != nil {
		t.Fatalf("the public key: %v", err)
	}
	answerTXT(t,
		"sel._domainkey.attacker.test",
		"v=DKIM1; k=rsa; p="+base64.StdEncoding.EncodeToString(spki),
	)
	answerTXT(t, "attacker.test", "v=spf1 ip4:127.0.0.1 -all")
	answerTXT(t, "mail.attacker.test", "v=spf1 ip4:127.0.0.1 -all")
	answerTXT(t, "bank.test", "v=spf1 ip4:192.0.2.10 -all")
	answerTXT(t, "_dmarc.bank.test", "v=DMARC1; p=reject")
	answerTXT(t, "_dmarc.attacker.test", "v=DMARC1; p=none")

	signed := func(from string) []byte {
		message := "From: " + from + "\r\nSubject: pay now\r\n\r\nbody\r\n"
		var out bytes.Buffer
		err := dkim.Sign(&out, strings.NewReader(message), &dkim.SignOptions{
			Domain:                 "attacker.test",
			Selector:               "sel",
			Signer:                 key,
			HeaderCanonicalization: dkim.CanonicalizationRelaxed,
			BodyCanonicalization:   dkim.CanonicalizationRelaxed,
			HeaderKeys:             []string{"From", "Subject"},
		})
		if err != nil {
			t.Fatalf("signing: %v", err)
		}
		return out.Bytes()
	}

	cfg := &Config{}
	cfg.Validation.CheckDKIM = true
	cfg.Validation.CheckSPF = true
	cfg.Validation.CheckDMARC = true
	v := NewValidator(cfg)

	for _, c := range []struct {
		name, headerFrom, envelopeFrom string
		spf, dmarc                     string
	}{
		// Sent and signed by attacker.test, saying it is bank.test: the
		// signature holds and SPF passes, neither for bank.test.
		{"forged From", "security@bank.test", "bounce@attacker.test", "pass", "fail"},
		{"forged From and envelope", "security@bank.test", "bounce@bank.test", "fail", "fail"},
		// Its own mail, from the domain or from a host of it.
		{"own From", "security@attacker.test", "bounce@attacker.test", "pass", "pass"},
		{"own From, a host of it", "noreply@mail.attacker.test", "bounce@mail.attacker.test", "pass", "pass"},
	} {
		result := v.ValidateEmail(signed(c.headerFrom), c.envelopeFrom, "127.0.0.1", "attacker.test")
		if result.DKIMValid == nil || !*result.DKIMValid {
			t.Errorf("%s: DKIM valid = %v, want true", c.name, result.DKIMValid)
		}
		if result.SPFResult != c.spf {
			t.Errorf("%s: SPF = %q, want %q", c.name, result.SPFResult, c.spf)
		}
		if result.DMARCResult != c.dmarc {
			t.Errorf("%s: DMARC = %q, want %q", c.name, result.DMARCResult, c.dmarc)
		}
	}
}

// --- the session ---------------------------------------------------------------

// A MAIL inside a transaction used to be taken: the library kept the
// recipients of the first one, answered DATA for them, read the whole
// message and was then refused.
func TestMailInsideATransactionIsOutOfSequence(t *testing.T) {
	fixture := startSMTP(t, &Config{}, 5*time.Second, nil)
	c := dialSMTP(t, fixture.addr)
	c.want("EHLO", c.cmd("EHLO client.test"), "250")
	c.want("MAIL FROM", c.cmd("MAIL FROM:<sender@example.com>"), "250")
	c.want("RCPT TO", c.cmd("RCPT TO:<test@example.com>"), "250")

	reply := c.cmd("MAIL FROM:<bounce@bank.test>")
	if !strings.HasPrefix(reply, "503 ") {
		t.Fatalf("MAIL inside a transaction = %q, want 503", reply)
	}

	// The first transaction stands as it was.
	c.want("DATA", c.cmd("DATA"), "354")
	c.raw("Subject: first\r\n\r\nbody\r\n.\r\n")
	c.want("end of message", c.reply(), "250")
	if len(fixture.db.stored) != 1 || fixture.db.stored[0].to != "test@example.com" {
		t.Fatalf("stored = %v, want one message to test@example.com", fixture.db.stored)
	}

	// After the message a new transaction opens as usual, and RSET closes one.
	c.want("MAIL FROM again", c.cmd("MAIL FROM:<bounce@bank.test>"), "250")
	c.want("RSET", c.cmd("RSET"), "250")
	c.want("MAIL FROM after RSET", c.cmd("MAIL FROM:<sender@example.com>"), "250")
}

// startSMTPLimited serves a server whose connections may last `limit` in all.
func startSMTPLimited(t *testing.T, limit time.Duration) string {
	t.Helper()
	cfg := &Config{Domains: []string{"example.com"}}
	cfg.Server.MaxMsgSizeMB = 10
	prev := GetCurrentConfig()
	t.Cleanup(func() { SetCurrentConfig(prev) })
	SetCurrentConfig(cfg)

	server, err := NewSMTPServer(cfg, nil)
	if err != nil {
		t.Fatalf("NewSMTPServer() error = %v", err)
	}
	server.server.Backend.(*Backend).db = &mockSessionDB{addresses: map[string]bool{"test@example.com": true}}
	server.server.ReadTimeout = 5 * time.Second

	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("listening: %v", err)
	}
	go server.server.Serve(&progressListener{Listener: listener, idle: 5 * time.Second, limit: limit})
	t.Cleanup(func() { server.server.Close() })
	return listener.Addr().String()
}

// The idle time follows every byte, so one byte now and then kept a
// connection open for good. A connection now has a time of its own.
func TestAConnectionEndsWhenItsTimeIsUp(t *testing.T) {
	server, client := net.Pipe()
	defer client.Close()
	defer server.Close()
	conn := &progressConn{Conn: server, idle: time.Second, limit: 80 * time.Millisecond, opened: time.Now()}

	go func() {
		client.Write([]byte("a"))
		time.Sleep(400 * time.Millisecond)
		client.Write([]byte("b"))
	}()
	buf := make([]byte, 1)
	if _, err := conn.Read(buf); err != nil {
		t.Fatalf("first read: %v", err)
	}
	// The next byte comes, but after the time of the connection: the read
	// ends when that time is up, not when the byte arrives.
	start := time.Now()
	_, err := conn.Read(buf)
	if err == nil {
		t.Fatal("the read went on past the time of the connection")
	}
	var netErr net.Error
	if !errors.As(err, &netErr) || !netErr.Timeout() {
		t.Fatalf("error = %v, want a timeout", err)
	}
	if elapsed := time.Since(start); elapsed > 300*time.Millisecond {
		t.Fatalf("the read ended after %s", elapsed)
	}
	if _, err := conn.Read(buf); !errors.As(err, &netErr) || !netErr.Timeout() {
		t.Fatalf("a read after the time of the connection: %v, want a timeout", err)
	}
}

func TestAConnectionIsAnsweredWhenItsTimeIsUp(t *testing.T) {
	c := dialSMTP(t, startSMTPLimited(t, 300*time.Millisecond))
	c.want("EHLO", c.cmd("EHLO client.test"), "250")
	// One byte of the next command, then a pause longer than the time of the
	// connection. What was sent is answered as far as it goes ("N" is no
	// command), and then the connection ends.
	c.raw("N")
	time.Sleep(350 * time.Millisecond)
	ended := false
	for i := 0; i < 3 && !ended; i++ {
		reply, err := c.maybeReply()
		if err != nil {
			t.Fatalf("no reply %d: %v", i+1, err)
		}
		ended = strings.HasPrefix(reply, "421 ")
	}
	if !ended {
		t.Fatal("three replies, none the 421 of a connection that ended")
	}
	if _, err := c.maybeReply(); err == nil {
		t.Fatal("the connection went on after its time")
	}
}

func TestMaxSessionSeconds(t *testing.T) {
	zero, ten := 0, 600
	for _, c := range []struct {
		set  *int
		want int
	}{
		{nil, 1800},
		{&zero, 0},
		{&ten, 600},
	} {
		cfg := &Config{}
		cfg.Server.MaxSessionSeconds = c.set
		if got := cfg.GetMaxSessionSeconds(); got != c.want {
			t.Errorf("GetMaxSessionSeconds() = %d, want %d", got, c.want)
		}
	}

	path := filepath.Join(t.TempDir(), "config.yaml")
	base := "database:\n  url: 'postgresql://x:y@127.0.0.1:5432/z?sslmode=disable'\n"
	for _, c := range []struct {
		text string
		want int
	}{
		{base, 1800},
		{base + "server:\n  max_session_seconds: 900\n", 900},
		{base + "server:\n  max_session_seconds: 0\n", 0},
	} {
		if err := os.WriteFile(path, []byte(c.text), 0o600); err != nil {
			t.Fatal(err)
		}
		cfg, err := LoadConfig(path)
		if err != nil {
			t.Fatalf("LoadConfig(%q): %v", c.text, err)
		}
		if got := cfg.GetMaxSessionSeconds(); got != c.want {
			t.Errorf("LoadConfig(%q).GetMaxSessionSeconds() = %d, want %d", c.text, got, c.want)
		}
	}

	var parsed ServerConfig
	if err := yaml.Unmarshal([]byte("max_session_seconds: 120\n"), &parsed); err != nil || parsed.MaxSessionSeconds == nil || *parsed.MaxSessionSeconds != 120 {
		t.Errorf("yaml: %v, %v", err, parsed.MaxSessionSeconds)
	}
}

// --- what the log may say ----------------------------------------------------

func TestHideSecretsHoldsWhateverThePasswordHolds(t *testing.T) {
	for _, c := range []struct{ in, want string }{
		{"failed to ping database: postgresql://tempmail:SECR/ETWORD@postgres:5432/tempmail",
			"failed to ping database: postgresql://***@postgres:5432/tempmail"},
		{"failed to ping database: 'host=postgres password = SECRETWORD dbname=tempmail'",
			"failed to ping database: 'host=postgres password = *** dbname=tempmail'"},
		{"line 3: cannot unmarshal !!str `SECRETWORD` into bool", "line 3: cannot unmarshal !!str `***` into bool"},
		{"failed to ping database: postgresql://***@postgres:5432/tempmail?sslmode=disable",
			"failed to ping database: postgresql://***@postgres:5432/tempmail?sslmode=disable"},
		{"dial tcp 10.0.0.1:5432: connection refused", "dial tcp 10.0.0.1:5432: connection refused"},
	} {
		if got := hideSecrets(c.in); got != c.want {
			t.Errorf("hideSecrets(%q)\n  = %q\nwant %q", c.in, got, c.want)
		}
	}
}
