package main

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"log"
	"strings"
	"sync"
	"time"

	_ "github.com/lib/pq"
	"unicode/utf8"
)

// ErrStorageFull tells the SMTP session to reject with a transient 4xx instead
// of accepting mail that cannot be persisted under the configured cap.
var ErrStorageFull = errors.New("mail storage limit reached")

// statementTimeout bounds one statement, and with it the time an SMTP session
// waits on the database. A query that hangs - a lock, a bloated table, a
// server that stopped answering - would otherwise pin the session and the
// message it holds in memory for good. A transaction that stores a message
// gets three of these: it writes the message and its attachments.
const statementTimeout = 15 * time.Second

// timed is the context of one statement.
func timed() (context.Context, context.CancelFunc) {
	return context.WithTimeout(context.Background(), statementTimeout)
}

// DB wraps the database connection
type DB struct {
	conn *sql.DB

	// Cached total email size for the inline storage-cap gate. The API cleanup
	// loop still enforces the cap hourly; this check stops a single flood from
	// filling the disk between cleanup runs. refreshing is set while one
	// goroutine reads the total: the others go by the last one meanwhile.
	storageMu      sync.Mutex
	storageChecked time.Time
	storageBytes   int64
	refreshing     bool

	// Daily counters are accumulated in memory and flushed every few seconds;
	// one transaction per stored message would otherwise touch the same
	// stats_daily row on every delivery.
	statsMu     sync.Mutex
	statsDay    string
	statsDeltas map[string]int64
	statsStop   chan struct{}
	statsWG     sync.WaitGroup
}

const statsFlushInterval = 5 * time.Second

// EmailData represents an email to be stored
type EmailData struct {
	MessageID      string
	Subject        string
	FromAddr       string
	ToAddr         string
	RawHeaders     string
	BodyPlain      string
	BodyHTML       string
	RawMessage     []byte
	SizeBytes      int64
	DKIMValid      *bool  // nullable
	SPFResult      string // pass, fail, softfail, neutral, none, temperror, permerror
	DMARCResult    string // pass, fail, none
	HasAttachments bool
	ReceivedAt     time.Time
}

// AttachmentData represents an email attachment
type AttachmentData struct {
	Filename    string
	ContentType string
	SizeBytes   int64
	Data        []byte
}

// NewDB creates a new database connection
func NewDB(databaseURL string, poolSize int) (*DB, error) {
	conn, err := sql.Open("postgres", databaseURL)
	if err != nil {
		return nil, fmt.Errorf("failed to open database: %w", err)
	}

	// Configure connection pool
	conn.SetMaxOpenConns(poolSize)
	conn.SetMaxIdleConns(poolSize / 2)
	conn.SetConnMaxLifetime(5 * time.Minute)

	// Test connection
	ctx, cancel := context.WithTimeout(context.Background(), statementTimeout)
	defer cancel()
	if err := conn.PingContext(ctx); err != nil {
		return nil, fmt.Errorf("failed to ping database: %w", err)
	}

	db := &DB{
		conn:        conn,
		statsDay:    time.Now().UTC().Format("2006-01-02"),
		statsDeltas: make(map[string]int64),
		statsStop:   make(chan struct{}),
	}
	db.statsWG.Add(1)
	go db.statsFlusher()
	return db, nil
}

// Close flushes buffered counters and closes the database connection.
func (db *DB) Close() error {
	log.Println("Closing database connection...")
	close(db.statsStop)
	db.statsWG.Wait()

	db.statsMu.Lock()
	db.flushStatsLocked()
	db.statsMu.Unlock()

	return db.conn.Close()
}

func (db *DB) statsFlusher() {
	defer db.statsWG.Done()
	ticker := time.NewTicker(statsFlushInterval)
	defer ticker.Stop()
	for {
		select {
		case <-ticker.C:
			db.statsMu.Lock()
			db.flushStatsLocked()
			db.statsMu.Unlock()
		case <-db.statsStop:
			return
		}
	}
}

