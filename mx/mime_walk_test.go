package main

import (
	"bytes"
	"errors"
	"fmt"
	"math/rand"
	"strings"
	"testing"
	"time"

	"github.com/jhillyerd/enmime"
)

// crlf makes a message written with line feeds use CRLF, as mail arrives.
func crlf(s string) []byte { return []byte(strings.ReplaceAll(s, "\n", "\r\n")) }

// nested is a message with depth multipart containers around a text part.
// Every container has its own boundary, unless sameBoundary is set.
func nested(depth int, sameBoundary bool) string {
	return nestedBody(depth, sameBoundary, "hello\n")
}

func nestedBody(depth int, sameBoundary bool, body string) string {
	var b strings.Builder
	b.WriteString("Subject: nested\n")
	for i := 0; i < depth; i++ {
		boundary := i
		if sameBoundary {
			boundary = 0
		}
		fmt.Fprintf(&b, "Content-Type: multipart/mixed; boundary=\"b%d\"\n\n--b%d\n", boundary, boundary)
	}
	b.WriteString("Content-Type: text/plain; charset=utf-8\n\n")
	b.WriteString(body)
	for i := depth - 1; i >= 0; i-- {
		boundary := i
		if sameBoundary {
			boundary = 0
		}
		fmt.Fprintf(&b, "--b%d--\n", boundary)
	}
	return b.String()
}

// withParts is a multipart message with n text parts.
func withParts(n int) string {
	var b strings.Builder
	b.WriteString("Content-Type: multipart/mixed; boundary=\"x\"\n\n")
	for i := 0; i < n; i++ {
		fmt.Fprintf(&b, "--x\nContent-Type: text/plain\n\npart %d\n", i)
	}
	b.WriteString("--x--\n")
	return b.String()
}

