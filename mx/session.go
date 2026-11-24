package main

import (
	"bytes"
	"errors"
	"fmt"
	"io"
	"log"
	"net"
	"net/mail"
	"strings"
	"sync"
	"time"

	"github.com/emersion/go-smtp"
	"github.com/jhillyerd/enmime"
)

// SessionDB defines the database operations needed by Session
type SessionDB interface {
	AddressExists(email string) (bool, error)
	StoreEmail(email *EmailData, attachments []AttachmentData) error
}

// Session represents an SMTP session
type Session struct {
	from       string
	to         []string
	remoteAddr string
	hostname   string
	cfg        *Config
	db         SessionDB
	validator  *Validator
	domains    *DomainSet
	rcptTries  int
}

// maxConcurrentDataParses bounds the peak memory of simultaneous DATA
// handling. enmime keeps the raw message, decoded bodies and attachments in
// memory. Six small messages are fine; the wait below also absorbs a normal
// burst instead of bouncing legitimate mail.
const maxConcurrentDataParses = 6

var dataParseSlots = make(chan struct{}, maxConcurrentDataParses)

// NewSession creates a new SMTP session
func NewSession(remoteAddr, hostname string, cfg *Config, db SessionDB, validator *Validator, domains *DomainSet) *Session {
	return &Session{
		remoteAddr: remoteAddr,
		hostname:   hostname,
		cfg:        cfg,
		db:         db,
		validator:  validator,
		domains:    domains,
	}
}

// sanitizeForLog strips control characters from attacker-controlled strings
// before they reach the log. A decoded Subject (RFC 2047) or a raw MAIL FROM
// can contain CR/LF and ANSI escapes, which would otherwise forge log lines.
func sanitizeForLog(s string) string {
	var b strings.Builder
	for _, r := range s {
		if r == '	' {
			b.WriteRune(' ')
			continue
		}
		if r < 0x20 || r == 0x7f {
			continue
		}
		b.WriteRune(r)
	}
	out := b.String()
	if len(out) > 200 {
		out = out[:200] + "..."
	}
	return out
}

// smtpError builds a typed SMTP error so the library reports the right reply
// code: permanent conditions (unknown mailbox, relay denied) must be 5xx so
// senders stop retrying, transient ones (database trouble) must be 4xx so
// legitimate mail is retried instead of bounced.
func smtpError(code int, enhanced [3]int, msg string) *smtp.SMTPError {
	return &smtp.SMTPError{
		Code:         code,
		EnhancedCode: smtp.EnhancedCode{enhanced[0], enhanced[1], enhanced[2]},
		Message:      msg,
	}
}

// Re-reading config.yaml on every rejected RCPT is attacker-controlled I/O:
// RCPT needs no authentication and can be repeated arbitrarily often on one
// connection, while reloadIfChanged hashes the whole file under a global lock.
// A domain added seconds ago still gets picked up, just at most once per
// interval across all sessions.
const rcptConfigReloadInterval = 2 * time.Second

var (
	rcptConfigReloadMu   sync.Mutex
	lastRcptConfigReload time.Time
)

// allowRcptConfigReload reports whether this rejected RCPT may trigger a config
// re-read. now is a parameter so tests can exercise the window deterministically.
func allowRcptConfigReload(now time.Time) bool {
	rcptConfigReloadMu.Lock()
	defer rcptConfigReloadMu.Unlock()
	if !lastRcptConfigReload.IsZero() && now.Sub(lastRcptConfigReload) < rcptConfigReloadInterval {
		return false
	}
	lastRcptConfigReload = now
	return true
}

// Mail is called when the client sends MAIL FROM
func (s *Session) Mail(from string, opts *smtp.MailOptions) error {
	log.Printf("[%s] MAIL FROM: <%s>", s.remoteAddr, sanitizeForLog(from))
	s.from = from
	s.to = nil
	return nil
}

