package main

import (
	"bytes"
	"strings"
	"testing"
	"time"

	"github.com/emersion/go-smtp"
	"github.com/jhillyerd/enmime"
)

// mockSessionDB implements SessionDB interface for testing
type mockSessionDB struct {
	addresses map[string]bool
	// Short-domain module: its active domains and the mailboxes that exist
	// in short_addresses. A nil map means "not a short domain".
	shortDomains   map[string]bool
	shortAddresses map[string]bool
	// What a DATA command stored, in recipient order.
	stored []storedEmail
	// RefreshShortDomain calls, and what a call should make visible (a test
	// uses it to play the poller). refreshErr makes the call fail.
	refreshes  int
	onRefresh  func()
	refreshErr error
}

// storedEmail is one call to StoreEmail / StoreShortEmail.
type storedEmail struct {
	to    string
	short bool
}

func (m *mockSessionDB) AddressExists(email string) (bool, error) {
	return m.addresses[strings.ToLower(email)], nil
}

func (m *mockSessionDB) StoreEmail(email *EmailData, attachments []AttachmentData) error {
	m.stored = append(m.stored, storedEmail{to: email.ToAddr})
	return nil
}

func (m *mockSessionDB) ShortDomainActive(domain string) bool {
	return m.shortDomains[strings.ToLower(domain)]
}

func (m *mockSessionDB) ShortAddressExists(email string) (bool, error) {
	return m.shortAddresses[strings.ToLower(email)], nil
}

func (m *mockSessionDB) StoreShortEmail(email *EmailData, attachments []AttachmentData) error {
	m.stored = append(m.stored, storedEmail{to: email.ToAddr, short: true})
	return nil
}

func (m *mockSessionDB) RefreshShortDomain(domain string) bool {
	m.refreshes++
	if m.onRefresh != nil {
		m.onRefresh()
	}
	return m.refreshErr == nil && m.shortDomains[strings.ToLower(domain)]
}

func TestGetClientIP(t *testing.T) {
	tests := []struct {
		name       string
		remoteAddr string
		want       string
	}{
		{
			name:       "IPv4 with port",
			remoteAddr: "192.168.1.100:12345",
			want:       "192.168.1.100",
		},
		{
			name:       "IPv6 with port",
			remoteAddr: "[2001:db8::1]:12345",
			want:       "2001:db8::1",
		},
		{
			name:       "localhost with port",
			remoteAddr: "127.0.0.1:54321",
			want:       "127.0.0.1",
		},
		{
			name:       "Invalid format returns as-is",
			remoteAddr: "invalid",
			want:       "invalid",
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			s := &Session{remoteAddr: tt.remoteAddr}
			if got := s.getClientIP(); got != tt.want {
				t.Errorf("getClientIP() = %v, want %v", got, tt.want)
			}
		})
	}
}