// sanitizeText makes an attacker-controlled string safe for a text column:
// NUL bytes and invalid UTF-8 are rejected by PostgreSQL, and an over-long
// value would fail the INSERT - either way the whole message would bounce with
// a permanent 554 even though the sender is legitimate.
func sanitizeText(value string, maxLen int) string {
	value = strings.ReplaceAll(value, "\x00", "")
	if !utf8.ValidString(value) {
		value = strings.ToValidUTF8(value, "?")
	}
	if maxLen > 0 {
		// Cut on a rune boundary so the result stays valid UTF-8.
		value = truncateRunes(value, maxLen)
	}
	return value
}

// truncateRunes returns at most maxBytes bytes of value, without splitting a rune.
func truncateRunes(value string, maxBytes int) string {
	if len(value) <= maxBytes {
		return value
	}
	cut := maxBytes
	for cut > 0 && !utf8.RuneStart(value[cut]) {
		cut--
	}
	return value[:cut]
}

// storageFull checks the global email-size cap before an insert. The last
// total is cached for 30 seconds so a flood does not turn every delivery into
// a full-table SUM, and the sum is read by one goroutine at a time: a flood
// arriving with the cache stale would otherwise start one scan per delivery.
// While the scan runs the others go by the old total; a failed scan fails
// open (availability over the cap).
func (db *DB) storageFull(incoming int64) bool {
	cfg := GetCurrentConfig()
	if cfg == nil || cfg.Tempmail.MaxStorageMB <= 0 {
		return false
	}
	limit := int64(cfg.Tempmail.MaxStorageMB) * 1024 * 1024

	db.storageMu.Lock()
	used := db.storageBytes
	if time.Since(db.storageChecked) < 30*time.Second || db.refreshing {
		db.storageMu.Unlock()
		return used+incoming > limit
	}
	db.refreshing = true
	db.storageMu.Unlock()

	defer func() {
		db.storageMu.Lock()
		db.refreshing = false
		db.storageMu.Unlock()
	}()
	ctx, cancel := timed()
	defer cancel()
	if err := db.conn.QueryRowContext(ctx, `SELECT COALESCE(SUM(size_bytes), 0) FROM emails`).Scan(&used); err != nil {
		log.Printf("Warning: storage cap check failed (allowing delivery): %v", err)
		return false
	}
	db.storageMu.Lock()
	db.storageBytes, db.storageChecked = used, time.Now()
	db.storageMu.Unlock()
	return used+incoming > limit
}

// StoreEmail stores an email and its attachments in the database
func (db *DB) StoreEmail(email *EmailData, attachments []AttachmentData) error {
	if db.storageFull(email.SizeBytes) {
		return ErrStorageFull
	}
	ctx, cancel := context.WithTimeout(context.Background(), 3*statementTimeout)
	defer cancel()
	tx, err := db.conn.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("failed to begin transaction: %w", err)
	}
	defer tx.Rollback()

	// Insert email
	var emailID string
	err = tx.QueryRowContext(ctx, `
		INSERT INTO emails (
			message_id, subject, from_address, to_address, domain, domain_rev, raw_headers,
			body_plain, body_html, raw_message, size_bytes,
			dkim_valid, spf_result, dmarc_result, has_attachments, received_at
		) VALUES (
			-- The ::text casts keep the inferred type of $4 consistent. Bare
			-- $4 is varchar (the to_address column) while split_part() takes
			-- text; without the casts PostgreSQL rejects the statement with
			-- "inconsistent types deduced for parameter $4".
			$1, $2, $3, $4::text,
			lower(split_part($4::text, '@', 2)), reverse(lower(split_part($4::text, '@', 2))),
			$5, $6, $7, $8, $9, $10, $11, $12, $13, $14
		)
		RETURNING id
	`,
		sanitizeText(email.MessageID, 255), sanitizeText(email.Subject, 998),
		sanitizeText(email.FromAddr, 255), sanitizeText(email.ToAddr, 255),
		sanitizeText(email.RawHeaders, 0), sanitizeText(email.BodyPlain, 0),
		sanitizeText(email.BodyHTML, 0), email.RawMessage,
		email.SizeBytes, email.DKIMValid, email.SPFResult, email.DMARCResult,
		email.HasAttachments, email.ReceivedAt,
	).Scan(&emailID)

	if err != nil {
		return fmt.Errorf("failed to insert email: %w", err)
	}

	log.Printf("Stored email %s with ID %s", sanitizeForLog(email.MessageID), emailID)

	// Find address for recipient (must already exist)
	addressID, addressType, err := db.getAddress(ctx, tx, email.ToAddr)
	if err != nil {
		return fmt.Errorf("failed to get address: %w", err)
	}

	// Link email to address
	_, err = tx.ExecContext(ctx, `
		INSERT INTO email_recipients (email_id, address_id)
		VALUES ($1, $2)
	`, emailID, addressID)
	if err != nil {
		return fmt.Errorf("failed to link email to address: %w", err)
	}

	// Store attachments
	for _, att := range attachments {
		_, err = tx.ExecContext(ctx, `
			INSERT INTO attachments (email_id, filename, content_type, size_bytes, data)
			VALUES ($1, $2, $3, $4, $5)
		`, emailID, sanitizeText(att.Filename, 255), sanitizeText(att.ContentType, 127),
			att.SizeBytes, att.Data)

		if err != nil {
			return fmt.Errorf("failed to insert attachment: %w", err)
		}
		log.Printf("Stored attachment: %s (%d bytes)", sanitizeForLog(att.Filename), att.SizeBytes)
	}

	// Commit transaction
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("failed to commit transaction: %w", err)
	}

	// Daily counters for the statistics panel. After the commit and best
	// effort: cleanup deletes this message later, and a counter problem must
	// never cost the message itself.
	permanentHits := 0
	if addressType == "permanent" {
		permanentHits = 1
	}
	db.bumpStats(1, permanentHits, email.SizeBytes)

	// Asynchronously enforce email limit (don't block email reception)
	go func() {
		if err := db.EnforceEmailLimit(addressID); err != nil {
			log.Printf("Warning: Failed to enforce email limit for address %s: %v", addressID, err)
		}
	}()

	return nil
}

