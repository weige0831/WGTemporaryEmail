package main

import (
	"context"
	"crypto/tls"
	"fmt"
	"log"
	"net"
	"sync"
	"time"

	"github.com/emersion/go-smtp"
	"golang.org/x/net/netutil"
)

// maxSMTPLine is the longest line of input the server takes, commands and
// message lines alike. The library's own limit is 2000 bytes, the standard's
// 998 characters plus a margin: mail that is merely long-lined - a signature
// not folded, an attachment sent as one unwrapped base64 line, minified
// HTML - had its connection dropped over it, and the sender retried until it
// gave up. Memory for a line is bounded by this, per connection.
const maxSMTPLine = 256 << 10

// Backend implements SMTP server backend
type Backend struct {
	cfg       *Config
	db        SessionDB
	validator *Validator
	domains   *DomainSet
}

// NewBackend creates a new SMTP backend
func NewBackend(cfg *Config, db SessionDB, validator *Validator) *Backend {
	return &Backend{
		cfg:       cfg,
		db:        db,
		validator: validator,
		domains:   cfg.GetDomainSet(),
	}
}

// NewSession creates a new SMTP session
func (bkd *Backend) NewSession(c *smtp.Conn) (smtp.Session, error) {
	remoteAddr := c.Conn().RemoteAddr().String()
	hostname := c.Hostname()

	// Use the latest config so hot-reloaded settings (domains, message size
	// limit) apply to new sessions without a restart.
	cfg := GetCurrentConfig()
	if cfg == nil {
		cfg = bkd.cfg
	}

	// Check if TLS is enabled
	tlsInfo := ""
	if tlsConn, ok := c.Conn().(*tls.Conn); ok {
		state := tlsConn.ConnectionState()
		tlsInfo = fmt.Sprintf(" [TLS %s]", tlsVersionString(state.Version))
	}

	log.Printf("[%s] New connection from: %s%s", sanitizeForLog(remoteAddr), sanitizeForLog(hostname), tlsInfo)

	// Per address, when the operator set a limit: one host must not be able
	// to take every connection the server has. Behind a port forwarder that
	// does not pass the client address on, every client has the same one, so
	// this is off unless set.
	var release func()
	if limit := cfg.GetMaxConnectionsPerIP(); limit > 0 {
		key := connectionKey(remoteAddr)
		if !takeAddressConnection(key, limit) {
			log.Printf("[%s] REJECTED: too many connections from %s", sanitizeForLog(remoteAddr), key)
			return nil, smtpError(421, [3]int{4, 7, 0}, "too many connections from your address")
		}
		release = func() { releaseAddressConnection(key) }
	}

	session := NewSession(remoteAddr, hostname, cfg, bkd.db, bkd.validator, cfg.GetDomainSet())
	session.release = release
	return session, nil
}

// connectionKey is what connections are counted by: the address, an IPv6
// one by its /64 (see limitKey).
func connectionKey(remoteAddr string) string {
	host, _, err := net.SplitHostPort(remoteAddr)
	if err != nil {
		return remoteAddr
	}
	return limitKey(host)
}

var (
	addressConnectionsMu sync.Mutex
	addressConnections   = map[string]int{}
)

// takeAddressConnection counts one more connection of key, and says whether
// limit allows it.
func takeAddressConnection(key string, limit int) bool {
	addressConnectionsMu.Lock()
	defer addressConnectionsMu.Unlock()
	if addressConnections[key] >= limit {
		return false
	}
	addressConnections[key]++
	return true
}

// releaseAddressConnection gives a connection of key back.
func releaseAddressConnection(key string) {
	addressConnectionsMu.Lock()
	defer addressConnectionsMu.Unlock()
	if addressConnections[key]--; addressConnections[key] <= 0 {
		delete(addressConnections, key)
	}
}

// SMTPServer wraps the SMTP server
type SMTPServer struct {
	server *smtp.Server
	cfg    *Config
	// TLS state is fixed for the lifetime of the server (see ReloadTLS).
	tlsEnabledAtStart bool
}