func TestExtractEmailData(t *testing.T) {
	tests := []struct {
		name        string
		rawMessage  string
		fromAddr    string
		wantSubject string
		wantHasHTML bool
	}{
		{
			name: "simple plain text email",
			rawMessage: `From: sender@example.com
To: recipient@tempmail.example.com
Subject: Test Email
Date: Mon, 01 Jan 2024 12:00:00 +0000
Message-ID: <test123@example.com>

This is a test email body.
`,
			fromAddr:    "sender@example.com",
			wantSubject: "Test Email",
			wantHasHTML: false,
		},
		{
			name: "multipart email with HTML",
			rawMessage: `From: sender@example.com
To: recipient@tempmail.example.com
Subject: HTML Email
Content-Type: multipart/alternative; boundary="boundary123"

--boundary123
Content-Type: text/plain

Plain text version
--boundary123
Content-Type: text/html

<html><body>HTML version</body></html>
--boundary123--
`,
			fromAddr:    "sender@example.com",
			wantSubject: "HTML Email",
			wantHasHTML: true,
		},
		{
			name: "email without subject",
			rawMessage: `From: sender@example.com
To: recipient@tempmail.example.com
Date: Mon, 01 Jan 2024 12:00:00 +0000

This is a test without subject.
`,
			fromAddr:    "sender@example.com",
			wantSubject: "",
			wantHasHTML: false,
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			envelope, err := enmime.ReadEnvelope(bytes.NewReader([]byte(tt.rawMessage)))
			if err != nil {
				t.Fatalf("Failed to parse email: %v", err)
			}

			s := &Session{from: tt.fromAddr}
			emailData := s.extractEmailData(envelope, []byte(tt.rawMessage), int64(len(tt.rawMessage)), tt.fromAddr)

			if emailData == nil {
				t.Fatal("extractEmailData() returned nil")
			}

			if emailData.Subject != tt.wantSubject {
				t.Errorf("extractEmailData() Subject = %v, want %v", emailData.Subject, tt.wantSubject)
			}

			if emailData.FromAddr != tt.fromAddr {
				t.Errorf("extractEmailData() FromAddr = %v, want %v", emailData.FromAddr, tt.fromAddr)
			}

			if tt.wantHasHTML && emailData.BodyHTML == "" {
				t.Error("extractEmailData() should have HTML body but doesn't")
			}

			if emailData.RawHeaders == "" {
				t.Error("extractEmailData() RawHeaders should not be empty")
			}

			if emailData.SizeBytes != int64(len(tt.rawMessage)) {
				t.Errorf("extractEmailData() SizeBytes = %v, want %v", emailData.SizeBytes, len(tt.rawMessage))
			}
		})
	}
}

func TestExtractAttachments(t *testing.T) {
	tests := []struct {
		name            string
		rawMessage      string
		wantAttachments int
	}{
		{
			name: "email without attachments",
			rawMessage: `From: sender@example.com
To: recipient@tempmail.example.com
Subject: No Attachments

Just plain text.
`,
			wantAttachments: 0,
		},
		{
			name: "email with one attachment",
			rawMessage: `From: sender@example.com
To: recipient@tempmail.example.com
Subject: With Attachment
Content-Type: multipart/mixed; boundary="boundary123"

--boundary123
Content-Type: text/plain

Email body

--boundary123
Content-Type: application/pdf; name="document.pdf"
Content-Disposition: attachment; filename="document.pdf"
Content-Transfer-Encoding: base64

JVBERi0xLjQKJeLjz9MKCg==
--boundary123--
`,
			wantAttachments: 1,
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			envelope, err := enmime.ReadEnvelope(bytes.NewReader([]byte(tt.rawMessage)))
			if err != nil {
				t.Fatalf("Failed to parse email: %v", err)
			}

			s := &Session{}
			attachments := s.extractAttachments(envelope)

			if len(attachments) != tt.wantAttachments {
				t.Errorf("extractAttachments() returned %v attachments, want %v", len(attachments), tt.wantAttachments)
			}

			// Verify attachment structure if any exist
			for _, att := range attachments {
				if att.Filename == "" {
					t.Error("Attachment should have a filename")
				}
				if att.ContentType == "" {
					t.Error("Attachment should have a content type")
				}
				if att.SizeBytes <= 0 {
					t.Error("Attachment should have a positive size")
				}
			}
		})
	}
}

func TestSessionMail(t *testing.T) {
	cfg := &Config{}
	s := NewSession("127.0.0.1:12345", "client.example.com", cfg, nil, nil, nil)

	// Test MAIL FROM
	err := s.Mail("sender@example.com", nil)
	if err != nil {
		t.Errorf("Mail() returned error: %v", err)
	}

	if s.from != "sender@example.com" {
		t.Errorf("Mail() didn't set from address, got %v", s.from)
	}

	// A MAIL inside a transaction is out of sequence (RFC 5321, 4.1.4):
	// refused, with the first transaction as it was. It used to be taken -
	// the library kept the first one's recipients while this list was
	// cleared, and DATA then read a whole message to refuse it.
	s.to = []string{"test@tempmail.example.com"}
	err = s.Mail("newsender@example.com", nil)
	if err == nil || !strings.Contains(err.Error(), "503") {
		t.Errorf("Mail() inside a transaction = %v, want 503", err)
	}
	if s.from != "sender@example.com" || len(s.to) != 1 {
		t.Errorf("the first transaction was changed: from %q, %d recipients", s.from, len(s.to))
	}

	// RSET closes the transaction; a MAIL after it opens the next.
	s.Reset()
	if err := s.Mail("newsender@example.com", nil); err != nil {
		t.Errorf("Mail() after RSET returned error: %v", err)
	}
	if s.from != "newsender@example.com" || len(s.to) != 0 {
		t.Errorf("Mail() after RSET: from %q, %d recipients", s.from, len(s.to))
	}
}