// Rcpt is called when the client sends RCPT TO
func (s *Session) Rcpt(to string, opts *smtp.RcptOptions) error {
	log.Printf("[%s] RCPT TO: <%s>", s.remoteAddr, sanitizeForLog(to))

	// RCPT needs no authentication and every accepted-looking address costs a
	// DB query. Cap the attempts per transaction so one connection cannot sit
	// on the shared database pool indefinitely.
	s.rcptTries++
	if s.rcptTries > 200 {
		log.Printf("[%s] REJECTED: too many RCPT attempts", s.remoteAddr)
		return smtpError(452, [3]int{4, 7, 0}, "too many recipients, start a new transaction")
	}

	// Validate recipient address format
	addr, err := mail.ParseAddress(to)
	if err != nil {
		log.Printf("[%s] REJECTED: Invalid address format: %v", s.remoteAddr, err)
		return smtpError(550, [3]int{5, 1, 3}, "invalid recipient address")
	}

	// Extract domain
	parts := strings.Split(addr.Address, "@")
	if len(parts) != 2 {
		log.Printf("[%s] REJECTED: Invalid email format: %s", s.remoteAddr, sanitizeForLog(addr.Address))
		return smtpError(550, [3]int{5, 1, 3}, "invalid email format")
	}
	domain := strings.ToLower(parts[1])

	// Check if domain is in our allowed list. A domain added in the admin panel
	// moments ago may not be in this session's snapshot yet: re-read config.yaml
	// before answering, because a permanent 550 here bounces the sender's mail
	// for good (the previous behaviour when an operator added a domain and mail
	// arrived inside the reload interval).
	if !s.domains.Contains(domain) && allowRcptConfigReload(time.Now()) {
		if cfg := reloadIfChanged(configFilePath); cfg != nil {
			s.cfg = cfg
			s.domains = cfg.GetDomainSet()
			if s.domains.Contains(domain) {
				log.Printf("[%s] Domain %s accepted right after a config reload", s.remoteAddr, domain)
			}
		}
	}
	if !s.domains.Contains(domain) {
		log.Printf("[%s] REJECTED: Domain not accepted: %s (allowed: %v)", s.remoteAddr, sanitizeForLog(domain), s.cfg.Domains)
		return smtpError(550, [3]int{5, 7, 1}, "relay access denied")
	}

	// Normalize email address to lowercase for consistent storage
	normalizedEmail := strings.ToLower(addr.Address)

	// Check if address exists in database
	exists, err := s.db.AddressExists(normalizedEmail)
	if err != nil {
		log.Printf("[%s] ERROR: Failed to check address existence for %s: %v", s.remoteAddr, sanitizeForLog(normalizedEmail), err)
		return smtpError(451, [3]int{4, 3, 0}, "temporary server error")
	}

	if !exists {
		log.Printf("[%s] REJECTED: Address does not exist: %s", s.remoteAddr, sanitizeForLog(normalizedEmail))
		return smtpError(550, [3]int{5, 1, 1}, "mailbox unavailable")
	}

	// Accept the recipient. Duplicate RCPT commands for the same address are
	// accepted once: storing the message per duplicate would multiply both the
	// raw message and its decoded attachments in the database.
	for _, existing := range s.to {
		if existing == normalizedEmail {
			log.Printf("[%s] ACCEPTED: <%s> (already queued, not stored twice)", s.remoteAddr, normalizedEmail)
			return nil
		}
	}
	s.to = append(s.to, normalizedEmail)
	log.Printf("[%s] ACCEPTED: <%s> -> normalized as <%s> (total recipients: %d)", s.remoteAddr, sanitizeForLog(addr.Address), sanitizeForLog(normalizedEmail), len(s.to))
	return nil
}