// getAddress gets existing address by email (does not create)
func (db *DB) getAddress(ctx context.Context, tx *sql.Tx, email string) (string, string, error) {
	// Normalize email to lowercase for case-insensitive matching
	normalizedEmail := strings.ToLower(email)

	// Find existing address using normalized email. The type comes along so the
	// delivery can be counted as temporary or permanent.
	var addressID, addressType string
	// Same expiry rule as AddressExists: never store into an address that is
	// already expired (the cleanup loop is about to delete it).
	err := tx.QueryRowContext(ctx, `
		SELECT id, address_type FROM addresses
		WHERE email = $1 AND (expires_at IS NULL OR expires_at > NOW())
	`, normalizedEmail).Scan(&addressID, &addressType)

	if err == sql.ErrNoRows {
		// Expired or deleted since RCPT. Wrapped, so the session sees ErrMailboxGone
		// and does not have the sender retry for days.
		return "", "", fmt.Errorf("%w: %s", ErrMailboxGone, normalizedEmail)
	}

	if err != nil {
		return "", "", fmt.Errorf("failed to query address: %w", err)
	}

	return addressID, addressType, nil
}

// AddressExists checks if an email address exists in the database
func (db *DB) AddressExists(email string) (bool, error) {
	// Normalize email to lowercase for case-insensitive matching
	normalizedEmail := strings.ToLower(email)

	var exists bool
	// Expired temporary addresses no longer accept mail: the cleanup loop
	// deletes them on the next pass, so accepting mail for one delivers into a
	// row that is about to vanish. Permanent mailboxes (expires_at IS NULL)
	// never expire.
	ctx, cancel := timed()
	defer cancel()
	err := db.conn.QueryRowContext(ctx, `
		SELECT EXISTS(
			SELECT 1 FROM addresses
			WHERE email = $1 AND (expires_at IS NULL OR expires_at > NOW())
		)
	`, normalizedEmail).Scan(&exists)

	if err != nil {
		return false, fmt.Errorf("failed to check address existence: %w", err)
	}

	return exists, nil
}

// bumpStats accumulates counters for the current UTC day. The statsFlusher
// writes them in one upsert every few seconds; failures keep the deltas for the
// next attempt and never affect the stored mail.
func (db *DB) bumpStats(received, permanentHits int, sizeBytes int64) {
	db.addStats(map[string]int64{
		"emails_received":           int64(received),
		"permanent_emails_received": int64(permanentHits),
		"bytes_received":            sizeBytes,
	})
}