func TestSessionRcpt(t *testing.T) {
	cfg := &Config{
		Domains: []string{"tempmail.example.com", "temp.test"},
	}

	domains := cfg.GetDomainSet()

	// Create mock DB with test addresses that exist
	mockDB := &mockSessionDB{
		addresses: map[string]bool{
			"test@tempmail.example.com": true,
			"user@temp.test":            true,
			"user@tempmail.example.com": true,
		},
	}

	s := NewSession("127.0.0.1:12345", "client.example.com", cfg, mockDB, nil, domains)

	tests := []struct {
		name      string
		recipient string
		wantError bool
	}{
		{
			name:      "valid recipient for accepted domain",
			recipient: "test@tempmail.example.com",
			wantError: false,
		},
		{
			name:      "valid recipient for second accepted domain",
			recipient: "user@temp.test",
			wantError: false,
		},
		{
			name:      "rejected - domain not accepted",
			recipient: "user@notaccepted.com",
			wantError: true,
		},
		{
			name:      "rejected - invalid email format",
			recipient: "invalid-email",
			wantError: true,
		},
		{
			name:      "rejected - no domain",
			recipient: "nodomain@",
			wantError: true,
		},
		{
			name:      "email with angle brackets",
			recipient: "<user@tempmail.example.com>",
			wantError: false,
		},
		{
			name:      "email with display name",
			recipient: "User Name <user@tempmail.example.com>",
			wantError: false,
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			// Reset recipients for each test
			s.to = nil

			err := s.Rcpt(tt.recipient, nil)

			if (err != nil) != tt.wantError {
				t.Errorf("Rcpt() error = %v, wantError %v", err, tt.wantError)
			}

			if !tt.wantError {
				// Check recipient was added
				found := false
				for _, addr := range s.to {
					if strings.Contains(addr, "tempmail.example.com") || strings.Contains(addr, "temp.test") {
						found = true
						break
					}
				}
				if !found {
					t.Errorf("Rcpt() didn't add recipient %v to session, got %v", tt.recipient, s.to)
				}
			}
		})
	}
}

func TestSessionReset(t *testing.T) {
	s := &Session{
		from:      "sender@example.com",
		to:        []string{"recipient1@test.com", "recipient2@test.com"},
		rcptTries: 42,
	}

	s.Reset()

	if s.from != "" {
		t.Errorf("Reset() didn't clear from address, got %v", s.from)
	}

	if s.to != nil {
		t.Errorf("Reset() didn't clear recipients, got %v", s.to)
	}

	// RSET must not refill the per-connection RCPT/DB-lookup budget.
	if s.rcptTries != 42 {
		t.Errorf("Reset() reset rcptTries to %d; the per-connection budget must survive RSET", s.rcptTries)
	}
}

func TestSessionLogout(t *testing.T) {
	s := &Session{}

	err := s.Logout()
	if err != nil {
		t.Errorf("Logout() should not return error, got %v", err)
	}
}

func TestSessionAuthPlain(t *testing.T) {
	s := &Session{}

	// MX servers should not support authentication
	err := s.AuthPlain("user", "pass")
	if err == nil {
		t.Error("AuthPlain() should return error for MX server")
	}
}