// The walk decides what the parser is allowed to see, so it may never find
// less structure than the parser does. For well-formed mail it finds exactly
// the same; for the rest at least as much. The cases are the forms clients
// send and the forms a sender would use to get structure past the walk.
func TestTheWalkNeverFindsLessThanTheParser(t *testing.T) {
	plain := "Subject: x\n\nhello\n"
	alternative := "Content-Type: multipart/alternative; boundary=\"b1\"\n" +
		"\n--b1\nContent-Type: text/plain\n\n text\n--b1\nContent-Type: text/html; charset=utf-8\n\n<b>html</b>\n--b1--\n"

	type message struct {
		raw   string
		exact bool
	}
	cases := map[string]message{
		"empty":        {"", true},
		"headers only": {"Subject: x\n\n", true},
		"plain":        {plain, true},
		"alternative":  {alternative, true},
		"content type after 100 KB of headers": {
			strings.Repeat("X-Pad: "+strings.Repeat("p", 76)+"\n", 1300) + alternative, true},
		"folded content type": {
			"Content-Type: multipart/mixed;\n boundary=\"b1\"\n\n--b1\nContent-Type: text/plain\n\nx\n--b1--\n", true},
		"continuation not indented": {
			"Content-Type: multipart/mixed;\nboundary=\"b1\"\n\n--b1\nContent-Type: text/plain\n\nx\n--b1--\n", true},
		"space before the colon": {
			"Content-Type : multipart/mixed; boundary=\"b1\"\n\n--b1\nContent-Type : text/plain\n\nx\n--b1--\n", true},
		"two content types": {
			"Content-Type: text/plain\nContent-Type: multipart/mixed; boundary=\"b1\"\n\n--b1\n\nx\n--b1--\n", true},
		"first content type without a boundary": {
			"Content-Type: multipart/mixed\nContent-Type: multipart/mixed; boundary=\"b1\"\n\n--b1\n\nx\n--b1--\n", true},
		"header with an invalid name in between": {
			"Content-Type: multipart/mixed;\nX\x01Bad: dropped\n boundary=\"b1\"\n\n--b1\n\nx\n--b1--\n", true},
		"encoded parameter name": {
			"Content-Type: multipart/mixed; =?utf-8?q?boundary?=\"b1\"\n\n--b1\nContent-Type: text/plain\n\nx\n--b1--\n", true},
		"boundary on a text part": {
			"Content-Type: multipart/mixed; boundary=\"b1\"\n\n--b1\nContent-Type: text/plain; boundary=\"b2\"\n\n--b2\nContent-Type: text/html\n\n<i>x</i>\n--b2--\n--b1--\n", true},
		"same boundary nested": {nested(3, true), true},
		"one boundary part of another": {
			"Content-Type: multipart/mixed; boundary=\"b\"\n\n--b\nContent-Type: multipart/alternative; boundary=\"b1\"\n\n--b1\n\nx\n--b1--\n--b--\n", true},
		"unclosed inner": {
			"Content-Type: multipart/mixed; boundary=\"b1\"\n\n--b1\nContent-Type: multipart/alternative; boundary=\"b2\"\n\n--b2\nContent-Type: text/plain\n\nx\n--b1\n\ny\n--b1--\n", true},
		"no closing boundary": {
			"Content-Type: multipart/mixed; boundary=\"b1\"\n\n--b1\nContent-Type: text/plain\n\nx\n--b1\nContent-Type: text/html\n\n<y>\n", true},
		"part headers end at the boundary": {
			"Content-Type: multipart/mixed; boundary=\"b1\"\n\n--b1\nContent-Type: text/plain\n--b1\nContent-Type: text/html\n\n<y>\n--b1--\n", true},
		"empty part": {"Content-Type: multipart/mixed; boundary=\"b1\"\n\n--b1\n--b1\n\nx\n--b1--\n", true},
		"preamble":   {"Content-Type: multipart/mixed; boundary=\"b1\"\n\nThis is a multi-part message in MIME format.\n--b1\n\nx\n--b1--\n", true},
		"boundary inside a preamble line": {
			"Content-Type: multipart/mixed; boundary=\"b1\"\n\nsee --b1 here\n--b1\n\nx\n--b1--\n", true},
		"boundary inside a content line": {
			"Content-Type: multipart/mixed; boundary=\"b1\"\n\n--b1\nContent-Type: text/plain\n\nsee --b1 here\nand --b1-- here\n--b1--\n", true},
		"boundary text in a header": {
			"Content-Type: multipart/mixed; boundary=\"b1\"\n\n--b1\nX-Note: --b1 and --b1--\nContent-Type: text/plain\n\nx\n--b1--\n", true},
		"text that looks like a boundary": {
			"Content-Type: multipart/mixed; boundary=\"b1\"\n\n--b1\nContent-Type: text/plain\n\n-- \n--\n--- \n--b1x\n--b1-\n--b12\n--b1--x is not the end? it is\n--b1--\nepilogue\n", false},
		"boundary followed by a tab":  {"Content-Type: multipart/mixed; boundary=\"b1\"\n\n--b1\t\n\nx\n--b1--\n", true},
		"boundary with text after it": {"Content-Type: multipart/mixed; boundary=\"b1\"\n\n--b1 is here\n\nx\n--b1-- done\n", true},
		"last line is a boundary":     {"Content-Type: multipart/mixed; boundary=\"b1\"\n\n--b1\n\nx\n--b1", false},
		"no boundary parameter": {
			"Content-Type: multipart/mixed\n\n--\nContent-Type: text/plain\n\nx\n--\nContent-Type: text/html\n\n<y>\n----\n", false},
		"bare CR before a boundary": {
			"Content-Type: multipart/mixed; boundary=\"b1\"\n\n--b1\nContent-Type: text/plain\n\nx\r--b1 \nstill content\n--b1--\n", true},
		"bare CR, a byte, then a boundary": {
			"Content-Type: multipart/mixed; boundary=\"b1\"\n\n--b1\nContent-Type: text/plain\n\nx\rZ--b1 \nContent-Type: text/html\n\n<y>\n--b1--\n", false},
		"first line indented": {" Content-Type: multipart/mixed; boundary=\"b\"\n\n--b\n\nx\n", false},
		"base64 part": {
			"Content-Type: multipart/mixed; boundary=\"b1\"\n\n--b1\nContent-Type: text/plain\n\nx\n--b1\nContent-Transfer-Encoding: base64\nContent-Type: application/octet-stream\n\naGVsbG8=\n--b1--\n", true},
		"content type in the body of a text part": {
			"Content-Type: text/plain\n\nContent-Type: multipart/mixed; boundary=\"b1\"\n\n--b1\n\nx\n--b1--\n", true},
		"content type that is only a boundary": {
			"Content-Type: multipart/mixed;\n\n--\nContent-Type:boundary=--\n", false},
		"boundary parameter in RFC 2231 form": {
			"Content-Type: multipart/mixed; charset=utf-8; boundary=\"\"\n\r\n--\r\nContent-Type : multipart/mixed; boundary=\"b\"\r\n\r\n--b\t\r\n" +
				"Content-Type: multipart/mixed; boundary*=UTF-8''--\n", false},
		"boundary two bytes into a line": {
			"Content-Type: multipart/mixed; boundary=\"AbCdEfGh\"\n\n--AbCdEfGh\nContent-Type: text/plain\n\nbody\nZZ--AbCdEfGh \n" +
				"Content-Type: text/html\n\n<b>\n--AbCdEfGh--\n", false},
		"bare CR, a byte, then a boundary, twice over": {
			"Content-Type: multipart/mixed; boundary=\"a\"\n\n--a\nContent-Type: text/plain\n\nx\r--a\r\r--a \r\na\r\r--a \n--a--\n", false},
		"empty boundary around a boundary of dashes": {
			"Content-Type:multipart/mixed;boundary=--\n\n---- tail\nContent-Type: multipart/alternative; boundary=-\n\r\n---\r\n\n-----\r\n--- tail\r\n", false},
		"closing boundary two bytes into a line": {
			"Content-Type: multipart/mixed;\n boundary=\"a\"\r\n\r\nX--a\r\n" +
				"Content-Type:multipart/mixed;boundary=longboundarywithmanycharacters0123456789\r\n\r\n" +
				"--longboundarywithmanycharacters0123456789 tail\n\r\na\r\r--a \n--a\n", false},
	}
	for depth := 1; depth <= maxMIMEDepth; depth++ {
		cases[fmt.Sprintf("nested %d", depth)] = message{nested(depth, false), true}
	}

	lineEnds := map[string]func(string) []byte{"lf": func(s string) []byte { return []byte(s) }, "crlf": crlf}
	for name, tc := range cases {
		for lineEnd, convert := range lineEnds {
			t.Run(name+"/"+lineEnd, func(t *testing.T) {
				raw := convert(tc.raw)
				checked, err := checkMIME(raw, 0)
				if err != nil {
					if errors.Is(err, errMIMEDepth) || errors.Is(err, errMIMEBoundary) || errors.Is(err, errMIMEUncertain) {
						// The walk refuses the message: the parser never sees it.
						return
					}
					t.Fatalf("walk: %v (%d parts, depth %d)", err, checked.parts, checked.depth)
				}
				root, perr := enmime.ReadParts(bytes.NewReader(raw))
				if perr != nil {
					// The parser refuses the message: nothing to protect.
					return
				}
				parts, depth := parsedIs(root)
				if checked.parts < parts || checked.depth < depth {
					t.Fatalf("the walk found %d parts at depth %d, the parser built %d at depth %d",
						checked.parts, checked.depth, parts, depth)
				}
				if tc.exact && (checked.parts != parts || checked.depth != depth) {
					t.Fatalf("well-formed: the walk found %d parts at depth %d, the parser built %d at depth %d",
						checked.parts, checked.depth, parts, depth)
				}
			})
		}
	}
}