// NewSMTPServer creates a new SMTP server
func NewSMTPServer(cfg *Config, db *DB) (*SMTPServer, error) {
	// Create validator (if validation is enabled)
	var validator *Validator
	if cfg.Validation.CheckDKIM || cfg.Validation.CheckSPF || cfg.Validation.CheckDMARC {
		validator = NewValidator(cfg)
		log.Printf("Email validation enabled - DKIM: %v, SPF: %v, DMARC: %v",
			cfg.Validation.CheckDKIM, cfg.Validation.CheckSPF, cfg.Validation.CheckDMARC)
	} else {
		log.Println("Email validation disabled")
	}

	// Create backend
	backend := NewBackend(cfg, db, validator)

	// Create SMTP server
	s := smtp.NewServer(backend)

	// Configure server
	s.Addr = fmt.Sprintf("0.0.0.0:%d", cfg.Server.MXPort)
	s.Domain = cfg.Server.Hostname
	s.ReadTimeout = 30 * time.Second
	s.WriteTimeout = 30 * time.Second
	s.MaxMessageBytes = cfg.GetMaxMessageSize()
	s.MaxRecipients = 50 // Reasonable limit for tempmail
	s.MaxLineLength = maxSMTPLine
	s.AllowInsecureAuth = false
	// go-smtp v0.25 removed the AuthDisabled switch: AUTH is only advertised
	// when the session implements an auth mechanism. Session.AuthPlain returns
	// an error, so this remains a receive-only MX with no usable login.

	// Configure TLS if enabled. The certificate is loaded lazily on every
	// STARTTLS handshake (tls.Config.GetCertificate), so renewals apply
	// without a restart.
	if cfg.TLS.Enabled {
		loader := newCertLoader(cfg.TLS.CertFile, cfg.TLS.KeyFile)
		if loader.FilesExist() {
			log.Printf("✓ TLS/STARTTLS enabled (cert: %s)", cfg.TLS.CertFile)
		} else {
			log.Printf("⚠ TLS enabled but certificates not found at %s - STARTTLS will fail until certs are issued", cfg.TLS.CertFile)
		}
		s.TLSConfig = buildTLSConfig(cfg.TLS.CertFile, cfg.TLS.KeyFile)
	} else {
		log.Printf("⚠ TLS/STARTTLS disabled - connections will be unencrypted")
	}

	perIP := "no limit"
	if n := cfg.GetMaxConnectionsPerIP(); n > 0 {
		perIP = fmt.Sprintf("%d at once", n)
	}

	log.Printf("SMTP MX Server configured:")
	log.Printf("  Listen address: %s", s.Addr)
	log.Printf("  Server domain: %s", s.Domain)
	log.Printf("  Max message size: %d MB", cfg.Server.MaxMsgSizeMB)
	log.Printf("  Max line length: %d KB", maxSMTPLine/1024)
	log.Printf("  Max recipients: %d", s.MaxRecipients)
	log.Printf("  Message rate limit: %s", describeLimit(cfg.GetMaxMessagesPerHourIP(), "per hour per source IP"))
	log.Printf("  Max MIME parts: %s", describeLimit(cfg.GetMaxMIMEParts(), "per message"))
	log.Printf("  Connections per IP: %s", perIP)
	log.Printf("  Session limit: %s", describeLimit(cfg.GetMaxSessionSeconds(), "seconds"))
	log.Printf("  Concurrent DATA: %d messages up to %d KB, %d larger", maxConcurrentDataParses, largeMessageBytes/1024, maxConcurrentLargeData)
	log.Printf("  Accepted domains: %v", cfg.Domains)

	return &SMTPServer{
		server:            s,
		cfg:               cfg,
		tlsEnabledAtStart: cfg.TLS.Enabled,
	}, nil
}

// Start starts the SMTP server.
//
// The listener is wrapped in a connection cap: go-smtp spawns one goroutine per
// connection and re-arms the read deadline on every command, so without a limit
// an attacker can hold thousands of sessions open indefinitely.
func (s *SMTPServer) Start() error {
	limit := s.cfg.GetMaxConnections()
	log.Printf("🚀 Starting SMTP MX server on %s (max %d connections)", s.server.Addr, limit)
	log.Printf("✉️  Ready to receive emails for domains: %v", s.cfg.Domains)

	listener, err := net.Listen("tcp", s.server.Addr)
	if err != nil {
		return fmt.Errorf("SMTP listen error: %w", err)
	}
	if proxyProtocol() {
		log.Printf("PROXY protocol: the client address is read from the start of every connection")
		// Under the cap: a connection without a header is closed by its
		// first read and ends at once.
		listener = &proxyListener{Listener: listener, idle: s.server.ReadTimeout}
	}
	// Outermost, so that every byte read, the PROXY header included, moves
	// the deadline.
	listener = &progressListener{
		Listener: listener,
		idle:     s.server.ReadTimeout,
		limit:    time.Duration(s.cfg.GetMaxSessionSeconds()) * time.Second,
	}
	if err := s.server.Serve(netutil.LimitListener(listener, limit)); err != nil {
		return fmt.Errorf("SMTP server error: %w", err)
	}
	return nil
}

