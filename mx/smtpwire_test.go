package main

import (
	"bufio"
	"context"
	"fmt"
	"io"
	"net"
	"strings"
	"testing"
	"time"

	"github.com/emersion/go-smtp"
)

// These tests talk SMTP to the real server, on a loopback port, with a mock
// database: what the library does with a line, a deadline or a connection
// is only visible from the other end of the wire.

// smtpFixture is a running server with a mock database.
type smtpFixture struct {
	addr   string
	server *SMTPServer
	db     *mockSessionDB
}

// startSMTP serves cfg on a loopback port. A connection gets idle time to
// wait for the next byte, and example.com is accepted.
func startSMTP(t *testing.T, cfg *Config, idle time.Duration, db *mockSessionDB) *smtpFixture {
	t.Helper()
	if db == nil {
		db = &mockSessionDB{addresses: map[string]bool{"test@example.com": true}}
	}
	cfg.Domains = append(cfg.Domains, "example.com")
	// What LoadConfig fills in for a config that leaves it out.
	if cfg.Server.MaxMsgSizeMB == 0 {
		cfg.Server.MaxMsgSizeMB = 10
	}

	// Sessions take the current config, not the one the backend was made
	// with; whatever an earlier test left there is not this test's.
	prev := GetCurrentConfig()
	t.Cleanup(func() { SetCurrentConfig(prev) })
	SetCurrentConfig(cfg)

	server, err := NewSMTPServer(cfg, nil)
	if err != nil {
		t.Fatalf("NewSMTPServer() error = %v", err)
	}
	backend := server.server.Backend.(*Backend)
	backend.db = db
	server.server.ReadTimeout = idle

	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("listening: %v", err)
	}
	// As Start() hands connections on.
	go server.server.Serve(&progressListener{Listener: listener, idle: idle})
	t.Cleanup(func() { server.server.Close() })

	return &smtpFixture{addr: listener.Addr().String(), server: server, db: db}
}

// smtpClient is a sender that waits for a reply after each command.
type smtpClient struct {
	t    *testing.T
	conn net.Conn
	r    *bufio.Reader
	w    *bufio.Writer
}

// dialSMTP connects and takes the greeting.
func dialSMTP(t *testing.T, addr string) *smtpClient {
	t.Helper()
	conn, err := net.DialTimeout("tcp", addr, 2*time.Second)
	if err != nil {
		t.Fatalf("dialing %s: %v", addr, err)
	}
	t.Cleanup(func() { conn.Close() })
	c := &smtpClient{t: t, conn: conn, r: bufio.NewReader(conn), w: bufio.NewWriter(conn)}
	if greeting := c.reply(); !strings.HasPrefix(greeting, "220 ") {
		t.Fatalf("greeting = %q", greeting)
	}
	return c
}

// reply reads one reply, a multi-line one included, and returns its last line.
func (c *smtpClient) reply() string {
	c.t.Helper()
	line, err := c.maybeReply()
	if err != nil {
		c.t.Fatalf("reading a reply: %v", err)
	}
	return line
}

// maybeReply is reply for a connection that may be closed instead of
// answered.
func (c *smtpClient) maybeReply() (string, error) {
	c.conn.SetReadDeadline(time.Now().Add(5 * time.Second))
	var last string
	for {
		line, err := c.r.ReadString('\n')
		if err != nil {
			return last, err
		}
		last = line
		if len(line) < 4 || line[3] != '-' {
			return last, nil
		}
	}
}

// raw writes bytes the way a sender would, not waiting for a reply.
func (c *smtpClient) raw(s string) {
	c.t.Helper()
	c.conn.SetWriteDeadline(time.Now().Add(5 * time.Second))
	if _, err := io.WriteString(c.w, s); err != nil {
		c.t.Fatalf("sending: %v", err)
	}
	if err := c.w.Flush(); err != nil {
		c.t.Fatalf("sending: %v", err)
	}
}

// cmd sends a command and returns the last line of the reply.
func (c *smtpClient) cmd(command string) string {
	c.t.Helper()
	c.raw(command + "\r\n")
	return c.reply()
}

// want asserts the code of a reply.
func (c *smtpClient) want(step, reply, code string) {
	c.t.Helper()
	if !strings.HasPrefix(reply, code+" ") {
		c.t.Fatalf("%s = %q, want %s", step, reply, code)
	}
}

// begin sends the commands that open a transaction, up to the reply to DATA
// that lets the message follow.
func (c *smtpClient) begin() {
	c.t.Helper()
	c.want("EHLO", c.cmd("EHLO client.test"), "250")
	c.want("MAIL FROM", c.cmd("MAIL FROM:<sender@example.com>"), "250")
	c.want("RCPT TO", c.cmd("RCPT TO:<test@example.com>"), "250")
	c.want("DATA", c.cmd("DATA"), "354")
}