// The same, on mail made at random out of the lines that matter here:
// boundaries that are alike, headers in the forms the parser repairs, bare
// CRs, lines cut short.
func TestTheWalkNeverFindsLessThanTheParserOnRandomMail(t *testing.T) {
	boundaries := []string{"a", "ab", "x1"}
	headers := []string{
		"Subject: hi", "From: a@b.example", "X-Long: " + strings.Repeat("v", 90),
		"Content-Type: multipart/mixed", "Content-Type: multipart/alternative",
		"Content-Type: text/plain", "Content-Type: text/html; charset=utf-8",
		"Content-Type: application/octet-stream", "Content-Transfer-Encoding: base64",
		"Content-Transfer-Encoding: 8bit", "Content-Disposition: attachment; filename=\"f\"",
		"X\x01Dropped: yes", "Content-Type : text/plain", "", " leading space",
	}
	rng := rand.New(rand.NewSource(20261204))
	line := func() string {
		b := boundaries[rng.Intn(len(boundaries))]
		pick := rng.Intn(22)
		switch {
		case pick < 4:
			return fmt.Sprintf("Content-Type: multipart/mixed; boundary=\"%s\"", b)
		case pick < 7:
			return fmt.Sprintf("Content-Type: multipart/mixed; boundary=%s", b)
		case pick < 9:
			return fmt.Sprintf("Content-Type: text/plain; boundary=\"%s\"", b)
		case pick < 11:
			return "boundary=\"" + b + "\""
		case pick < 14:
			return headers[rng.Intn(len(headers))]
		default:
			lines := []string{
				"--" + b, "--" + b + "--", "--" + b + " tail", "--" + b + "-- tail", "--" + b + "\t",
				"text with --" + b + " inside", "and --" + b + "-- inside", "x\r--" + b + " y", "x\rZ--" + b + " ",
				"Z--" + b, "--" + b, "--", "---", "", "", "Zm9v", ".!", "Content-Type: multipart/mixed; boundary=\"" + b + "\"",
			}
			return lines[rng.Intn(len(lines))]
		}
	}

	for i := 0; i < 6000; i++ {
		var b strings.Builder
		for n := 3 + rng.Intn(30); n > 0; n-- {
			b.WriteString(line())
			if rng.Intn(4) == 0 {
				b.WriteString("\r\n")
			} else {
				b.WriteString("\n")
			}
		}
		raw := []byte(b.String())
		if cut := rng.Intn(20); cut < 3 {
			raw = raw[:len(raw)-cut]
		}

		checked, err := checkMIME(raw, 0)
		root, perr := enmime.ReadParts(bytes.NewReader(raw))
		if perr != nil {
			continue
		}
		parts, depth := parsedIs(root)
		if err != nil {
			if !(errors.Is(err, errMIMEDepth) || errors.Is(err, errMIMEBoundary) || errors.Is(err, errMIMEUncertain)) {
				t.Fatalf("message %q: %v", raw, err)
			}
			// The walk refused the message: the parser never sees it.
			continue
		}
		if checked.parts < parts || checked.depth < depth {
			t.Fatalf("message %q:\nwalk %d parts at depth %d (%v), parser %d parts at depth %d",
				raw, checked.parts, checked.depth, err, parts, depth)
		}
	}
}

