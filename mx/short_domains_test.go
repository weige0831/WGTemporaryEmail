package main

import (
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/emersion/go-smtp"
)

// resetShortRefresh clears the throttle so a test starts with a free re-read.
func resetShortRefresh() {
	shortRefreshMu.Lock()
	lastShortRefresh = time.Time{}
	shortRefreshMu.Unlock()
}

// shortSession builds a session whose config list holds regular.test and
// both.test, in front of the given mock.
func shortSession(mock *mockSessionDB) *Session {
	cfg := &Config{Domains: []string{"regular.test", "both.test"}}
	cfg.Server.MaxMsgSizeMB = 1
	return NewSession("127.0.0.1:12345", "client.example.com", cfg, mock, nil, cfg.GetDomainSet())
}

// shortMock has one mailbox of each kind on every domain:
//
//	regular.test   config only      box@regular.test
//	pool.test      short only       box@pool.test
//	both.test      config + short   regular@both.test (addresses)
//	                                short@both.test   (short_addresses)
func shortMock() *mockSessionDB {
	return &mockSessionDB{
		addresses: map[string]bool{
			"box@regular.test":  true,
			"regular@both.test": true,
		},
		shortDomains:   map[string]bool{"pool.test": true, "both.test": true},
		shortAddresses: map[string]bool{"box@pool.test": true, "short@both.test": true},
	}
}

func smtpCode(t *testing.T, err error) int {
	t.Helper()
	se, ok := err.(*smtp.SMTPError)
	if !ok {
		t.Fatalf("want *smtp.SMTPError, got %#v", err)
	}
	return se.Code
}

func TestShortDomainActiveFollowsTheSwappedSet(t *testing.T) {
	shortDomains.Store(shortDomainSet{"pool.test": {}})
	if !ShortDomainActive("pool.test") || ShortDomainActive("other.test") {
		t.Fatal("the active set is not the one stored")
	}

	// The poller replaces the whole set; readers must see the new one at once.
	shortDomains.Store(shortDomainSet{"next.test": {}})
	if ShortDomainActive("pool.test") || !ShortDomainActive("next.test") {
		t.Fatal("a swapped set is not picked up")
	}

	shortDomains.Store(shortDomainSet{})
	if ShortDomainActive("next.test") {
		t.Fatal("an empty set must deactivate every domain")
	}
}

func TestNormalizeShortDomain(t *testing.T) {
	if got := normalizeShortDomain(" Pool.TEST. "); got != "pool.test" {
		t.Errorf("normalizeShortDomain() = %q, want %q", got, "pool.test")
	}
}

// A domain that became ready after the poller's last run: the set does not
// know it yet, the database does. The sender must not pay for that gap.
func TestSessionRcptReReadsTheShortSetBeforeRefusing(t *testing.T) {
	resetShortRefresh()
	mock := shortMock()
	delete(mock.shortDomains, "pool.test")
	mock.onRefresh = func() { mock.shortDomains["pool.test"] = true }
	s := shortSession(mock)

	if err := s.Rcpt("<box@pool.test>", nil); err != nil {
		t.Fatalf("a domain that just became ready must be accepted, got %v", err)
	}
	if mock.refreshes != 1 {
		t.Errorf("refreshes = %d, want 1", mock.refreshes)
	}
	if !s.shortTo["box@pool.test"] {
		t.Error("the recipient must be stored in the short tables")
	}
}

func TestSessionRcptStillRefusesWhatTheDatabaseDoesNotHave(t *testing.T) {
	resetShortRefresh()
	mock := shortMock()
	s := shortSession(mock)

	err := s.Rcpt("<box@nowhere.test>", nil)
	if code := smtpCode(t, err); code != 550 {
		t.Errorf("unknown domain: want 550, got %d", code)
	}
	if !strings.Contains(err.Error(), "relay access denied") {
		t.Errorf("unknown domain should be relay denied, got %q", err.Error())
	}
	if mock.refreshes != 1 {
		t.Errorf("refreshes = %d, want 1", mock.refreshes)
	}
	// A flood of unknown names inside the interval is refused without
	// another query.
	if code := smtpCode(t, s.Rcpt("<box@elsewhere.test>", nil)); code != 550 {
		t.Errorf("second unknown domain: want 550, got %d", code)
	}
	if mock.refreshes != 1 {
		t.Errorf("refreshes = %d, want still 1", mock.refreshes)
	}
}

func TestSessionRcptRefreshFailureDoesNotChangeTheAnswer(t *testing.T) {
	resetShortRefresh()
	mock := shortMock()
	delete(mock.shortDomains, "pool.test")
	mock.refreshErr = errors.New("database is gone")
	s := shortSession(mock)

	// A failed re-read leaves the set as it was: still refused, never a crash.
	if code := smtpCode(t, s.Rcpt("<box@pool.test>", nil)); code != 550 {
		t.Errorf("want 550 when the re-read fails, got %d", code)
	}
}

