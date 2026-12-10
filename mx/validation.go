package main

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"log"
	"net"
	"net/mail"
	"strings"
	"sync"
	"time"

	"github.com/emersion/go-msgauth/dkim"
	"golang.org/x/net/publicsuffix"
)

const (
	// A message may carry hundreds of DKIM-Signature headers; each one costs a
	// goroutine and a DNS lookup in the library, so verification is bounded.
	maxDKIMVerifications = 3
	// Per-lookup DNS budget. Senders control the domains that get looked up,
	// so an unbounded lookup would let one message stall the session.
	dnsLookupTimeout = 3 * time.Second
)

// dnsResolver is used for every validation lookup so the context deadline is
// honoured (the pure-Go resolver is required for that).
var dnsResolver = &net.Resolver{PreferGo: true}

func lookupTXT(ctx context.Context, name string) ([]string, error) {
	ctx, cancel := context.WithTimeout(ctx, dnsLookupTimeout)
	defer cancel()
	return dnsResolver.LookupTXT(ctx, name)
}

// TXT answers are cached briefly. Every message triggers SPF, DKIM and DMARC
// lookups, and senders repeat the same handful of domains (a big provider has
// dozens of sending hosts but one SPF record); at volume the resolver was both
// a latency cost and a failure point (transient "server misbehaving" answers).
// Successful answers live for dnsCacheTTL, failures for a short while so a
// resolver hiccup cannot pin a domain.
const (
	dnsCacheTTL      = 10 * time.Minute
	dnsCacheErrorTTL = 30 * time.Second
	dnsCacheMaxSize  = 4096
)

type txtCacheEntry struct {
	records []string
	err     error
	expires time.Time
}

var (
	txtCacheMu sync.Mutex
	txtCache   = make(map[string]txtCacheEntry)
)

// lookupTXTCached returns TXT records for a name, serving repeats from memory.
func lookupTXTCached(name string) ([]string, error) {
	key := strings.ToLower(strings.TrimSuffix(strings.TrimSpace(name), "."))
	now := time.Now()

	txtCacheMu.Lock()
	if entry, ok := txtCache[key]; ok && now.Before(entry.expires) {
		txtCacheMu.Unlock()
		return entry.records, entry.err
	}
	txtCacheMu.Unlock()

	records, err := lookupTXT(context.Background(), key)
	ttl := dnsCacheTTL
	if err != nil {
		ttl = dnsCacheErrorTTL
	}

	txtCacheMu.Lock()
	if len(txtCache) >= dnsCacheMaxSize {
		for k, entry := range txtCache {
			if now.After(entry.expires) {
				delete(txtCache, k)
			}
		}
		if len(txtCache) >= dnsCacheMaxSize {
			// Still full of live entries: start over rather than grow forever.
			txtCache = make(map[string]txtCacheEntry)
		}
	}
	txtCache[key] = txtCacheEntry{records: records, err: err, expires: now.Add(ttl)}
	txtCacheMu.Unlock()
	return records, err
}

// resetTXTCache drops every cached answer (tests, and useful after a config
// reload that changes what gets looked up).
func resetTXTCache() {
	txtCacheMu.Lock()
	txtCache = make(map[string]txtCacheEntry)
	txtCacheMu.Unlock()
}

// lookupTXTBounded is the plain-domain form used by go-msgauth, which does not
// pass a context.
func lookupTXTBounded(domain string) ([]string, error) {
	return lookupTXTCached(domain)
}

// forLog makes a value the sender controls safe for the log: a MAIL FROM
// domain, a DKIM d= tag, a DNS record or an error quoting any of them can
// carry line breaks and escape sequences.
func forLog(value any) string {
	if err, ok := value.(error); ok {
		return sanitizeForLog(err.Error())
	}
	return sanitizeForLog(fmt.Sprint(value))
}

// Validator handles email validation (DKIM, SPF, DMARC)
type Validator struct {
	cfg *Config
}

// ValidationResult holds the results of email validation
type ValidationResult struct {
	DKIMValid   *bool  // nullable - true/false if checked, nil if not checked
	SPFResult   string // pass, fail, softfail, neutral, none, temperror, permerror
	DMARCResult string // pass, fail, none
}

// NewValidator creates a new validator
func NewValidator(cfg *Config) *Validator {
	return &Validator{cfg: cfg}
}