func TestTheWalkStopsAtTheLimits(t *testing.T) {
	// A refusal comes back with what the walk counted up to it, one past the
	// limit where it stopped, and with the limit: the log line of a refused
	// message says how far past the cap it went.
	t.Run("depth", func(t *testing.T) {
		checked, err := checkMIME([]byte(nested(maxMIMEDepth+1, false)), 0)
		if !errors.Is(err, errMIMEDepth) {
			t.Fatalf("depth %d must be refused, got %v (%d parts, depth %d)", maxMIMEDepth+1, err, checked.parts, checked.depth)
		}
		if checked.depth != maxMIMEDepth+1 || checked.ceiling != maxMIMEPartsWhenUnlimited {
			t.Errorf("with the refusal: depth %d, ceiling %d; want depth %d and the ceiling of an unlimited setting",
				checked.depth, checked.ceiling, maxMIMEDepth+1)
		}
		if _, err := checkMIME([]byte(nested(maxMIMEDepth, false)), 0); err != nil {
			t.Fatalf("depth %d must pass: %v", maxMIMEDepth, err)
		}
	})
	t.Run("parts", func(t *testing.T) {
		checked, err := checkMIME([]byte(withParts(101)), 100)
		if !errors.Is(err, errTooManyMIMEParts) {
			t.Fatalf("101 parts with a limit of 100 must be refused, got %v (%d parts)", err, checked.parts)
		}
		if checked.parts != 101 || checked.ceiling != 100 {
			t.Errorf("with the refusal: %d parts, ceiling %d; want 101 parts and the limit of 100", checked.parts, checked.ceiling)
		}
		if _, err := checkMIME([]byte(withParts(100)), 100); err != nil {
			t.Fatalf("100 parts with a limit of 100 must pass: %v", err)
		}
	})
	t.Run("unlimited has a ceiling", func(t *testing.T) {
		if _, err := checkMIME([]byte(withParts(maxMIMEPartsWhenUnlimited)), 0); err != nil {
			t.Fatalf("the ceiling itself must pass: %v", err)
		}
		if _, err := checkMIME([]byte(withParts(maxMIMEPartsWhenUnlimited+1)), 0); !errors.Is(err, errTooManyMIMEParts) {
			t.Fatalf("one part over the ceiling must be refused, got %v", err)
		}
	})
}