func (db *DB) addStats(deltas map[string]int64) {
	if len(deltas) == 0 {
		return
	}
	day := time.Now().UTC().Format("2006-01-02")

	db.statsMu.Lock()
	defer db.statsMu.Unlock()

	if db.statsDay != day {
		db.flushStatsLocked()
		db.statsDay = day
	}
	for name, value := range deltas {
		if value != 0 {
			db.statsDeltas[name] += value
		}
	}
}

func (db *DB) flushStatsLocked() {
	if len(db.statsDeltas) == 0 {
		return
	}
	day := db.statsDay
	deltas := db.statsDeltas
	db.statsDeltas = make(map[string]int64)

	// Do not hold statsMu across the database round trip: every delivery calls
	// addStats, and a slow/unreachable database must not block all sessions.
	// The lock is reacquired before returning because callers hold it.
	db.statsMu.Unlock()
	err := db.writeStats(day, deltas)
	db.statsMu.Lock()
	if err != nil {
		log.Printf("Warning: could not update daily statistics: %v", err)
		for name, value := range deltas {
			db.statsDeltas[name] += value
		}
	}
}

func (db *DB) writeStats(day string, deltas map[string]int64) error {
	ctx, cancel := timed()
	defer cancel()
	_, err := db.conn.ExecContext(ctx, `
		INSERT INTO stats_daily
			(day, emails_received, permanent_emails_received, bytes_received, emails_purged)
		VALUES ($1, $2, $3, $4, $5)
		ON CONFLICT (day) DO UPDATE SET
			emails_received = stats_daily.emails_received + EXCLUDED.emails_received,
			permanent_emails_received = stats_daily.permanent_emails_received + EXCLUDED.permanent_emails_received,
			bytes_received = stats_daily.bytes_received + EXCLUDED.bytes_received,
			emails_purged = stats_daily.emails_purged + EXCLUDED.emails_purged
	`, day, deltas["emails_received"], deltas["permanent_emails_received"],
		deltas["bytes_received"], deltas["emails_purged"])
	return err
}

// CheckDomainAllowed checks if a domain is in the allowed list
func (db *DB) CheckDomainAllowed(domain string, allowedDomains map[string]bool) bool {
	return allowedDomains[strings.ToLower(domain)]
}

// EnforceEmailLimit enforces max emails per address by deleting oldest
func (db *DB) EnforceEmailLimit(addressID string) error {
	// This is called asynchronously after storing email.
	// Read the latest config so changes to max_emails_per_address apply
	// without restarting the MX server.
	maxEmails := 100
	if cfg := GetCurrentConfig(); cfg != nil && cfg.Tempmail.MaxEmailsPerAddress > 0 {
		maxEmails = cfg.Tempmail.MaxEmailsPerAddress
	}

	// Only this mailbox's recipient links are dropped, and only messages left
	// without any recipient afterwards: deleting the shared emails row would
	// also delete the copy another mailbox received.
	ctx, cancel := timed()
	defer cancel()
	result, err := db.conn.ExecContext(ctx, `
		WITH removed AS (
			DELETE FROM email_recipients
			WHERE id IN (
				SELECT er.id
				FROM email_recipients er
				JOIN emails e ON e.id = er.email_id
				WHERE er.address_id = $1
				ORDER BY e.received_at DESC
				OFFSET $2
			)
			RETURNING email_id
		)
		DELETE FROM emails
		WHERE id IN (SELECT email_id FROM removed)
		  AND NOT EXISTS (
			SELECT 1 FROM email_recipients er WHERE er.email_id = emails.id
		  )
	`, addressID, maxEmails)

	if err != nil {
		return fmt.Errorf("failed to enforce email limit: %w", err)
	}

	deleted, _ := result.RowsAffected()
	if deleted > 0 {
		log.Printf("Deleted %d old emails for address %s (enforcing limit of %d)", deleted, addressID, maxEmails)
		// Counted as purged, like the API-side cleanup passes, so the panel's
		// numbers match what actually happened to the mail.
		db.addStats(map[string]int64{"emails_purged": deleted})
	}

	return nil
}