// ValidateEmail performs configured validation checks on an email
func (v *Validator) ValidateEmail(rawMessage []byte, from string, clientIP string, heloName string) *ValidationResult {
	result := &ValidationResult{
		SPFResult:   "none",
		DMARCResult: "none",
	}

	// DMARC is decided on the domain of the From field of the header (RFC
	// 7489): the address of the envelope is the sender's to choose, and a
	// policy looked up for it said nothing about the mail the reader sees.
	fromHeader := headerFromDomain(rawMessage)
	dkimAligned := false

	// DKIM validation
	if v.cfg.Validation.CheckDKIM {
		valid, aligned, checked := v.validateDKIMFor(rawMessage, fromHeader)
		if checked {
			result.DKIMValid = &valid
		}
		dkimAligned = aligned
	}

	// SPF validation
	spfAligned := false
	if v.cfg.Validation.CheckSPF {
		result.SPFResult = v.validateSPF(clientIP, heloName, from)
		spfDomain := extractDomain(from)
		if spfDomain == "" {
			// A null reverse-path is checked against the name the client
			// said about itself (RFC 7208, section 2.4).
			spfDomain = strings.ToLower(strings.TrimSuffix(strings.TrimSpace(heloName), "."))
		}
		spfAligned = result.SPFResult == "pass" && alignedDomain(spfDomain, fromHeader)
	}

	// DMARC validation: passes when SPF or DKIM passed for the domain the
	// mail says it is from, not for any domain at all.
	if v.cfg.Validation.CheckDMARC {
		domain := fromHeader
		if domain == "" {
			domain = extractDomain(from)
		}
		result.DMARCResult = v.validateDMARCAligned(domain, spfAligned, dkimAligned)
	}

	return result
}

// maxDKIMHeaderWork bounds what the DKIM library spends on the header of one
// message. It joins every continuation line of a header field to the field
// with a new string each time, so a field folded into very many short lines
// costs time that grows with the square of its size: half a MiB of " \r\n"
// lines was seconds of one core, for a message that carried no signature at
// all. The number is what those joins copy, in bytes; a header folded the
// way mail is stays far below it.
const maxDKIMHeaderWork = 64 << 20

// headerShape is what a look at the header of a message finds before the
// DKIM library reads it.
type headerShape struct {
	signed bool  // a DKIM-Signature field is there
	work   int64 // what joining the continuation lines copies, in bytes
}

// dkimHeaderShape looks at the header of a message as it is on the wire:
// each line that starts with a space or a tab continues the field before it,
// and the first empty line ends the header.
func dkimHeaderShape(raw []byte) headerShape {
	var shape headerShape
	fieldStart := 0
	for pos := 0; pos < len(raw); {
		line, next := wireLine(raw, pos)
		if len(line) == 0 {
			break
		}
		if line[0] == ' ' || line[0] == '\t' {
			// The library copies the field as it stands so far, once more.
			shape.work += int64(pos - fieldStart)
		} else {
			fieldStart = pos
			if colon := bytes.IndexByte(line, ':'); colon > 0 {
				name := bytes.TrimRight(line[:colon], " \t")
				if bytes.EqualFold(name, []byte("dkim-signature")) {
					shape.signed = true
				}
			}
		}
		if next < 0 {
			break
		}
		pos = next
	}
	return shape
}

// wireLine returns the line of raw that starts at pos, without its end, and
// the place the next one starts (-1 when this is the last).
func wireLine(raw []byte, pos int) ([]byte, int) {
	if end := bytes.IndexByte(raw[pos:], '\n'); end >= 0 {
		return bytes.TrimSuffix(raw[pos:pos+end], []byte("\r")), pos + end + 1
	}
	return bytes.TrimSuffix(raw[pos:], []byte("\r")), -1
}

// headerFromDomain is the domain in the From field of a message's header, in
// lower case; "" when there is none that can be read.
func headerFromDomain(raw []byte) string {
	for pos := 0; pos < len(raw); {
		line, next := wireLine(raw, pos)
		if len(line) == 0 {
			break
		}
		if line[0] != ' ' && line[0] != '\t' {
			if colon := bytes.IndexByte(line, ':'); colon > 0 && bytes.EqualFold(bytes.TrimRight(line[:colon], " \t"), []byte("from")) {
				// The continuation lines, joined as a reader unfolds them.
				value := bytes.TrimLeft(line[colon+1:], " \t")
				for next >= 0 {
					more, after := wireLine(raw, next)
					if len(more) == 0 || (more[0] != ' ' && more[0] != '\t') {
						break
					}
					value = append(value, ' ')
					value = append(value, bytes.TrimLeft(more, " \t")...)
					next = after
				}
				if addresses, err := mail.ParseAddressList(string(value)); err == nil && len(addresses) > 0 {
					domain := addresses[0].Address
					domain = domain[strings.LastIndex(domain, "@")+1:]
					return strings.ToLower(strings.TrimSuffix(domain, "."))
				}
				return ""
			}
		}
		if next < 0 {
			break
		}
		pos = next
	}
	return ""
}