func TestTheParseDeadlineEndsAStuckParse(t *testing.T) {
	raw := []byte(withParts(3))
	deadline := &parseDeadline{r: bytes.NewReader(raw), deadline: time.Now().Add(-time.Second)}
	if _, err := deadline.Read(make([]byte, 16)); !errors.Is(err, errParseTooSlow) {
		t.Fatalf("a parse past its deadline must fail, got %v", err)
	}
	deadline.deadline = time.Now().Add(time.Minute)
	if n, err := deadline.Read(make([]byte, 16)); n == 0 || err != nil {
		t.Fatalf("within the deadline the message is read: %d, %v", n, err)
	}
}

// junkMessage has a text part, a base64 part with junk stray bytes, a text
// part that only looks like base64, and an epilogue.
func junkMessage(junk int) string {
	return "Content-Type: multipart/mixed; boundary=\"b1\"\n\n" +
		"--b1\nContent-Type: text/plain; charset=utf-8\n\nGrüße, <b>welt</b>! (alles gut)\n" +
		"--b1\nContent-Type: application/octet-stream\nContent-Transfer-Encoding: base64\n\n" +
		"aGVsbG8" + strings.Repeat(".", junk) + "d29ybGQ=\n" +
		"--b1\nContent-Type: text/plain\n\n-- not a boundary, just text!\n" +
		"--b1--\nepilogue: with <punctuation>!\n"
}

func TestStrayBytesOfABase64PartAreReplacedNotReported(t *testing.T) {
	// A few stray bytes are left to the parser, which reports each one.
	small := []byte(junkMessage(maxBase64Junk))
	checked, err := checkMIME(small, 100)
	if err != nil || !bytes.Equal(checked.raw, small) {
		t.Fatalf("up to %d stray bytes are left alone: %v, same bytes: %v", maxBase64Junk, err, bytes.Equal(checked.raw, small))
	}

	// Many are replaced first, and only there: the text parts, the epilogue
	// and the structure are as they were, byte for byte in place.
	large := []byte(junkMessage(maxBase64Junk + 1))
	checked, err = checkMIME(large, 100)
	if err != nil {
		t.Fatalf("a base64 part with junk must still be accepted: %v", err)
	}
	want := strings.Replace(string(large), strings.Repeat(".", maxBase64Junk+1), strings.Repeat("=", maxBase64Junk+1), 1)
	if string(checked.raw) != want {
		t.Fatalf("only the stray bytes of the base64 part may change:\n got %q\nwant %q", checked.raw, want)
	}

	// What the parser decodes from the copy is what its own cleaning would
	// have made of the original, stray bytes and all.
	envelope, err := parseMessage(checked.raw)
	if err != nil {
		t.Fatalf("parse: %v", err)
	}
	original, err := enmime.ReadEnvelope(bytes.NewReader(large))
	if err != nil {
		t.Fatalf("the parser itself must read the original: %v", err)
	}
	if got, want := string(envelope.Attachments[0].Content), string(original.Attachments[0].Content); got == "" || got != want {
		t.Fatalf("attachment decoded to %q, the parser's own cleaning makes %q", got, want)
	}
	if envelope.Text != original.Text {
		t.Fatalf("text part changed: %q vs %q", envelope.Text, original.Text)
	}
}

// The replacement can bring a boundary together that was none, and then the
// parser would read another structure out of the copy than out of the
// message. Such a message is refused: the copy is walked like any other.
func TestACopyThatWouldReadApartIsRefused(t *testing.T) {
	// The stray bytes end in a dash that keeps what follows from being a
	// boundary followed by a line end. With the dash replaced it is one.
	raw := []byte("Content-Type: multipart/mixed; boundary=\"--\"\r\n\r\n----\r\nContent-Transfer-Encoding: base64\r\n\r\n" +
		strings.Repeat("!", maxBase64Junk+2) + "-----\n-\n")
	checked, err := checkMIME(raw, 0)
	if !errors.Is(err, errMIMEUncertain) {
		t.Fatalf("the message must be refused, got %v (%d parts)", err, checked.parts)
	}
	// The original is well enough for the parser: the dashes are read off
	// as content, and nothing starts after them.
	if _, perr := enmime.ReadParts(bytes.NewReader(raw)); perr != nil {
		t.Fatalf("the parser itself must read the original: %v", perr)
	}
}

