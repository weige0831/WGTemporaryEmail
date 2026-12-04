package main

import (
	"context"
	"database/sql"
	"fmt"
	"log"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

// Short-domain temp mail module.
//
// Recipients on these domains are mailboxes of that module (short_addresses)
// and their mail is stored apart (short_emails). Nothing here reads or
// writes the regular addresses/emails tables, and nothing here is related to
// the domains list in config.yaml: a recipient domain that is not in this set
// takes exactly the code path it took before this file existed.

// shortDomainSet holds the lowercase names of the domains that currently
// accept mail: enabled AND mx_ok in short_domains.
type shortDomainSet map[string]struct{}

// shortDomains is replaced wholesale by the poller and only ever read by
// sessions, so an atomic value is all the synchronization it needs.
var shortDomains atomic.Value // stores shortDomainSet

// How often the set is rebuilt with a pool of up to shortDomainLargeSet
// domains. Nothing depends on the set being fresh for the answer to a
// recipient - whether a mailbox exists is read from the database for every
// recipient, with the state of its domain - so this only bounds how long a
// domain that was removed from the pool is still routed to the module's
// tables (where it is not found).
const shortDomainPollInterval = 5 * time.Second

// A larger pool costs a full read every time the set is rebuilt: half a
// million names are some tens of milliseconds in the database, as many to
// hold in memory, and twice the memory while the new set is built. So the
// wait grows with the size of the pool, up to a minute.
const (
	shortDomainLargeSet = 50000
	shortDomainPollMax  = 60 * time.Second
)

// shortDomainPollAfter is how long to wait before a set of count domains is
// read again.
func shortDomainPollAfter(count int) time.Duration {
	if count <= shortDomainLargeSet {
		return shortDomainPollInterval
	}
	wait := time.Duration(float64(shortDomainPollInterval) * float64(count) / float64(shortDomainLargeSet))
	if wait > shortDomainPollMax {
		return shortDomainPollMax
	}
	return wait
}

// ShortDomainActive reports whether a recipient domain belongs to the
// short-domain module. One map lookup, no I/O.
func ShortDomainActive(domain string) bool {
	set, _ := shortDomains.Load().(shortDomainSet)
	if set == nil {
		return false
	}
	_, ok := set[domain]
	return ok
}

// ShortDomainActive lets a Session reach the set through its SessionDB.
func (db *DB) ShortDomainActive(domain string) bool {
	return ShortDomainActive(domain)
}

// A short domain that became ready moments ago is not in the polled set yet.
// Before a recipient on an unknown domain is turned away with a permanent
// 550, the database is asked about that domain - at most this often across
// all sessions, like the config re-read, so a flood of unknown names costs
// one cheap query per interval (see RefreshShortDomain).
const shortRefreshInterval = time.Second

var (
	shortRefreshMu   sync.Mutex
	lastShortRefresh time.Time
)

// allowShortRefresh reports whether this rejected-looking RCPT may trigger a
// re-read. now is a parameter so tests can exercise the window deterministically.
func allowShortRefresh(now time.Time) bool {
	shortRefreshMu.Lock()
	defer shortRefreshMu.Unlock()
	if !lastShortRefresh.IsZero() && now.Sub(lastShortRefresh) < shortRefreshInterval {
		return false
	}
	lastShortRefresh = now
	return true
}

// RefreshShortDomain brings the set up to date for a domain it does not
// hold, when that domain has become ready in the database, and reports
// whether the domain is in the set now.
//
// The set is not re-read blindly. What mostly gets here is mail to an
// address or a domain that does not exist, and a full read costs a walk over
// the whole pool: a few milliseconds with thousands of domains, well over a
// hundred with half a million, which a flood of such mail would repeat every
// second. So the domain is looked up first - one indexed row - and only a
// domain that is ready in the database costs the full read.
func (db *DB) RefreshShortDomain(domain string) bool {
	ready, err := db.shortDomainReady(normalizeShortDomain(domain))
	if err != nil || !ready {
		return false
	}
	if _, err := db.loadShortDomains(); err != nil {
		return false
	}
	return ShortDomainActive(domain)
}

// shortDomainReady is whether the database holds the domain as ready.
func (db *DB) shortDomainReady(domain string) (bool, error) {
	ctx, cancel := timed()
	defer cancel()
	var ready bool
	err := db.conn.QueryRowContext(ctx, `
		SELECT EXISTS(
			SELECT 1 FROM short_domains WHERE domain = $1 AND enabled AND mx_ok
		)
	`, domain).Scan(&ready)
	if err != nil {
		return false, fmt.Errorf("failed to check short domain: %w", err)
	}
	return ready, nil
}

// WatchShortDomains keeps the in-memory set in step with short_domains until
// the program exits. On a query error the previous set stays in use, so a
// database hiccup (or the module's migration not being applied yet) neither
// drops working domains nor disturbs regular delivery.
func (db *DB) WatchShortDomains() {
	warned := false
	for {
		count, err := db.loadShortDomains()
		switch {
		case err != nil && !warned:
			log.Printf("Warning: short-domain module is inactive (%v). "+
				"Apply db/migrations/009_short_domains.sql to enable it; regular mail delivery is unaffected", err)
			warned = true
		case err == nil && warned:
			log.Printf("Short domains: recovered, %d active", count)
			warned = false
		}
		time.Sleep(shortDomainPollAfter(count))
	}
}

// loadShortDomains rebuilds the set. It is stored only after every row was
// read, so a half-read table can never shrink the live set.
func (db *DB) loadShortDomains() (int, error) {
	// The read has the time of several statements: half a million names
	// take a while to hand over, and a poller cut off part-way would keep
	// retrying for good.
	ctx, cancel := context.WithTimeout(context.Background(), 4*statementTimeout)
	defer cancel()
	rows, err := db.conn.QueryContext(ctx, `SELECT domain FROM short_domains WHERE enabled AND mx_ok`)
	if err != nil {
		return 0, fmt.Errorf("query short_domains: %w", err)
	}
	defer rows.Close()

	set := shortDomainSet{}
	for rows.Next() {
		var domain string
		if err := rows.Scan(&domain); err != nil {
			return 0, fmt.Errorf("read short_domains: %w", err)
		}
		set[normalizeShortDomain(domain)] = struct{}{}
	}
	if err := rows.Err(); err != nil {
		return 0, fmt.Errorf("read short_domains: %w", err)
	}

	// The first successful load is reported even for an empty pool, so the
	// log shows that the poller is alive (or that the module is not used).
	previous, loaded := shortDomains.Load().(shortDomainSet)
	shortDomains.Store(set)
	if !loaded || len(previous) != len(set) {
		log.Printf("Short domains: %d active", len(set))
	}
	return len(set), nil
}

// normalizeShortDomain matches the way Rcpt lowercases the recipient domain.
func normalizeShortDomain(domain string) string {
	return strings.ToLower(strings.TrimSuffix(strings.TrimSpace(domain), "."))
}

// ShortAddressExists reports whether a live short-domain mailbox has this
// address on a domain the pool currently serves. The domain's state is read
// from the database rather than from the polled set, so the answer is right
// inside the poll gap after a domain became ready, and at once after one is
// switched off or fails its check. One indexed row lookup plus its domain.
func (db *DB) ShortAddressExists(email string) (bool, error) {
	normalizedEmail := strings.ToLower(email)

	ctx, cancel := timed()
	defer cancel()
	var exists bool
	err := db.conn.QueryRowContext(ctx, `
		SELECT EXISTS(
			SELECT 1
			FROM short_addresses a
			JOIN short_domains d ON d.id = a.domain_id
			WHERE a.email = $1
			  AND a.expires_at > NOW()
			  AND d.enabled
			  AND d.mx_ok
		)
	`, normalizedEmail).Scan(&exists)

	if err != nil {
		return false, fmt.Errorf("failed to check short address existence: %w", err)
	}

	return exists, nil
}

// StoreShortEmail stores a message for one short-domain recipient in the
// module's own tables. Like StoreEmail it counts toward stats_daily - the
// dashboard totals both kinds of mailbox - but not toward the global storage
// cap: the module enforces a cap of its own.
func (db *DB) StoreShortEmail(email *EmailData, attachments []AttachmentData) error {
	ctx, cancel := context.WithTimeout(context.Background(), 3*statementTimeout)
	defer cancel()
	tx, err := db.conn.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("failed to begin transaction: %w", err)
	}
	defer tx.Rollback()

	// The mailbox must still exist: RCPT accepted it earlier in the session,
	// but it may have expired or its domain been removed since.
	var addressID string
	err = tx.QueryRowContext(ctx, `
		SELECT id FROM short_addresses
		WHERE email = $1 AND expires_at > NOW()
	`, strings.ToLower(email.ToAddr)).Scan(&addressID)
	if err == sql.ErrNoRows {
		// Expired or deleted since RCPT: permanent for this mailbox.
		return fmt.Errorf("%w: short address %s", ErrMailboxGone, sanitizeForLog(email.ToAddr))
	}
	if err != nil {
		return fmt.Errorf("failed to get short address: %w", err)
	}

	// Insert email
	var emailID string
	err = tx.QueryRowContext(ctx, `
		INSERT INTO short_emails (
			address_id, message_id, subject, from_address, to_address, raw_headers,
			body_plain, body_html, raw_message, size_bytes,
			dkim_valid, spf_result, dmarc_result, has_attachments, received_at
		) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)
		RETURNING id
	`,
		addressID, sanitizeText(email.MessageID, 255), sanitizeText(email.Subject, 998),
		sanitizeText(email.FromAddr, 255), sanitizeText(email.ToAddr, 255),
		sanitizeText(email.RawHeaders, 0), sanitizeText(email.BodyPlain, 0),
		sanitizeText(email.BodyHTML, 0), email.RawMessage,
		email.SizeBytes, email.DKIMValid, email.SPFResult, email.DMARCResult,
		email.HasAttachments, email.ReceivedAt,
	).Scan(&emailID)

	if err != nil {
		return fmt.Errorf("failed to insert short email: %w", err)
	}

	log.Printf("Stored email %s with ID %s", sanitizeForLog(email.MessageID), emailID)

	// Store attachments
	for _, att := range attachments {
		_, err = tx.ExecContext(ctx, `
			INSERT INTO short_attachments (email_id, filename, content_type, size_bytes, data)
			VALUES ($1, $2, $3, $4, $5)
		`, emailID, sanitizeText(att.Filename, 255), sanitizeText(att.ContentType, 127),
			att.SizeBytes, att.Data)

		if err != nil {
			return fmt.Errorf("failed to insert short attachment: %w", err)
		}
	}

	if err := tx.Commit(); err != nil {
		return fmt.Errorf("failed to commit transaction: %w", err)
	}

	// Best effort like StoreEmail: a counter problem must never cost the message.
	db.bumpStats(1, 0, email.SizeBytes)

	// Asynchronously enforce the per-mailbox limit (don't block reception)
	go func() {
		if err := db.enforceShortEmailLimit(addressID); err != nil {
			log.Printf("Warning: Failed to enforce email limit for short address %s: %v", addressID, err)
		}
	}()

	return nil
}

// enforceShortEmailLimit keeps a short-domain mailbox at
// tempmail.max_emails_per_address by deleting its oldest mail, the same
// bound the regular mailboxes live under.
func (db *DB) enforceShortEmailLimit(addressID string) error {
	maxEmails := 100
	if cfg := GetCurrentConfig(); cfg != nil && cfg.Tempmail.MaxEmailsPerAddress > 0 {
		maxEmails = cfg.Tempmail.MaxEmailsPerAddress
	}

	ctx, cancel := timed()
	defer cancel()
	result, err := db.conn.ExecContext(ctx, `
		DELETE FROM short_emails
		WHERE id IN (
			SELECT id FROM short_emails
			WHERE address_id = $1
			ORDER BY received_at DESC
			OFFSET $2
		)
	`, addressID, maxEmails)
	if err != nil {
		return fmt.Errorf("failed to enforce email limit: %w", err)
	}

	if deleted, _ := result.RowsAffected(); deleted > 0 {
		log.Printf("Deleted %d old emails for short address %s (enforcing limit of %d)", deleted, addressID, maxEmails)
		db.addStats(map[string]int64{"emails_purged": deleted})
	}
	return nil
}