func TestFormatBoolPtr(t *testing.T) {
	tests := []struct {
		name string
		b    *bool
		want string
	}{
		{
			name: "nil pointer",
			b:    nil,
			want: "null",
		},
		{
			name: "true value",
			b:    func() *bool { v := true; return &v }(),
			want: "true",
		},
		{
			name: "false value",
			b:    func() *bool { v := false; return &v }(),
			want: "false",
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if got := formatBoolPtr(tt.b); got != tt.want {
				t.Errorf("formatBoolPtr() = %v, want %v", got, tt.want)
			}
		})
	}
}

func TestSanitizeForLog(t *testing.T) {
	cases := map[string]string{
		"plain subject":           "plain subject",
		"line1\r\nINFO forged":    "line1INFO forged",
		"ansi \x1b[31mred\x1b[0m": "ansi [31mred[0m",
		"tab\tkept-as-space":      "tab kept-as-space",
	}
	for in, want := range cases {
		if got := sanitizeForLog(in); got != want {
			t.Errorf("sanitizeForLog(%q) = %q, want %q", in, got, want)
		}
	}
	if got := sanitizeForLog(strings.Repeat("a", 300)); len(got) != 203 {
		t.Errorf("long input not truncated: len=%d", len(got))
	}
}

func TestRcptConfigReloadIsThrottled(t *testing.T) {
	rcptConfigReloadMu.Lock()
	lastRcptConfigReload = time.Time{}
	rcptConfigReloadMu.Unlock()
	t.Cleanup(func() {
		rcptConfigReloadMu.Lock()
		lastRcptConfigReload = time.Time{}
		rcptConfigReloadMu.Unlock()
	})

	base := time.Now()
	if !allowRcptConfigReload(base) {
		t.Fatal("first check must be allowed")
	}
	if allowRcptConfigReload(base.Add(rcptConfigReloadInterval / 2)) {
		t.Error("a second check inside the interval must be throttled")
	}
	if !allowRcptConfigReload(base.Add(rcptConfigReloadInterval)) {
		t.Error("a check after the interval must be allowed again")
	}
}

func TestSMTPErrorCodes(t *testing.T) {
	// Permanent conditions must be 5xx so senders stop retrying, transient
	// ones 4xx so legitimate mail is retried instead of bounced.
	perm := smtpError(550, [3]int{5, 1, 1}, "mailbox unavailable")
	if perm.Code != 550 || perm.EnhancedCode != (smtp.EnhancedCode{5, 1, 1}) {
		t.Errorf("permanent error built wrong: %+v", perm)
	}
	transient := smtpError(451, [3]int{4, 3, 0}, "temporary server error")
	if transient.Code != 451 {
		t.Errorf("transient error built wrong: %+v", transient)
	}
}

func TestDomainSetNormalizesEntries(t *testing.T) {
	cfg := &Config{Domains: []string{" Example.COM ", "example.org", "", "  ", "*.JSiP.us."}}
	set := cfg.GetDomainSet()
	if !set.Contains("example.com") || !set.Contains("example.org") {
		t.Error("domains not normalized")
	}
	if !set.Contains("abc.jsip.us") {
		t.Error("wildcard entries should be normalized too")
	}
	if set.Contains("any.test") {
		t.Error("blank entries should be dropped")
	}
}

func TestDataWithoutRecipientsIsRejected(t *testing.T) {
	cfg := &Config{}
	cfg.Server.MaxMsgSizeMB = 1
	s := NewSession("127.0.0.1:12345", "client.example.com", cfg, &mockSessionDB{}, nil, nil)

	err := s.Data(strings.NewReader("Subject: x\r\n\r\nbody\r\n"))
	if err == nil {
		t.Fatal("DATA without a recipient must not be acknowledged")
	}
	se, ok := err.(*smtp.SMTPError)
	if !ok || se.Code != 503 {
		t.Fatalf("want 503 SMTPError, got %#v", err)
	}
}

func TestZeroMIMEPartsLimitMeansUnlimited(t *testing.T) {
	zero := 0
	cfg := &Config{}
	cfg.Server.MaxMsgSizeMB = 1
	cfg.Server.MaxMIMEParts = &zero
	s := NewSession("127.0.0.1:12345", "client.example.com", cfg, &mockSessionDB{}, nil, nil)
	s.from = "sender@example.com"
	s.to = []string{"test@example.com"}

	// The prefilter counts boundary-like lines; a zero setting must disable it,
	// not reject every message containing "--".
	err := s.Data(strings.NewReader("Subject: x\r\n\r\nhello\r\n-- \r\nsignature\r\n"))
	if err != nil {
		t.Fatalf("zero max_mime_parts must mean unlimited, got %v", err)
	}
}