// The library's own limit is 2000 bytes a line, and it dropped the connection
// over a longer one: mail that is merely long-lined never arrived.
func TestALongLineIsTakenAndOnePastTheLimitEndsTheTransaction(t *testing.T) {
	f := startSMTP(t, &Config{}, 30*time.Second, nil)

	client := dialSMTP(t, f.addr)
	client.begin()
	client.raw("Subject: long\r\n\r\n" + strings.Repeat("a", 100000) + "\r\n.\r\n")
	client.want("a line of 100000 bytes", client.reply(), "250")
	if len(f.db.stored) != 1 {
		t.Fatalf("stored %d messages, want the long-lined one", len(f.db.stored))
	}

	client.begin()
	client.raw(strings.Repeat("b", int(maxSMTPLine)+16) + "\r\n.\r\n")
	// Permanent: the message can never be taken as it is, and the sender
	// must not keep trying. The library then closes the connection over the
	// line itself, and the close can overtake the refusal on its way back.
	reply, _ := client.maybeReply()
	if reply != "" && !strings.HasPrefix(reply, "552 ") {
		t.Fatalf("a line past the %d-byte limit: %q", int(maxSMTPLine), reply)
	}
	if len(f.db.stored) != 1 {
		t.Fatalf("stored %d messages; the one with the line past the limit must not be among them", len(f.db.stored))
	}
}

// The library sets the read deadline when it reads the DATA command, and
// that was the whole message's time: one on a slow line was cut off.
func TestAMessageIsNotCutOffForTakingLongerThanTheIdleTime(t *testing.T) {
	const idle = 200 * time.Millisecond
	f := startSMTP(t, &Config{}, idle, nil)

	client := dialSMTP(t, f.addr)
	client.begin()
	client.raw("Subject: slow\r\n\r\n")
	for i := 0; i < 10; i++ {
		time.Sleep(idle / 3)
		client.raw("line\r\n")
	}
	client.raw(".\r\n")
	client.want("a message that took twice the idle time", client.reply(), "250")
	if len(f.db.stored) != 1 {
		t.Fatalf("stored %d messages, want the slow one", len(f.db.stored))
	}

	// A sender that stops is still cut off, and its message is not stored.
	// It resumes within the next idle time (the one the library gives the
	// command after), so it is there to get the refusal.
	client.begin()
	client.raw("Subject: half\r\n")
	time.Sleep(idle * 3 / 2)
	client.raw("\r\nthe rest\r\n.\r\n")
	client.want("a sender that stopped for an idle time and a half", client.reply(), "451")
	if len(f.db.stored) != 1 {
		t.Fatalf("stored %d messages; the message of the sender that stopped must not be among them", len(f.db.stored))
	}
}

// go-smtp hands the chunks of a BDAT transfer to Data through a pipe, where
// the session reads them like any other message.
func TestAMessageArrivesInChunks(t *testing.T) {
	f := startSMTP(t, &Config{}, 30*time.Second, nil)

	client := dialSMTP(t, f.addr)
	client.want("EHLO", client.cmd("EHLO client.test"), "250")
	client.want("MAIL FROM", client.cmd("MAIL FROM:<sender@example.com>"), "250")
	client.want("RCPT TO", client.cmd("RCPT TO:<test@example.com>"), "250")
	first, last := "Subject: b\r\n", "\r\nhi!\r\n"
	client.raw(fmt.Sprintf("BDAT %d\r\n%s", len(first), first))
	client.want("the first chunk", client.reply(), "250")
	client.raw(fmt.Sprintf("BDAT %d LAST\r\n%s", len(last), last))
	client.want("the last chunk", client.reply(), "250")
	if len(f.db.stored) != 1 {
		t.Fatalf("stored %d messages, want the one sent in chunks", len(f.db.stored))
	}
}

func TestConnectionsPerAddressAreCapped(t *testing.T) {
	limit := 2
	f := startSMTP(t, &Config{Server: ServerConfig{MaxConnectionsPerIP: &limit}}, 30*time.Second, nil)
	if len(addressConnections) != 0 {
		t.Fatalf("%d addresses counted before any connection", len(addressConnections))
	}

	first := dialSMTP(t, f.addr)
	second := dialSMTP(t, f.addr)
	for i, c := range []*smtpClient{first, second} {
		c.want(fmt.Sprintf("connection %d of the address", i+1), c.cmd("EHLO client.test"), "250")
	}

	third := dialSMTP(t, f.addr)
	third.want("the third connection of the address", third.cmd("EHLO client.test"), "421")

	// One closed: its place is given back when the library ends its session.
	first.conn.Close()
	if n := waitForAddressConnections("127.0.0.1", 1); n != 1 {
		t.Fatalf("%d connections of the address counted after one was closed, want 1", n)
	}
	fourth := dialSMTP(t, f.addr)
	fourth.want("a connection after one of the address was closed", fourth.cmd("EHLO client.test"), "250")

	for _, c := range []*smtpClient{second, third, fourth} {
		c.conn.Close()
	}
	if n := waitForAddressConnections("127.0.0.1", 0); n != 0 {
		t.Fatalf("%d connections still counted after every connection was closed", n)
	}
}

