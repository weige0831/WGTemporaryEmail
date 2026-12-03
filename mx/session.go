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
	// Short-domain module (see short_domains.go).
	ShortDomainActive(domain string) bool
	ShortAddressExists(email string) (bool, error)
	StoreShortEmail(email *EmailData, attachments []AttachmentData) error
	// RefreshShortDomain brings the set up to date for a domain that may
	// have become ready since the last poll, and says whether it is in the
	// set now.
	RefreshShortDomain(domain string) bool
}

// Session represents an SMTP session
type Session struct {
	from string
	to   []string
	// Recipients of s.to that belong to the short-domain module (keyed by
	// the normalized address). Their mail goes to the module's own tables.
	shortTo    map[string]bool
	remoteAddr string
	hostname   string
	cfg        *Config
	db         SessionDB
	validator  *Validator
	domains    *DomainSet
	rcptTries  int
}

// DATA handling keeps the raw message, decoded bodies and attachments in
// memory until StoreEmail returns, so it is bounded by two pools:
//
//   - maxConcurrentDataParses messages of up to largeMessageBytes. That is
//     nearly all mail (verification codes, notifications), and the pool is
//     sized for a full house of sessions (server.max_connections) to be in
//     DATA at once: a 451 here makes large senders such as SES retry minutes
//     later, which the user sees as mail that never arrived.
//   - maxConcurrentLargeData messages above largeMessageBytes. Each holds far
//     more memory, so only a few may be in flight. This is what bounds the
//     worst case: maxConcurrentDataParses × largeMessageBytes plus
//     maxConcurrentLargeData × max_message_size, times the parser's copies.
//
// A sender that finds a pool exhausted waits dataQueueWait for a slot instead
// of being refused at once. The wait must stay well below the server's 30s
// ReadTimeout, which keeps running while the sender queues.
const (
	maxConcurrentDataParses = 256
	maxConcurrentLargeData  = 4
	largeMessageBytes       = 512 << 10
)

// dataQueueWait is a variable so tests can shorten it.
var dataQueueWait = 10 * time.Second

var (
	dataParseSlots = make(chan struct{}, maxConcurrentDataParses)
	largeDataSlots = make(chan struct{}, maxConcurrentLargeData)
)