// Data is called when the client sends DATA
func (s *Session) Data(r io.Reader) error {
	log.Printf("[%s] DATA: %s -> %d recipients", s.remoteAddr, sanitizeForLog(s.from), len(s.to))

	// A repeated MAIL/EHLO can leave the library's recipient list populated
	// while this Session's list is empty. Acknowledging DATA here would report
	// success without storing anything.
	if len(s.to) == 0 {
		log.Printf("[%s] REJECTED: DATA without accepted recipients", s.remoteAddr)
		return smtpError(503, [3]int{5, 5, 1}, "no valid recipients")
	}

	// Bound concurrent MIME parsing: the raw message, decoded bodies and
	// attachments all live in memory until StoreEmail returns. Wait briefly
	// for a slot so a normal burst queues instead of being rejected; an
	// attacker holding all slots still gets a transient refusal.
	select {
	case dataParseSlots <- struct{}{}:
		defer func() { <-dataParseSlots }()
	case <-time.After(5 * time.Second):
		log.Printf("[%s] REJECTED: too many concurrent DATA operations", s.remoteAddr)
		return smtpError(451, [3]int{4, 7, 0}, "server busy, try again later")
	}
	defer func() {
		s.from = ""
		s.to = nil
		s.rcptTries = 0
	}()

	// Count the attempt before reading. An oversized or malformed DATA must
	// still consume the per-IP budget; otherwise a sender can bypass the quota
	// by sending only messages that are rejected after the read.
	if !allowMessageFrom(s.getClientIP(), s.cfg.GetMaxMessagesPerHourIP()) {
		log.Printf("[%s] REJECTED: per-IP message rate limit exceeded", s.remoteAddr)
		return smtpError(451, [3]int{4, 7, 0}, "too many messages from your address, try again later")
	}

	// Read the message
	buf := new(bytes.Buffer)
	size, err := buf.ReadFrom(io.LimitReader(r, s.cfg.GetMaxMessageSize()))
	if err != nil {
		log.Printf("[%s] ERROR: Failed to read message: %v", s.remoteAddr, err)
		return smtpError(451, [3]int{4, 3, 0}, "error reading message")
	}

	if size >= s.cfg.GetMaxMessageSize() {
		log.Printf("[%s] REJECTED: Message too large (%d bytes, max %d)", s.remoteAddr, size, s.cfg.GetMaxMessageSize())
		return smtpError(552, [3]int{5, 3, 4}, fmt.Sprintf("message too large (max %d MB)", s.cfg.Server.MaxMsgSizeMB))
	}

	rawMessage := buf.Bytes()
	log.Printf("[%s] Received message (%d bytes)", s.remoteAddr, size)

	// Cap the number of MIME parts before the parser allocates per-part state.
	if limit := s.cfg.GetMaxMIMEParts(); limit > 0 {
		if parts := countMIMEParts(rawMessage); parts > limit {
			log.Printf("[%s] REJECTED: too many MIME parts (%d > %d)", s.remoteAddr, parts, limit)
			return smtpError(552, [3]int{5, 3, 4}, "message has too many MIME parts")
		}
	}

	// Parse the email with MIME support
	envelope, err := enmime.ReadEnvelope(bytes.NewReader(rawMessage))
	if err != nil {
		log.Printf("[%s] ERROR: Failed to parse email: %v", s.remoteAddr, err)
		return smtpError(554, [3]int{5, 6, 0}, "error processing message")
	}

	// Extract email data
	emailData := s.extractEmailData(envelope, rawMessage, size)

	// Perform validation if enabled
	if s.validator != nil {
		clientIP := s.getClientIP()
		validationResult := s.validator.ValidateEmail(rawMessage, s.from, clientIP, s.hostname)

		emailData.DKIMValid = validationResult.DKIMValid
		emailData.SPFResult = validationResult.SPFResult
		emailData.DMARCResult = validationResult.DMARCResult

		log.Printf("[%s] Validation - DKIM: %v, SPF: %s, DMARC: %s",
			s.remoteAddr, formatBoolPtr(validationResult.DKIMValid), validationResult.SPFResult, validationResult.DMARCResult)
	}

	// Extract attachments
	attachments := s.extractAttachments(envelope)
	emailData.HasAttachments = len(attachments) > 0

	log.Printf("[%s] Parsed - Subject: '%s', Attachments: %d", s.remoteAddr, sanitizeForLog(emailData.Subject), len(attachments))

	// Store email for each recipient
	for _, recipient := range s.to {
		emailData.ToAddr = recipient

		if err := s.db.StoreEmail(emailData, attachments); err != nil {
			if errors.Is(err, ErrStorageFull) {
				log.Printf("[%s] REJECTED: global storage limit reached", s.remoteAddr)
				return smtpError(452, [3]int{4, 2, 2}, "mailbox storage limit reached, try again later")
			}
			log.Printf("[%s] ERROR: Failed to store email for %s: %v", s.remoteAddr, sanitizeForLog(recipient), err)
			return smtpError(451, [3]int{4, 3, 0}, "error storing message")
		}

		log.Printf("[%s] ✓ Stored email for %s", s.remoteAddr, recipient)
	}

	log.Printf("[%s] ✓ SUCCESS: Email delivered to %d recipients", s.remoteAddr, len(s.to))
	return nil
}

// Reset is called when the client sends RSET
func (s *Session) Reset() {
	log.Printf("[%s] RSET: Transaction reset", s.remoteAddr)
	s.from = ""
	s.to = nil
	s.rcptTries = 0
}

// Logout is called when the client disconnects
func (s *Session) Logout() error {
	log.Printf("[%s] QUIT: Connection closed", s.remoteAddr)
	return nil
}

// AuthPlain is not used for MX servers (no AUTH required for receiving)
// But we implement it to satisfy the smtp.Session interface
func (s *Session) AuthPlain(username, password string) error {
	return fmt.Errorf("authentication not supported on MX server")
}