// A boundary that follows a CR and one more byte ends the part at the CR:
// that byte is not the part's, and is left alone.
func TestThePartEndsAtTheCRBeforeABoundary(t *testing.T) {
	raw := []byte("Content-Type: multipart/mixed; boundary=\"--\"\r\n\r\n----\r\nContent-Transfer-Encoding: base64\r\n\r\n" +
		strings.Repeat("!", maxBase64Junk+2) + "x\r---- y\r\n------\r\n")
	checked, err := checkMIME(raw, 0)
	if err != nil {
		t.Fatalf("a base64 part with junk must still be accepted: %v", err)
	}
	if !bytes.HasSuffix(checked.raw, []byte("x\r---- y\r\n------\r\n")) {
		t.Fatalf("the byte after the CR is not the part's and must stay:\n got %q", checked.raw[len(raw)-40:])
	}
	original, perr := enmime.ReadParts(bytes.NewReader(raw))
	if perr != nil {
		t.Fatalf("the parser itself must read the original: %v", perr)
	}
	fromCopy, cerr := enmime.ReadParts(bytes.NewReader(checked.raw))
	if cerr != nil || string(original.FirstChild.Content) != string(fromCopy.FirstChild.Content) {
		t.Fatalf("the copy decodes apart from the original: %v / %v, %q vs %q", perr, cerr, original.FirstChild.Content, fromCopy.FirstChild.Content)
	}
}

func TestOnlyBase64PartsAreCleaned(t *testing.T) {
	// The same junk in a part that is not base64 is content and stays.
	for _, encoding := range []string{"", "8bit", "quoted-printable", "x-base64"} {
		raw := []byte("Content-Type: multipart/mixed; boundary=\"b1\"\n\n--b1\nContent-Type: text/plain\nContent-Transfer-Encoding: " +
			encoding + "\n\n" + strings.Repeat(".!", maxBase64Junk) + "\n--b1--\n")
		checked, err := checkMIME(raw, 100)
		if err != nil {
			t.Fatalf("encoding %q: %v", encoding, err)
		}
		if !bytes.Equal(checked.raw, raw) {
			t.Fatalf("encoding %q: the part was changed", encoding)
		}
	}
	// A message that is base64 as a whole is cleaned too, in any spelling
	// of the word and with spaces around it.
	for _, encoding := range []string{"BASE64", " base64 "} {
		raw := []byte("Content-Type: text/plain\nContent-Transfer-Encoding: " + encoding + "\n\n" + strings.Repeat("?", maxBase64Junk+5) + "\n")
		checked, err := checkMIME(raw, 100)
		want := strings.Replace(string(raw), strings.Repeat("?", maxBase64Junk+5), strings.Repeat("=", maxBase64Junk+5), 1)
		if err != nil || string(checked.raw) != want {
			t.Fatalf("encoding %q: a single base64 part must be cleaned: %v, %d bytes", encoding, err, len(checked.raw))
		}
	}
}

func TestLimitKey(t *testing.T) {
	cases := map[string]string{
		"192.0.2.7":            "192.0.2.7",
		"::ffff:192.0.2.7":     "::ffff:192.0.2.7",
		"2001:db8:1:2::1":      "2001:db8:1:2::",
		"2001:db8:1:2:ffff::1": "2001:db8:1:2::",
		"2001:db8:1:3::":       "2001:db8:1:3::",
		"not an address":       "not an address",
		"":                     "",
	}
	for ip, want := range cases {
		if got := limitKey(ip); got != want {
			t.Errorf("limitKey(%q) = %q, want %q", ip, got, want)
		}
	}
}

