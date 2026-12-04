package main

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"log"
	"net"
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

	// DKIM validation
	if v.cfg.Validation.CheckDKIM {
		dkimValid := v.validateDKIM(rawMessage)
		result.DKIMValid = &dkimValid
	}

	// SPF validation
	if v.cfg.Validation.CheckSPF {
		result.SPFResult = v.validateSPF(clientIP, heloName, from)
	}

	// DMARC validation (requires SPF and DKIM results)
	if v.cfg.Validation.CheckDMARC {
		fromDomain := extractDomain(from)
		result.DMARCResult = v.validateDMARC(fromDomain, result.SPFResult, result.DKIMValid)
	}

	return result
}

// validateDKIM checks DKIM signatures.
//
// Verification is capped (maxDKIMVerifications) and every DNS lookup runs
// under a deadline: without both, a single message full of DKIM-Signature
// headers would spawn one goroutine and one attacker-directed DNS query per
// header.
func (v *Validator) validateDKIM(rawMessage []byte) bool {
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
		return false
	}

	if len(verifications) == 0 {
		log.Printf("DKIM: No signatures present")
		return false
	}

	// Check if at least one signature is valid
	for i, verification := range verifications {
		if verification.Err == nil {
			log.Printf("DKIM: Signature %d VALID (domain=%s)", i+1, forLog(verification.Domain))
			return true
		} else {
			log.Printf("DKIM: Signature %d INVALID - %s", i+1, forLog(verification.Err))
		}
	}

	return false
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

// validateDMARC performs basic DMARC validation
func (v *Validator) validateDMARC(domain string, spfResult string, dkimValid *bool) string {
	if domain == "" {
		return "none"
	}

	// Look up DMARC policy
	dmarcRecord, err := lookupDMARCRecord(domain)
	if err != nil {
		log.Printf("DMARC: No policy found for %s", forLog(domain))
		return "none"
	}

	// Basic DMARC evaluation
	// DMARC passes if either SPF or DKIM passes
	spfPass := (spfResult == "pass")
	dkimPass := (dkimValid != nil && *dkimValid)

	var result string
	if spfPass || dkimPass {
		result = "pass"
	} else {
		result = "fail"
	}

	log.Printf("DMARC: %s (policy=%s, spf=%s, dkim=%v)", result, forLog(dmarcRecord), spfResult, dkimPass)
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