// alignedDomain says whether a domain that passed a check is the one the mail
// is from: the same, or - the relaxed alignment of RFC 7489 - of the same
// organisation. A signature of attacker.test is valid mail from attacker.test;
// it is no word about a From that says bank.test.
func alignedDomain(passed, from string) bool {
	if passed == "" || from == "" {
		return false
	}
	passed = strings.ToLower(strings.TrimSuffix(passed, "."))
	from = strings.ToLower(strings.TrimSuffix(from, "."))
	if passed == from {
		return true
	}
	organisation := getOrganizationalDomain(from)
	return organisation != "" && organisation == getOrganizationalDomain(passed)
}

// validateDKIM checks DKIM signatures.
//
// Verification is capped (maxDKIMVerifications) and every DNS lookup runs
// under a deadline: without both, a single message full of DKIM-Signature
// headers would spawn one goroutine and one attacker-directed DNS query per
// header.
func (v *Validator) validateDKIM(rawMessage []byte) bool {
	valid, _, _ := v.validateDKIMFor(rawMessage, "")
	return valid
}

// validateDKIMFor checks DKIM signatures and says whether a valid one was
// made for fromDomain (see alignedDomain). checked is false when the header
// is one the library must not be given (dkimHeaderShape): nothing is claimed
// about the mail then. The look at the header stands in front of the call,
// whoever makes it.
func (v *Validator) validateDKIMFor(rawMessage []byte, fromDomain string) (valid, aligned, checked bool) {
	shape := dkimHeaderShape(rawMessage)
	switch {
	case !shape.signed:
		// Nothing to check. The library reads the whole header to find that
		// out, at the cost maxDKIMHeaderWork is about.
		log.Printf("DKIM: No signatures present")
		return false, false, true
	case shape.work > maxDKIMHeaderWork:
		log.Printf("DKIM: header folded too many times to check (%d) - not checked", shape.work)
		return false, false, false
	}

	verifications, err := dkim.VerifyWithOptions(bytes.NewReader(rawMessage), &dkim.VerifyOptions{
		MaxVerifications: maxDKIMVerifications,
		LookupTXT:        lookupTXTBounded,
	})
	if err != nil {
		if errors.Is(err, dkim.ErrTooManySignatures) {
			log.Printf("DKIM: too many signatures (limit %d) - treating as unverified", maxDKIMVerifications)
		} else {
			log.Printf("DKIM: No signatures found - %s", forLog(err))
		}
		return false, false, true
	}

	if len(verifications) == 0 {
		log.Printf("DKIM: No signatures present")
		return false, false, true
	}

	// A signature that holds is what makes the mail verified; the first one
	// that does, and is the From domain's own, is what makes it the From
	// domain's mail.
	for i, verification := range verifications {
		if verification.Err != nil {
			log.Printf("DKIM: Signature %d INVALID - %s", i+1, forLog(verification.Err))
			continue
		}
		log.Printf("DKIM: Signature %d VALID (domain=%s)", i+1, forLog(verification.Domain))
		valid = true
		if !aligned && alignedDomain(verification.Domain, fromDomain) {
			aligned = true
		}
	}
	if valid && !aligned {
		log.Printf("DKIM: no valid signature was made for the From domain - it does not count for DMARC")
	}

	return valid, aligned, true
}

// validateSPF performs basic SPF validation
func (v *Validator) validateSPF(clientIP, heloName, from string) string {
	// Extract domain from sender
	domain := extractDomain(from)
	if domain == "" {
		return "none"
	}

	// Parse client IP
	ip := net.ParseIP(clientIP)
	if ip == nil {
		log.Printf("SPF: Invalid client IP: %s", forLog(clientIP))
		return "none"
	}

	// Look up SPF record
	spfRecord, err := lookupSPFRecord(domain)
	if err != nil {
		log.Printf("SPF: No record found for %s - %s", forLog(domain), forLog(err))
		return "none"
	}

	// Basic SPF evaluation
	// For tempmail, we just check if the IP is authorized
	// We don't do full SPF evaluation since it's complex
	result := evaluateBasicSPF(ip, spfRecord, domain)
	log.Printf("SPF: %s (domain=%s, ip=%s)", result, forLog(domain), forLog(clientIP))

	return result
}

// validateDMARC is validateDMARCAligned for a caller that has the two
// results as plain values.
func (v *Validator) validateDMARC(domain string, spfResult string, dkimValid *bool) string {
	return v.validateDMARCAligned(domain, spfResult == "pass", dkimValid != nil && *dkimValid)
}

// validateDMARCAligned evaluates DMARC for the From domain of a message: it
// passes when SPF or DKIM passed for that domain (see alignedDomain). A check
// that passed for another domain does not count. Until that was told apart,
// a mail signed by whoever really sent it passed DMARC whatever From it
// carried, and was shown to the reader as one that did.
func (v *Validator) validateDMARCAligned(domain string, spfAligned, dkimAligned bool) string {
	if domain == "" {
		return "none"
	}

	// Look up DMARC policy
	dmarcRecord, err := lookupDMARCRecord(domain)
	if err != nil {
		log.Printf("DMARC: No policy found for %s", forLog(domain))
		return "none"
	}

	result := "fail"
	if spfAligned || dkimAligned {
		result = "pass"
	}

	log.Printf("DMARC: %s (policy=%s, spf aligned=%v, dkim aligned=%v)", result, forLog(dmarcRecord), spfAligned, dkimAligned)
	return result
}