// acquireSlot waits up to dataQueueWait for a free slot in the pool.
func acquireSlot(slots chan struct{}) bool {
	timer := time.NewTimer(dataQueueWait)
	defer timer.Stop()
	select {
	case slots <- struct{}{}:
		return true
	case <-timer.C:
		return false
	}
}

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
	s.shortTo = nil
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
	inConfig := s.domains.Contains(domain)
	// Short-domain module: its domains come from the database, not from the
	// config list above, so they are looked up separately.
	isShort := s.db.ShortDomainActive(domain)
	// The set is polled every few seconds. A domain that became ready inside
	// that gap must not cost the sender a permanent bounce, so the database
	// is asked about it once before the recipient is turned away.
	if !inConfig && !isShort && allowShortRefresh(time.Now()) {
		if s.db.RefreshShortDomain(domain) {
			isShort = true
			log.Printf("[%s] Domain %s accepted right after a short-domain refresh", s.remoteAddr, domain)
		}
	}
	if !inConfig && !isShort {
		log.Printf("[%s] REJECTED: Domain not accepted: %s (allowed: %v)", s.remoteAddr, sanitizeForLog(domain), s.cfg.Domains)
		return smtpError(550, [3]int{5, 7, 1}, "relay access denied")
	}

	// Normalize email address to lowercase for consistent storage
	normalizedEmail := strings.ToLower(addr.Address)

	// Check if address exists in database. Which table answers depends on
	// the polled set: a domain in it checks the short-domain table first and
	// falls back to the regular one; any other domain costs the single
	// regular query it always did. A config domain (a wildcard in the list
	// covers pool names) may also be in the pool, whose mailboxes live in the
	// other table, so a miss on the regular table is followed by a lookup
	// there. Only that miss pays: the answer must not depend on when the
	// pool was last re-read.
	exists, fromShort := false, false
	if isShort {
		exists, err = s.db.ShortAddressExists(normalizedEmail)
		fromShort = exists
		if err == nil && !exists && inConfig {
			exists, err = s.db.AddressExists(normalizedEmail)
		}
	} else {
		exists, err = s.db.AddressExists(normalizedEmail)
		if err == nil && !exists && inConfig {
			if allowShortRefresh(time.Now()) {
				// Brings the set up to date for the next recipient when the
				// domain joined the pool; the lookup below does not wait for
				// it.
				_ = s.db.RefreshShortDomain(domain)
			}
			exists, err = s.db.ShortAddressExists(normalizedEmail)
			fromShort = exists
		}
	}
	if err != nil {
		log.Printf("[%s] ERROR: Failed to check address existence for %s: %v", s.remoteAddr, sanitizeForLog(normalizedEmail), err)
		return smtpError(451, [3]int{4, 3, 0}, "temporary server error")
	}

	if !exists {
		log.Printf("[%s] REJECTED: Address does not exist: %s", s.remoteAddr, sanitizeForLog(normalizedEmail))
		return smtpError(550, [3]int{5, 1, 1}, "mailbox unavailable")
	}
	if fromShort {
		if s.shortTo == nil {
			s.shortTo = make(map[string]bool)
		}
		s.shortTo[normalizedEmail] = true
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

	// Bound concurrent message handling: the raw message, decoded bodies and
	// attachments all live in memory until StoreEmail returns. Wait for a
	// slot so a burst queues instead of being rejected; a sender holding all
	// slots still gets a transient refusal.
	if !acquireSlot(dataParseSlots) {
		log.Printf("[%s] REJECTED: too many concurrent DATA operations", s.remoteAddr)
		return smtpError(451, [3]int{4, 7, 0}, "server busy, try again later")
	}
	defer func() { <-dataParseSlots }()
	defer func() {
		s.from = ""
		s.to = nil
		s.shortTo = nil
		s.rcptTries = 0
	}()

	// Count the attempt before reading. An oversized or malformed DATA must
	// still consume the per-IP budget; otherwise a sender can bypass the quota
	// by sending only messages that are rejected after the read.
	if !allowMessageFrom(s.getClientIP(), s.cfg.GetMaxMessagesPerHourIP()) {
		log.Printf("[%s] REJECTED: per-IP message rate limit exceeded", s.remoteAddr)
		return smtpError(451, [3]int{4, 7, 0}, "too many messages from your address, try again later")
	}

	// Read the message. The first largeMessageBytes are covered by the slot
	// already held; only a message that goes beyond it needs a large-message
	// slot as well, so an oversized message cannot borrow small-message
	// memory. The whole read stays capped at max_message_size.
	buf := new(bytes.Buffer)
	maxSize := s.cfg.GetMaxMessageSize()
	firstLimit := largeMessageBytes
	if int64(firstLimit) > maxSize {
		firstLimit = int(maxSize)
	}
	size, err := buf.ReadFrom(io.LimitReader(r, int64(firstLimit)))
	if err != nil {
		log.Printf("[%s] ERROR: Failed to read message: %v", s.remoteAddr, err)
		return smtpError(451, [3]int{4, 3, 0}, "error reading message")
	}
	if int64(firstLimit) == largeMessageBytes && size >= largeMessageBytes {
		if !acquireSlot(largeDataSlots) {
			log.Printf("[%s] REJECTED: too many large messages in flight (%d bytes read)", s.remoteAddr, size)
			return smtpError(451, [3]int{4, 7, 0}, "server busy, try again later")
		}
		defer func() { <-largeDataSlots }()
		rest, err := buf.ReadFrom(io.LimitReader(r, maxSize-size))
		size += rest
		if err != nil {
			log.Printf("[%s] ERROR: Failed to read message: %v", s.remoteAddr, err)
			return smtpError(451, [3]int{4, 3, 0}, "error reading message")
		}
	}

	if size >= s.cfg.GetMaxMessageSize() {
		log.Printf("[%s] REJECTED: Message too large (%d bytes, max %d)", s.remoteAddr, size, s.cfg.GetMaxMessageSize())
		return smtpError(552, [3]int{5, 3, 4}, fmt.Sprintf("message too large (max %d MB)", s.cfg.Server.MaxMsgSizeMB))
	}

	rawMessage := buf.Bytes()
	log.Printf("[%s] Received message (%d bytes)", s.remoteAddr, size)

	// Cap the number of MIME parts before the parser allocates per-part state.
	// Only multipart messages can create MIME parts; counting every line that
	// starts with "--" also rejected legitimate plain-text mail (signatures,
	// diffs, SQL dumps) that happened to contain more than the cap.
	if limit := s.cfg.GetMaxMIMEParts(); limit > 0 && isMultipartMessage(rawMessage) {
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

	// Store email for each recipient. A short-domain recipient is stored in
	// the module's own tables; every other recipient as before.
	for _, recipient := range s.to {
		emailData.ToAddr = recipient

		store := s.db.StoreEmail
		if s.shortTo[recipient] {
			store = s.db.StoreShortEmail
		}
		if err := store(emailData, attachments); err != nil {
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
	s.shortTo = nil
	// rcptTries is deliberately NOT reset here: it is a per-connection budget
	// protecting the shared database pool. go-smtp calls Reset on RSET (and
	// after a transaction), so resetting it let one unauthenticated connection
	// issue an unbounded number of random RCPT/DB lookups without ever sending
	// DATA.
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
	// memory bounded by evicting the oldest entry. Clearing the whole table
	// would reset the attacker's own exhausted counter and everybody else's,
	// making the limit ineffective exactly when it is needed.
	if len(ipWindows) >= 8192 {
		var oldestKey string
		var oldest time.Time
		for key, w := range ipWindows {
			if oldestKey == "" || w.start.Before(oldest) {
				oldestKey, oldest = key, w.start
			}
		}
		if oldestKey != "" {
			delete(ipWindows, oldestKey)
		}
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
// isMultipartMessage reports whether the header block declares a multipart
// content type. Only those messages can produce MIME parts; the part cap must
// not be charged against plain-text bodies that happen to contain "--" lines.
func isMultipartMessage(raw []byte) bool {
	headerEnd := len(raw)
	if i := bytes.Index(raw, []byte("\r\n\r\n")); i >= 0 {
		headerEnd = i
	} else if i := bytes.Index(raw, []byte("\n\n")); i >= 0 {
		headerEnd = i
	}
	// Headers are normally tiny; cap the scan so a header-only flood cannot
	// make this pre-check allocate a full-message lowercase copy.
	if headerEnd > 64*1024 {
		headerEnd = 64 * 1024
	}
	lower := bytes.ToLower(raw[:headerEnd])
	return bytes.Contains(lower, []byte("content-type:")) &&
		bytes.Contains(lower, []byte("multipart/"))
}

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