// The walk is one pass over the bytes: its cost must stay close to linear in
// the size of the message, whatever the message is made of.
func TestTheWalkIsCheap(t *testing.T) {
	head := []byte("Content-Type: multipart/mixed; boundary=\"never\"\r\n\r\n")
	// The same shapes with four containers around the part, which is where
	// every line costs the most.
	deep := []byte(nestedBody(4, false, ""))
	deep = bytes.TrimSuffix(deep, []byte("hello\n"))
	cases := map[string][]byte{
		"newlines in a never-ending preamble": append(append([]byte{}, head...), bytes.Repeat([]byte("\n"), 25<<20)...),
		"short lines":                         append(append([]byte{}, head...), bytes.Repeat([]byte("a\r\n"), 8<<20)...),
		"base64 junk": append([]byte("Content-Type: text/plain\r\nContent-Transfer-Encoding: base64\r\n\r\n"),
			bytes.Repeat([]byte("?"), 25<<20)...),
		"one long line":         append([]byte("Content-Type: text/plain\r\n\r\n"), bytes.Repeat([]byte{'.'}, 25<<20)...),
		"short lines, nested":   append(append([]byte{}, deep...), bytes.Repeat([]byte("a\r\n"), 8<<20)...),
		"bare CRs, nested":      append(append([]byte{}, deep...), bytes.Repeat([]byte("x\r"), 12<<20)...),
		"CR and a dash, nested": append(append([]byte{}, deep...), bytes.Repeat([]byte("-\rx"), 8<<20)...),
	}
	for name, raw := range cases {
		start := time.Now()
		if _, err := checkMIME(raw, 100); err != nil {
			t.Errorf("%s: %v", name, err)
		}
		if elapsed := time.Since(start); elapsed > 3*time.Second {
			t.Errorf("%s: walking %d bytes took %v", name, len(raw), elapsed)
		}
	}
}

// What the depth limit is for: the parser's time grows with the nesting.
func TestParseCostGrowsWithDepth(t *testing.T) {
	body := strings.Repeat("lorem ipsum dolor sit amet 0123456789\r\n", 1<<20/38)
	for _, depth := range []int{1, 4, maxMIMEDepth} {
		raw := []byte(nestedBody(depth, false, body))
		start := time.Now()
		if _, err := parseMessage(raw); err != nil {
			t.Fatalf("depth %d: %v", depth, err)
		}
		t.Logf("1 MB at depth %d: %v", depth, time.Since(start))
	}
}

// Where the walk cannot tell whether the parser makes a check, it refuses the
// message rather than count a boundary the parser may not see.
func TestTheWalkRefusesWhatItCannotTellApart(t *testing.T) {
	// The reader of the outer container stops two bytes into the closing
	// boundary of the inner one, which hides that boundary from the parser:
	// it reads the dashes off as content, and finds a part after them.
	raw := []byte("Content-Type:multipart/mixed;boundary=--\r\n\r\n---- tail\nContent-Type: multipart/alternative; boundary=-\n\r\n---\r\n\n-----\r\n--- tail\r\n")
	checked, err := checkMIME(raw, 0)
	if !errors.Is(err, errMIMEUncertain) {
		t.Fatalf("the message must be refused, got %v (%d parts, depth %d)", err, checked.parts, checked.depth)
	}
	root, perr := enmime.ReadParts(bytes.NewReader(raw))
	if perr != nil {
		t.Fatalf("the parser itself must read it: %v", perr)
	}
	if parts, _ := parsedIs(root); parts != 3 {
		t.Fatalf("the parser finds %d parts where a walk that trusted its own reading found 2", parts)
	}
}

func TestTheWalkRefusesABoundaryThatIsTooLong(t *testing.T) {
	long := strings.Repeat("x", maxMIMEBoundary+1)
	checked, err := checkMIME([]byte("Content-Type: multipart/mixed; boundary=\""+long+"\"\n\n--"+long+"\n\nx\n--"+long+"--\n"), 0)
	if !errors.Is(err, errMIMEBoundary) {
		t.Fatalf("a boundary of %d characters must be refused, got %v (%d parts)", len(long), err, checked.parts)
	}
	// One under the limit passes, as the standard's own 70 does with room.
	short := strings.Repeat("x", maxMIMEBoundary)
	if checked, err := checkMIME([]byte("Content-Type: multipart/mixed; boundary=\""+short+"\"\n\n--"+short+"\n\nx\n--"+short+"--\n"), 0); err != nil || checked.parts != 1 {
		t.Fatalf("a boundary of %d characters must pass: %v (%d parts)", len(short), err, checked.parts)
	}
}