// waitForAddressConnections waits for the address to be counted at want
// connections, and returns what is counted when it stops waiting.
func waitForAddressConnections(key string, want int) int {
	deadline := time.Now().Add(3 * time.Second)
	for {
		n := addressConnectionCount(key)
		if n == want || time.Now().After(deadline) {
			return n
		}
		time.Sleep(10 * time.Millisecond)
	}
}

func addressConnectionCount(key string) int {
	addressConnectionsMu.Lock()
	defer addressConnectionsMu.Unlock()
	return addressConnections[key]
}

func TestConnectionsAreNotCappedPerAddressUnlessSet(t *testing.T) {
	f := startSMTP(t, &Config{}, 30*time.Second, nil)
	for i := 0; i < 4; i++ {
		c := dialSMTP(t, f.addr)
		c.want(fmt.Sprintf("connection %d", i+1), c.cmd("EHLO client.test"), "250")
	}
}

func TestConnectionsAreCountedByAddressAndNotByPort(t *testing.T) {
	tests := []struct{ remote, key string }{
		{"203.0.113.7:40000", "203.0.113.7"},
		{"[2001:db8:1:2::7]:40000", "2001:db8:1:2::"},
		{"not an address", "not an address"},
	}
	for _, tt := range tests {
		if got := connectionKey(tt.remote); got != tt.key {
			t.Errorf("connectionKey(%q) = %q, want %q", tt.remote, got, tt.key)
		}
	}
}

func TestTakeAndReleaseAddressConnection(t *testing.T) {
	t.Cleanup(func() { addressConnections = map[string]int{} })
	addressConnections = map[string]int{}

	if !takeAddressConnection("a", 1) {
		t.Fatal("the first connection of an address was refused")
	}
	if takeAddressConnection("a", 1) {
		t.Error("a limit of 1 took a second connection")
	}
	releaseAddressConnection("a")
	if !takeAddressConnection("a", 1) {
		t.Error("a released connection was not given back")
	}
	// A release too many must not leave a place to take from next time.
	releaseAddressConnection("a")
	releaseAddressConnection("a")
	if n := addressConnectionCount("a"); n != 0 {
		t.Errorf("count = %d after one release too many, want 0", n)
	}
	if takeAddressConnection("a", 0) {
		t.Error("a limit of 0 took a connection")
	}
}

// A shutdown lets the connections that are busy finish, and returns when
// the time given is up.
func TestShutdownWaitsForConnectionsUntilItsTimeIsUp(t *testing.T) {
	f := startSMTP(t, &Config{}, 30*time.Second, nil)
	client := dialSMTP(t, f.addr)

	ctx, cancel := context.WithTimeout(context.Background(), 150*time.Millisecond)
	defer cancel()
	start := time.Now()
	if err := f.server.Shutdown(ctx); err != context.DeadlineExceeded {
		t.Fatalf("Shutdown() with a connection open = %v, want the deadline", err)
	}
	if waited := time.Since(start); waited < 120*time.Millisecond {
		t.Fatalf("Shutdown() returned after %v, before its deadline", waited)
	}

	client.conn.Close()
	ctx2, cancel2 := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel2()
	// The listener is closed by the first call; the second says so.
	if err := f.server.Shutdown(ctx2); err != smtp.ErrServerClosed {
		t.Fatalf("a second Shutdown() = %v, want ErrServerClosed", err)
	}
}

func TestShutdownReturnsAtOnceWithNothingToWaitFor(t *testing.T) {
	f := startSMTP(t, &Config{}, 30*time.Second, nil)
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	start := time.Now()
	if err := f.server.Shutdown(ctx); err != nil {
		t.Fatalf("Shutdown() error = %v", err)
	}
	if waited := time.Since(start); waited > time.Second {
		t.Fatalf("Shutdown() took %v with no connection open", waited)
	}
}

func TestTheServerTakesLongLines(t *testing.T) {
	server, err := NewSMTPServer(&Config{Domains: []string{"example.com"}}, nil)
	if err != nil {
		t.Fatalf("NewSMTPServer() error = %v", err)
	}
	if server.server.MaxLineLength != maxSMTPLine {
		t.Errorf("MaxLineLength = %d, want %d", server.server.MaxLineLength, int(maxSMTPLine))
	}
	if server.server.MaxLineLength <= 2000 {
		t.Errorf("MaxLineLength = %d is the library's own limit", server.server.MaxLineLength)
	}
	if server.server.ReadTimeout != 30*time.Second {
		t.Errorf("ReadTimeout = %v, want 30s", server.server.ReadTimeout)
	}
}