// A config domain that also joined the pool (a wildcard such as *.example.com
// covers it) is not in the polled set yet. Its pool mailbox must be found all
// the same - whether or not a re-read is due, and whether or not the re-read
// would already show the domain.
func TestSessionRcptConfigDomainThatJustJoinedThePool(t *testing.T) {
	for _, tc := range []struct {
		name       string
		throttled  bool
		onRefresh  func(mock *mockSessionDB)
		refreshess int
	}{
		{name: "re-read is due and shows the domain", refreshess: 1,
			onRefresh: func(mock *mockSessionDB) { mock.shortDomains["regular.test"] = true }},
		{name: "re-read is due but the poll has not seen the domain yet", refreshess: 1},
		{name: "a re-read just happened", throttled: true, refreshess: 0},
	} {
		t.Run(tc.name, func(t *testing.T) {
			resetShortRefresh()
			if tc.throttled {
				shortRefreshMu.Lock()
				lastShortRefresh = time.Now().Add(-100 * time.Millisecond)
				shortRefreshMu.Unlock()
			}
			mock := shortMock()
			// regular.test is in the config list; its pool mailbox is only in
			// the pool table and the polled set does not contain the domain.
			delete(mock.shortDomains, "pool.test")
			mock.shortDomains["regular.test"] = false
			mock.shortAddresses["joined@regular.test"] = true
			if tc.onRefresh != nil {
				mock.onRefresh = func() { tc.onRefresh(mock) }
			}
			s := shortSession(mock)

			if err := s.Rcpt("<joined@regular.test>", nil); err != nil {
				t.Fatalf("a pool mailbox on a config domain that just joined must be accepted, got %v", err)
			}
			if !s.shortTo["joined@regular.test"] {
				t.Error("the recipient must be stored in the short tables")
			}
			if mock.refreshes != tc.refreshess {
				t.Errorf("refreshes = %d, want %d", mock.refreshes, tc.refreshess)
			}
		})
	}
}

func TestSessionRcptRegularMailboxCostsNoReRead(t *testing.T) {
	resetShortRefresh()
	mock := shortMock()
	s := shortSession(mock)
	if err := s.Rcpt("<box@regular.test>", nil); err != nil {
		t.Fatalf("regular mailbox refused: %v", err)
	}
	if mock.refreshes != 0 {
		t.Errorf("an existing regular mailbox must not re-read the pool, got %d refreshes", mock.refreshes)
	}
	// Unknown inside the config list: one re-read at most per interval, and
	// the answer stays "mailbox unavailable", never relay denied.
	resetShortRefresh()
	err := s.Rcpt("<nobody@regular.test>", nil)
	if code := smtpCode(t, err); code != 550 {
		t.Errorf("unknown regular mailbox: want 550, got %d", code)
	}
	if !strings.Contains(err.Error(), "mailbox unavailable") {
		t.Errorf("an unknown mailbox on a served domain is not relay denied, got %q", err.Error())
	}
	if mock.refreshes != 1 {
		t.Errorf("refreshes = %d, want exactly one (for the miss)", mock.refreshes)
	}
	if code := smtpCode(t, s.Rcpt("<nobody-else@regular.test>", nil)); code != 550 {
		t.Errorf("second unknown regular mailbox: want 550, got %d", code)
	}
	if mock.refreshes != 1 {
		t.Errorf("refreshes = %d, want still 1 inside the interval", mock.refreshes)
	}
}

func TestShortRefreshIsThrottled(t *testing.T) {
	resetShortRefresh()
	base := time.Now()
	if !allowShortRefresh(base) {
		t.Fatal("the first re-read must be allowed")
	}
	if allowShortRefresh(base.Add(shortRefreshInterval / 2)) {
		t.Fatal("a re-read inside the interval must be refused")
	}
	if !allowShortRefresh(base.Add(shortRefreshInterval + time.Second)) {
		t.Fatal("a re-read after the interval must be allowed")
	}
}

// The poll that rebuilds the set slows down with the size of the pool: every
// rebuild reads the whole pool.
func TestShortDomainPollAfter(t *testing.T) {
	for _, tc := range []struct {
		count int
		want  time.Duration
	}{
		{0, 5 * time.Second}, {50000, 5 * time.Second},
		{100000, 10 * time.Second}, {250000, 25 * time.Second},
		{500000, 50 * time.Second}, {2000000, 60 * time.Second},
	} {
		if got := shortDomainPollAfter(tc.count); got != tc.want {
			t.Errorf("shortDomainPollAfter(%d) = %v, want %v", tc.count, got, tc.want)
		}
	}
}