func fillSlots(slots chan struct{}) {
	for {
		select {
		case slots <- struct{}{}:
		default:
			return
		}
	}
}

func drainSlots(slots chan struct{}) {
	for {
		select {
		case <-slots:
		default:
			return
		}
	}
}

func shortDataQueueWait(t *testing.T, d time.Duration) {
	t.Helper()
	old := dataQueueWait
	dataQueueWait = d
	t.Cleanup(func() { dataQueueWait = old })
}

// dataSession returns a session with one accepted recipient and a 10 MB limit.
func dataSession() *Session {
	cfg := &Config{}
	cfg.Server.MaxMsgSizeMB = 10
	s := NewSession("127.0.0.1:12345", "client.example.com", cfg, &mockSessionDB{}, nil, nil)
	s.from = "sender@example.com"
	s.to = []string{"test@example.com"}
	return s
}

func TestDataQueueRefusesOnlyAfterWaiting(t *testing.T) {
	shortDataQueueWait(t, 80*time.Millisecond)
	fillSlots(dataParseSlots)
	t.Cleanup(func() { drainSlots(dataParseSlots) })

	start := time.Now()
	err := dataSession().Data(strings.NewReader("Subject: x\r\n\r\nbody\r\n"))
	se, ok := err.(*smtp.SMTPError)
	if !ok || se.Code != 451 {
		t.Fatalf("a full pool must answer 451, got %#v", err)
	}
	if waited := time.Since(start); waited < 80*time.Millisecond {
		t.Fatalf("sender was refused after %v instead of waiting dataQueueWait", waited)
	}
}

func TestDataQueueServesSenderWhenSlotFrees(t *testing.T) {
	shortDataQueueWait(t, 5*time.Second)
	fillSlots(dataParseSlots)
	t.Cleanup(func() { drainSlots(dataParseSlots) })

	go func() {
		time.Sleep(30 * time.Millisecond)
		<-dataParseSlots
	}()

	if err := dataSession().Data(strings.NewReader("Subject: x\r\n\r\nbody\r\n")); err != nil {
		t.Fatalf("queued sender must be served once a slot frees up, got %v", err)
	}
}

func TestLargeMessageNeedsLargeSlot(t *testing.T) {
	shortDataQueueWait(t, 80*time.Millisecond)
	fillSlots(largeDataSlots)
	t.Cleanup(func() { drainSlots(largeDataSlots) })

	// Up to the threshold a message is covered by its small-message slot.
	below := "Subject: x\r\n\r\n" + strings.Repeat("a", int(largeMessageBytes)-64) + "\r\n"
	if err := dataSession().Data(strings.NewReader(below)); err != nil {
		t.Fatalf("message below %d bytes must not need a large slot, got %v", largeMessageBytes, err)
	}

	above := below + strings.Repeat("b", 1024)
	err := dataSession().Data(strings.NewReader(above))
	se, ok := err.(*smtp.SMTPError)
	if !ok || se.Code != 451 {
		t.Fatalf("message above %d bytes must need a large slot, got %#v", largeMessageBytes, err)
	}
}

func TestLargeMessageReleasesBothSlots(t *testing.T) {
	msg := "Subject: x\r\n\r\n" + strings.Repeat("a", int(largeMessageBytes)+4096) + "\r\n"
	if err := dataSession().Data(strings.NewReader(msg)); err != nil {
		t.Fatalf("large message must be stored while a large slot is free, got %v", err)
	}
	if n := len(largeDataSlots); n != 0 {
		t.Fatalf("large slot leaked: %d still held", n)
	}
	if n := len(dataParseSlots); n != 0 {
		t.Fatalf("small slot leaked: %d still held", n)
	}
}