// extractEmailData extracts structured data from email envelope
func (s *Session) extractEmailData(envelope *enmime.Envelope, rawMessage []byte, size int64) *EmailData {
	// Extract headers
	messageID := envelope.GetHeader("Message-ID")
	subject := envelope.GetHeader("Subject")
	dateStr := envelope.GetHeader("Date")

	// Parse date
	var dateSent time.Time
	if dateStr != "" {
		dateSent, _ = mail.ParseDate(dateStr)
	}
	if dateSent.IsZero() {
		dateSent = time.Now()
	}

	// Collect all headers as raw text
	rawHeaders := new(bytes.Buffer)
	for key, values := range envelope.Root.Header {
		for _, val := range values {
			fmt.Fprintf(rawHeaders, "%s: %s\n", key, val)
		}
	}

	// Get body content
	bodyPlain := envelope.Text
	bodyHTML := envelope.HTML

	// If no plain text but have HTML, note it
	if bodyPlain == "" && bodyHTML != "" {
		bodyPlain = "[HTML email - plain text not provided]"
	}

	return &EmailData{
		MessageID:  messageID,
		Subject:    subject,
		FromAddr:   s.from,
		RawHeaders: rawHeaders.String(),
		BodyPlain:  bodyPlain,
		BodyHTML:   bodyHTML,
		RawMessage: rawMessage,
		SizeBytes:  size,
		ReceivedAt: time.Now().UTC(),
	}
}

// extractAttachments extracts attachment data from email envelope
func (s *Session) extractAttachments(envelope *enmime.Envelope) []AttachmentData {
	var attachments []AttachmentData

	// Process regular attachments
	for _, att := range envelope.Attachments {
		attachments = append(attachments, AttachmentData{
			Filename:    att.FileName,
			ContentType: att.ContentType,
			SizeBytes:   int64(len(att.Content)),
			Data:        att.Content,
		})
	}

	// Process inline attachments (embedded images, etc.)
	for _, inline := range envelope.Inlines {
		attachments = append(attachments, AttachmentData{
			Filename:    inline.FileName,
			ContentType: inline.ContentType,
			SizeBytes:   int64(len(inline.Content)),
			Data:        inline.Content,
		})
	}

	return attachments
}

// getClientIP extracts the client IP from remote address
func (s *Session) getClientIP() string {
	host, _, err := net.SplitHostPort(s.remoteAddr)
	if err != nil {
		return s.remoteAddr
	}
	return host
}

// formatBoolPtr formats a nullable bool pointer for logging
func formatBoolPtr(b *bool) string {
	if b == nil {
		return "null"
	}
	if *b {
		return "true"
	}
	return "false"
}

// ---- per-IP message rate limiting -----------------------------------------

type ipWindow struct {
	start time.Time
	count int
}

var (
	ipWindowsMu sync.Mutex
	ipWindows   = map[string]*ipWindow{}
)

// allowMessageFrom implements a fixed one-hour window per source IP. The table
// is pruned opportunistically so it cannot grow without bound.
func allowMessageFrom(ip string, limit int) bool {
	if limit <= 0 {
		return true
	}
	now := time.Now()

	ipWindowsMu.Lock()
	defer ipWindowsMu.Unlock()

	if len(ipWindows) > 4096 {
		for key, w := range ipWindows {
			if now.Sub(w.start) > time.Hour {
				delete(ipWindows, key)
			}
		}
	}
	// A distributed source can fill the map faster than one-hour expiry. Keep
	// memory bounded; resetting the windows is preferable to exhausting the
	// 256 MB container.
	if len(ipWindows) >= 8192 {
		log.Printf("Per-IP rate-limit table reached 8192 entries; resetting windows")
		ipWindows = make(map[string]*ipWindow)
	}

	w, ok := ipWindows[ip]
	if !ok || now.Sub(w.start) > time.Hour {
		ipWindows[ip] = &ipWindow{start: now, count: 1}
		return true
	}
	if w.count >= limit {
		return false
	}
	w.count++
	return true
}

// countMIMEParts counts multipart boundary markers so parsing work is bounded
// before the message is handed to the MIME parser.
// countMIMEParts counts boundary lines ("--" at the start of a line) in a
// single pass.
//
// It used to call bytes.Split, which allocates one slice header per line before
// the loop can stop: a 10 MB message consisting only of newlines produced ten
// million headers (~240 MB) and could take the container down. Walking the
// bytes keeps the cost linear in the message size with no allocation.
func countMIMEParts(raw []byte) int {
	parts := 0
	atLineStart := true
	for i := 0; i < len(raw); i++ {
		b := raw[i]
		if atLineStart && b == '-' && i+2 < len(raw) && raw[i+1] == '-' && raw[i+2] != '\n' {
			parts++
			if parts > 100000 {
				return parts
			}
		}
		atLineStart = b == '\n'
	}
	return parts
}