// progressListener gives every connection the idle time for its next bytes,
// whatever the library reads through it. The library sets the read deadline
// when it reads a command, and for DATA that was the whole message's time: a
// message on a slow line was cut off midway, and the sender retried until it
// gave up. Here the deadline follows the bytes instead. A sender that keeps
// sending is never cut off by the idle time; one that stops is, after it.
//
// A connection also has a limit on how long it may last in all. The idle time
// follows the bytes, so one byte now and then kept a connection open for
// good: a handful of idle sockets that never got past the banner was all it
// took to fill the connection cap, with every other sender waiting. A sender
// that reaches the limit is answered like one that fell idle, and connects
// again; a mail transfer cut by it is sent again.
//
// It has to be the connection and not the reader the session is handed: the
// library's data reader only returns from a read once the caller's buffer is
// full, so a reader wrapped around it reports progress in buffers, not bytes.
type progressListener struct {
	net.Listener
	idle time.Duration
	// The most a connection may last; 0 is no limit.
	limit time.Duration
}

func (l *progressListener) Accept() (net.Conn, error) {
	c, err := l.Listener.Accept()
	if err != nil {
		return nil, err
	}
	return &progressConn{Conn: c, idle: l.idle, limit: l.limit, opened: time.Now()}, nil
}

type progressConn struct {
	net.Conn
	idle   time.Duration
	limit  time.Duration
	opened time.Time
}

// errSessionTooLong ends a connection that has run out of its time. It is a
// timeout as the library reads one, so the connection is answered with the
// 421 of an idle one and closed.
type errSessionTooLong struct{}

func (errSessionTooLong) Error() string   { return "the connection has run out of its time" }
func (errSessionTooLong) Timeout() bool   { return true }
func (errSessionTooLong) Temporary() bool { return true }

func (c *progressConn) Read(p []byte) (int, error) {
	if c.limit > 0 && !time.Now().Before(c.opened.Add(c.limit)) {
		return 0, errSessionTooLong{}
	}
	n, err := c.Conn.Read(p)
	if n > 0 {
		// A deadline that cannot be set ends the read: the connection is in
		// no state to go on.
		if derr := c.Conn.SetReadDeadline(c.deadline()); derr != nil {
			return n, derr
		}
	}
	return n, err
}

// deadline is when the next byte has to be there: an idle time after this
// one, or the end of the connection's time, whichever comes first.
func (c *progressConn) deadline() time.Time {
	deadline := time.Now().Add(c.idle)
	if c.limit > 0 {
		if end := c.opened.Add(c.limit); end.Before(deadline) {
			return end
		}
	}
	return deadline
}

// ReloadTLS re-evaluates STARTTLS support after a config hot-reload.
//
// smtp.Server.TLSConfig is read by the library from connection goroutines and
// is not synchronized, so this never writes it after startup - doing so was a
// data race. Certificates are already re-read per handshake by the lazy
// certLoader, so renewals need no reload at all; flipping tls.enabled itself
// requires restarting the container.
func (s *SMTPServer) ReloadTLS(cfg *Config) {
	if cfg.TLS.Enabled != s.tlsEnabledAtStart {
		log.Printf("TLS setting changed (enabled=%v -> %v): restart the mx container to apply it",
			s.tlsEnabledAtStart, cfg.TLS.Enabled)
	}
}

// Shutdown stops taking connections and gives the ones in flight until ctx
// ends to finish what they are doing. A message half received when the time
// is up is not lost for good: its sender does not get an acknowledgement,
// and sends it again.
func (s *SMTPServer) Shutdown(ctx context.Context) error {
	return s.server.Shutdown(ctx)
}

// Close shuts down the SMTP server, connections included
func (s *SMTPServer) Close() error {
	log.Println("Shutting down SMTP server...")
	return s.server.Close()
}

// tlsVersionString returns a human-readable TLS version string
func tlsVersionString(version uint16) string {
	switch version {
	case tls.VersionTLS10:
		return "TLS 1.0"
	case tls.VersionTLS11:
		return "TLS 1.1"
	case tls.VersionTLS12:
		return "TLS 1.2"
	case tls.VersionTLS13:
		return "TLS 1.3"
	default:
		return fmt.Sprintf("Unknown (0x%04X)", version)
	}
}

// describeLimit renders 0/negative limits as "unlimited" for the startup log,
// so the operator can see from `docker compose logs mx` whether a guard is on.
func describeLimit(limit int, unit string) string {
	if limit <= 0 {
		return "unlimited"
	}
	return fmt.Sprintf("%d %s", limit, unit)
}