// lookupSPFRecord retrieves SPF record from DNS
func lookupSPFRecord(domain string) (string, error) {
	txtRecords, err := lookupTXTCached(domain)
	if err != nil {
		return "", fmt.Errorf("DNS lookup failed: %w", err)
	}

	// Find SPF record (starts with "v=spf1")
	for _, record := range txtRecords {
		if strings.HasPrefix(record, "v=spf1") {
			return record, nil
		}
	}

	return "", fmt.Errorf("no SPF record found")
}

// evaluateBasicSPF performs simplified SPF evaluation
// Full SPF is complex - this is a basic implementation
func evaluateBasicSPF(ip net.IP, spfRecord, domain string) string {
	// Parse SPF mechanisms
	mechanisms := strings.Fields(spfRecord)

	for _, mech := range mechanisms[1:] { // Skip "v=spf1"
		// Check for common mechanisms
		if strings.HasPrefix(mech, "ip4:") || strings.HasPrefix(mech, "ip6:") {
			// IP match
			ipRange := strings.TrimPrefix(mech, "ip4:")
			ipRange = strings.TrimPrefix(ipRange, "ip6:")
			if matchIP(ip, ipRange) {
				return "pass"
			}
		} else if mech == "a" || mech == "+a" {
			// A record match (simplified)
			return "neutral"
		} else if mech == "-all" {
			return "fail"
		} else if mech == "~all" {
			return "softfail"
		} else if mech == "?all" {
			return "neutral"
		}
	}

	return "neutral"
}

// matchIP checks if IP matches range (simplified)
func matchIP(ip net.IP, ipRange string) bool {
	// Simple exact match or CIDR
	if strings.Contains(ipRange, "/") {
		_, network, err := net.ParseCIDR(ipRange)
		if err == nil && network.Contains(ip) {
			return true
		}
	} else {
		testIP := net.ParseIP(ipRange)
		if testIP != nil && testIP.Equal(ip) {
			return true
		}
	}
	return false
}

// lookupDMARCRecord retrieves DMARC policy from DNS
// Per RFC 7489, if no DMARC record exists for a subdomain,
// fall back to the organizational domain
func lookupDMARCRecord(domain string) (string, error) {
	// Try exact domain first
	dmarcDomain := "_dmarc." + domain

	txtRecords, err := lookupTXTCached(dmarcDomain)
	if err == nil {
		// Find DMARC record (starts with "v=DMARC1")
		for _, record := range txtRecords {
			if strings.HasPrefix(record, "v=DMARC1") {
				log.Printf("DMARC: Found policy for %s", forLog(domain))
				return record, nil
			}
		}
	}

	// No DMARC record found for exact domain
	// Try organizational domain if this is a subdomain
	orgDomain := getOrganizationalDomain(domain)
	if orgDomain != "" && orgDomain != domain {
		log.Printf("DMARC: No policy for %s, checking organizational domain %s", forLog(domain), forLog(orgDomain))

		orgDmarcDomain := "_dmarc." + orgDomain
		txtRecords, err := lookupTXTCached(orgDmarcDomain)
		if err == nil {
			for _, record := range txtRecords {
				if strings.HasPrefix(record, "v=DMARC1") {
					log.Printf("DMARC: Found organizational domain policy for %s", forLog(orgDomain))
					return record, nil
				}
			}
		}
	}

	return "", fmt.Errorf("no DMARC record found for %s or organizational domain", domain)
}

// getOrganizationalDomain extracts the organizational domain from a fully qualified domain
// For example: "em7877.tm.openai.com" -> "openai.com"
// Uses the Public Suffix List to correctly handle multi-part TLDs like .co.uk
func getOrganizationalDomain(domain string) string {
	if domain == "" {
		return ""
	}

	// Use publicsuffix to get eTLD+1 (organizational domain)
	// This correctly handles all TLDs including multi-part ones like .co.uk
	orgDomain, err := publicsuffix.EffectiveTLDPlusOne(domain)
	if err != nil {
		// If there's an error (e.g., domain is just a TLD or invalid),
		// return empty string
		return ""
	}

	return orgDomain
}

// extractDomain extracts domain from email address
func extractDomain(email string) string {
	// Remove angle brackets
	email = strings.Trim(email, "<>")

	// Split by @
	parts := strings.Split(email, "@")
	if len(parts) == 2 {
		return strings.ToLower(parts[1])
	}

	return ""
}
