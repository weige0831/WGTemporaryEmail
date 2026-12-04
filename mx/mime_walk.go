package main

import (
	"bytes"
	"errors"
	"io"
	"sort"
	"strings"
	"time"

	"github.com/jhillyerd/enmime"
	"github.com/jhillyerd/enmime/mediatype"
)

// The MIME parser has no limits of its own. It keeps every part it finds, it
// records one error per stray byte of a base64 part, and it reads a nested
// multipart through one more reader layer per level, so that the time for a
// message grows with its size times its nesting depth. None of that is
// bounded by max_message_size: a message well inside the limit could ask for
// gigabytes, or for hours of a core.
//
// checkMIME finds the structure of a message in one pass over the raw bytes,
// following the parser's own rules, and stops at the first limit that is
// exceeded. Only then is the message handed to the parser.
const (
	// maxMIMEDepth bounds the nesting of multipart containers. Mail from
	// real clients nests three or four deep (mixed > alternative > related).
	maxMIMEDepth = 10
	// maxMIMEPartsWhenUnlimited is what max_mime_parts: 0 allows. No mail
	// from a real client has more parts; without a ceiling the parser's
	// memory would be the sender's to decide.
	maxMIMEPartsWhenUnlimited = 1000
	// maxBase64Junk is how many stray bytes may be left for the parser in
	// the base64 content of a message: it reports each one separately. A
	// part that is not base64 at all has one every few bytes; such a part
	// is still accepted, with the stray bytes replaced first (see checkMIME).
	maxBase64Junk = 1024
	// firstReadSize is how much of a part the parser reads in one go when
	// it starts on it.
	firstReadSize = 4096
	// maxMIMEBoundary is the longest boundary the walk follows. The mail
	// standard asks for 70 characters at most, and the time the walk takes
	// over the start of a part grows with the boundary.
	maxMIMEBoundary = 255
)

var (
	errTooManyMIMEParts = errors.New("too many MIME parts")
	errMIMEDepth        = errors.New("MIME parts nested too deeply")
	errMIMEBoundary     = errors.New("MIME boundary too long")
	// errBase64Junk ends the first walk: the message is walked again with
	// the stray bytes removed.
	errBase64Junk = errors.New("too much junk in a base64 part")
	// errMIMEUncertain refuses a message in which the parser may read a
	// boundary that the walk found (see lines).
	errMIMEUncertain = errors.New("a boundary cannot be told apart")

	errParseTooSlow = errors.New("message took too long to parse")
)

// mimeChecked is a message that passed the walk.
type mimeChecked struct {
	parts int // parts the parser will build
	depth int // nesting of multipart containers
	// The part limit the parser's output is held to: the setting, or the
	// ceiling where the setting is unlimited.
	ceiling int
	// What to parse: the message, or a copy of it in which the stray bytes
	// of its base64 content are replaced.
	raw []byte
}

// checkMIME walks a message before it is parsed. partLimit is max_mime_parts;
// zero or less means the ceiling for an unlimited setting.
func checkMIME(raw []byte, partLimit int) (mimeChecked, error) {
	if partLimit <= 0 {
		partLimit = maxMIMEPartsWhenUnlimited
	}
	w := mimeWalker{raw: raw, limit: partLimit}
	err := w.walk()
	switch {
	case err == nil:
	case errors.Is(err, errBase64Junk):
		// The parser would report every stray byte of the message. Walk it
		// once more and replace them on the way; what the parser decodes
		// is then what its own, unbounded, cleaning would have produced.
		cleaned := mimeWalker{raw: raw, limit: partLimit, out: new(bytes.Buffer)}
		if err := cleaned.walk(); err != nil {
			return cleaned.foundSoFar(), err
		}
		// Unless the copy reads apart from the message: a boundary brought
		// together by the replacement would have the parser find another
		// structure in it. The copy is walked like any other message.
		copied := cleaned.out.Bytes()
		again := mimeWalker{raw: copied, limit: partLimit}
		if err := again.walk(); err != nil || again.structure != w.structure {
			return again.foundSoFar(), errMIMEUncertain
		}
		return mimeChecked{parts: again.found.parts, depth: again.found.depth, ceiling: partLimit, raw: copied}, nil
	default:
		// What was counted comes back with the refusal: the log line of a
		// refused message says where it went past the cap.
		return w.foundSoFar(), err
	}
	return mimeChecked{parts: w.found.parts, depth: w.found.depth, ceiling: partLimit, raw: raw}, nil
}

// foundSoFar is what a walk counted before it stopped, with the limit it was
// held to.
func (w *mimeWalker) foundSoFar() mimeChecked {
	return mimeChecked{parts: w.found.parts, depth: w.found.depth, ceiling: w.limit}
}

type mimeWalker struct {
	raw   []byte
	pos   int
	limit int
	found mimeWalk
	// Set to write the message to it as it is walked.
	out *bytes.Buffer
	// What the walk read, container by container and part by part, as one
	// number: a copy with stray bytes replaced must read the same.
	structure uint64

	// The containers being read, outermost first.
	stack []mimeContainer
	// Where in the line the reader of each container stops, in the state
	// the stack is in now (see findStops).
	stops [][]int
	// The closing boundary in the line for each container: where the first
	// one after termFrom is (-1 for none), to look for it once (see
	// terminator).
	termAt   []int
	termFrom []int
	// The lines being read are a part's headers.
	inHeader bool
	header   headerValues
	// The lines being read are the content of a part encoded in base64.
	base64 bool

	// The line being read without its line end, its length with it, where
	// it starts in the message, and whether it ended with a LF.
	line      []byte
	lineLen   int
	lineStart int
	newline   bool
	// The stretches of the line that are the content of a base64 part.
	ranges [][2]int
}

type mimeWalk struct {
	parts      int
	depth      int
	base64Junk int
}

func (w *mimeWalker) walk() error {
	// The message's own headers. The message is either a container, and
	// everything after them is its content, or a single part.
	w.readHeader()
	boundary, multipart := rootContainer(w.header.contentType)
	if multipart {
		if err := w.push(boundary); err != nil {
			return err
		}
		if err := w.lines(); err != nil {
			return err
		}
	} else if isBase64(w.header.encoding) {
		// A single part, and everything after the headers is its content.
		w.ranges = append(w.ranges, [2]int{0, len(w.raw) - w.pos})
		if err := w.flushLine(w.raw[w.pos:], w.raw[w.pos:]); err != nil {
			return err
		}
	} else {
		w.copy(w.raw[w.pos:])
	}
	if w.out == nil && w.found.base64Junk > maxBase64Junk {
		return errBase64Junk
	}
	return nil
}

// note folds what the walk just read into its structure.
func (w *mimeWalker) note(what byte, n int) {
	w.structure = w.structure*1000003 ^ uint64(uint32(n))
	w.structure = w.structure*31 ^ uint64(what)
}

// lines reads the content of the containers on the stack, one line at a time.
//
// The parser reads a part through one reader per container around it, and
// each reader stops where it sees the boundary of its container. Where it
// looks depends on how far it has read (see nextBoundary). A stop after a
// line end holds: the line from there on is read back, and it closes the
// container or starts the next part in it. A stop in the middle of a line
// does not hold: the parser gives the part what came before and reads on,
// and nothing is started or closed.
func (w *mimeWalker) lines() error {
	for w.pos < len(w.raw) {
		rawLine := w.nextLine()
		line := bytes.TrimSuffix(bytes.TrimSuffix(rawLine, lf), cr)
		w.line, w.lineLen, w.lineStart = line, len(rawLine), w.pos-len(rawLine)
		w.newline = bytes.HasSuffix(rawLine, lf)
		w.ranges = w.ranges[:0]
		for j := range w.termAt {
			w.termAt[j], w.termFrom[j] = -1, -1
		}

		// from is where the text of the line that is not accounted for yet
		// starts, and scan where to look for the next stop. Up to the first
		// stop in the line the text is the rest of a part's headers, or the
		// content of a part; from that stop on it is copied as it is.
		from, scan, accounted := 0, 0, false
		account := func(upto int) {
			if !accounted {
				w.text(from, upto)
				accounted = true
			}
			from = upto
		}

		// limit is the innermost container that has not seen the rest of the
		// line: after a boundary started a part or closed a container, the
		// containers inside it have seen all they will.
		for limit := len(w.stack) - 1; limit >= 0 && len(w.stack) > 0; {
			deepest := len(w.stack) - 1
			if deepest > limit {
				deepest = limit
			}
			w.findStops(scan - 1)
			stop, level, closes, soft, cut, found := w.nextBoundary(scan-1, deepest)
			if found && level > 0 && w.skipped(level, stop) {
				return errMIMEUncertain
			}

			// A container that reads lines, before its first part and after
			// it skipped a line that starts with a CR, takes its boundary
			// wherever it is in the line, up to where the line is cut short
			// (see cutAfter).
			ends := false
			if top := &w.stack[deepest]; top.scanning && scan == 0 && !(len(line) > 0 && line[0] == '\r') {
				end := len(line)
				if q, ok := w.cutAfter(deepest, -1); ok {
					end = q
					// The line was cut short: the parser finds the end
					// of the part there, and the container is over,
					// boundary or not.
					ends = true
				}
				if c, ok := top.anywhere(line[:end], !ends && w.newline); ok {
					stop, level, closes, soft, found = end, deepest, c, false, true
				}
			}
			if !found {
				break
			}

			if ends {
				scan, limit = stop, deepest-1
				w.truncate(deepest)
				continue
			}
			if soft {
				// A stop in the middle of a line: the parser gives the part
				// what came before and reads on. From here on it only looks
				// after a line end, or after a CR and one more byte.
				w.stack[level].read = firstReadSize
				if level < len(w.stack)-1 {
					// The part belongs to a container inside this one, whose
					// reader goes on reading as if nothing had happened.
					scan, limit = stop, len(w.stack)-1
					continue
				}
				account(stop)
				scan, limit = stop, len(w.stack)-1
				w.base64 = false
				if w.inHeader {
					// The parser has read part of a line of the headers, and
					// reads the rest of it as a line of its own.
					accounted = false
					continue
				}
				// The part is over. The parser reads what comes next off as
				// content, after line ends only, until it comes to the
				// boundary, and reads that line back.
				continue
			}

			// The part being read ends at the boundary, headers included.
			// Where the boundary follows a CR and one more byte, the parser
			// stops at the CR: that byte and the CR are not the part's.
			if stop >= 2 && line[stop-2] == '\r' {
				account(stop - 2)
			} else {
				account(stop)
			}
			before := len(w.stack)
			if err := w.endHeader(); err != nil {
				return err
			}
			w.truncate(before)
			if stop >= 2 && line[stop-2] == '\r' {
				// What the parser reads back is a line that starts with the
				// CR, which it skips, and it goes on reading lines until it
				// comes to a boundary. The part is over all the same, and
				// everything nested in it.
				w.base64 = false
				w.truncate(level + 1)
				w.stack[level].scanning = true
				scan, limit = stop, level-1
				continue
			}
			if cut && !closes {
				// The line the parser reads back was cut short by a
				// container around this one, and does not close it: the
				// parser finds the end of the part there, and the container
				// is over.
				w.base64 = false
				w.truncate(level)
				scan, limit = stop, level-1
				continue
			}
			if err := w.boundaryAt(level, closes); err != nil {
				return err
			}
			scan, limit = stop, level-1
		}

		if !accounted {
			w.text(from, len(line))
			accounted = true
			if w.inHeader && len(line) == 0 {
				if err := w.endHeader(); err != nil {
					return err
				}
			}
		}
		if err := w.flushLine(rawLine, line); err != nil {
			return err
		}
		// The line has gone through the readers of the containers that are
		// still open, and counts towards the start of their parts.
		for k := range w.stack {
			w.stack[k].read += w.lineLen
		}
	}
	// The message may end in a part's headers.
	return w.endHeader()
}

// nextBoundary finds the first place the parser stops reading after position
// after (-1 for the start of the line), in the containers up to deepest.
//
// A part ends where the boundary of its container follows a line end, or a
// CR and one more byte; and over the first bytes of a part, while the parser
// is still at the start of it, wherever the boundary is. The boundary of a
// container around it ends the part as well. The line from the stop on is
// read back once the part has ended, up to where it is cut short (see
// cutAfter). At the same position the container around wins: its reader sees
// the bytes first.
//
// A stop in the middle of a line is soft: the parser gives the part what
// came before, and reads on. The end it hands up is delivered once: the
// reader right inside it gets no window for its next check across that
// point (see skipped), and a line reader finds the line ending there.
func (w *mimeWalker) nextBoundary(after, deepest int) (p, level int, closes, soft, cut, ok bool) {
	if p, level, ok = w.firstStop(after, deepest, false); !ok {
		return
	}
	end, cut := len(w.line), false
	if q, cutHere := w.cutAfter(level, p); cutHere {
		end, cut = q, true
	}
	closes = w.terminator(level, p, end)
	soft = !w.holds(level, p)
	return
}

// cutAfter is where the line ends that the parser reads back from position p
// for container level: where a container around it stops reading for good
// (see holds), or where the container right around it stops in a way that
// does not hold. Such a stop hands up an end once, and the line reader is
// the first to get it.
func (w *mimeWalker) cutAfter(level, p int) (int, bool) {
	q, ok := len(w.line), false
	if c, _, held := w.firstStop(p, level-1, true); held && c < q {
		q, ok = c, true
	}
	if level == 0 {
		return q, ok
	}
	around := w.stops[level-1]
	for i := sort.SearchInts(around, p+1); i < len(around) && around[i] < q; i++ {
		if !w.holds(level-1, around[i]) {
			return around[i], true
		}
	}
	return q, ok
}

// skipped reports whether the parser does not make the check of container
// level at p that the walk found a stop with: the reader of the container
// right around it stops within the window, in a way that does not hold (see
// holds), and hands up an end that is delivered once. The reader of this
// container gets it for the first check it makes across that point, and
// does not look at all there.
func (w *mimeWalker) skipped(level, p int) bool {
	if level == 0 {
		return false
	}
	around := w.stops[level-1]
	i := sort.SearchInts(around, p+1)
	return i < len(around) && around[i] < p+len(w.stack[level].end) && !w.holds(level-1, around[i])
}

// holds reports whether the stop of container level at p holds: one after a
// line end does, and one at the very first byte of a part; one in the middle
// of a line, further into a part, does not.
func (w *mimeWalker) holds(level, p int) bool {
	return p == 0 || p >= 2 && w.line[p-2] == '\r' || w.stack[level].read+p == 0
}

// findStops finds where in the line, after position after, the reader of each
// container on the stack stops, for the state the stack is in now: it is
// called again after every change to the stack, and once per line.
func (w *mimeWalker) findStops(after int) {
	if cap(w.stops) < len(w.stack) {
		w.stops = make([][]int, len(w.stack))
	}
	w.stops = w.stops[:len(w.stack)]
	for j := range w.stack {
		c := &w.stack[j]
		mine := w.stops[j][:0]
		line := w.line
		// A container between parts is not reading: it reads lines.
		if !c.scanning {
			// Over the start of a part the parser looks at every byte; after
			// that only after a line end, or after a CR and one more byte.
			// At a CR it looks past the CR and one more byte, never at the
			// CR itself: that check is the one two bytes on.
			p := after + 1
			for ; p < len(line) && c.atStartOfPart(p); p++ {
				if w.stopsAt(j, p) {
					mine = append(mine, p)
				}
			}
			for ; p < len(line); p++ {
				if p > 0 && !(p >= 2 && line[p-2] == '\r') {
					// On to after the next CR.
					i := bytes.IndexByte(line[p-1:], '\r')
					if i < 0 {
						break
					}
					p += i
					continue
				}
				if w.stopsAt(j, p) {
					mine = append(mine, p)
				}
			}
		}
		w.stops[j] = mine
	}
}

// stopsAt reports whether the reader of container level stops at position p
// of the line.
func (w *mimeWalker) stopsAt(level, p int) bool {
	if w.line[p] == '\r' && !(p >= 2 && w.line[p-2] == '\r') {
		return false
	}
	c := &w.stack[level]
	if !c.begins(w.raw[w.lineStart+p:], len(w.raw)-w.lineStart-p) {
		return false
	}
	// The window reaches past where a container around this one stops
	// reading for good: the parser cannot fill it, and does not look (a
	// stop that does not hold costs one check, see skipped).
	if level > 0 {
		if cut, _, ok := w.firstStop(p, level-1, true); ok && cut-p < len(c.end) {
			return false
		}
	}
	return true
}

// firstStop is the first stop after position after among the containers up to
// deepest, and its container: at the same position the one around wins. With
// held, only stops that hold count (see holds).
func (w *mimeWalker) firstStop(after, deepest int, held bool) (p, level int, ok bool) {
	if deepest >= len(w.stops) {
		deepest = len(w.stops) - 1
	}
	for j := 0; j <= deepest; j++ {
		stops := w.stops[j]
		for i := sort.SearchInts(stops, after+1); i < len(stops); i++ {
			if held && !w.holds(j, stops[i]) {
				continue
			}
			if !ok || stops[i] < p {
				p, level, ok = stops[i], j, true
			}
			break
		}
	}
	return
}

// terminator reports whether the line the parser reads back from position p,
// up to end, holds the closing boundary of container level. The line is read
// whole, however far off the boundary is; the walk looks for it where the
// reader of the container stopped, and keeps what it found: the stops of a
// container in a line come in order.
func (w *mimeWalker) terminator(level, p, end int) bool {
	c := &w.stack[level]
	if w.termFrom[level] < 0 || w.termAt[level] < p {
		if w.termFrom[level] >= 0 && w.termFrom[level] <= p && w.termAt[level] < 0 {
			// Looked from here to the end of the line already: nothing.
			return false
		}
		w.termFrom[level] = p
		if i := bytes.Index(w.line[p:], c.end); i >= 0 {
			w.termAt[level] = p + i
		} else {
			w.termAt[level] = -1
		}
	}
	return w.termAt[level] >= 0 && w.termAt[level]+len(c.end) <= end
}

// boundaryAt acts on the boundary of container level: a closing one ends it
// and everything nested in it, another one starts the next part in it.
func (w *mimeWalker) boundaryAt(level int, closes bool) error {
	w.base64 = false
	w.note('D', level)
	if closes {
		w.truncate(level)
		return nil
	}
	w.truncate(level + 1)
	w.note('N', level)
	c := &w.stack[level]
	c.parts++
	c.read = -w.lineLen
	c.scanning = false
	w.inHeader = true
	w.header.reset()
	if w.found.parts++; w.found.parts > w.limit {
		return errTooManyMIMEParts
	}
	return nil
}

// text is what lies between boundaries: the rest of a part's headers, or the
// content of a part.
func (w *mimeWalker) text(from, to int) {
	switch {
	case to <= from:
	case w.inHeader:
		w.header.line(w.line[from:to])
	case w.base64:
		w.ranges = append(w.ranges, [2]int{from, to})
	}
}

// flushLine writes the line to the cleaned copy, as it is except for the
// stray bytes of the base64 content in it, and counts those.
func (w *mimeWalker) flushLine(rawLine, line []byte) error {
	for _, r := range w.ranges {
		content := line[r[0]:r[1]]
		w.note('r', w.lineStart+r[0])
		w.note('l', r[1]-r[0])
		if w.out == nil {
			for _, c := range content {
				if base64Junk[c&0x7f] {
					w.found.base64Junk++
				}
			}
		}
	}
	if w.out == nil {
		return nil
	}
	// A stray byte gives way to an "=": the cleaner strips that without a
	// word, and the decoder sees what it would have seen either way. Taking
	// the byte out altogether could bring a boundary together, or move one
	// to the start of a line or of a part, and change the structure.
	last := 0
	for _, r := range w.ranges {
		w.out.Write(line[last:r[0]])
		content := line[r[0]:r[1]]
		start := 0
		for i, c := range content {
			if base64Junk[c&0x7f] {
				w.out.Write(content[start:i])
				w.out.WriteByte('=')
				start = i + 1
			}
		}
		w.out.Write(content[start:])
		last = r[1]
	}
	w.out.Write(line[last:])
	w.out.Write(rawLine[len(line):])
	return nil
}

// endHeader decides, now that a part's headers are complete, whether the
// parser will read the part as a container or decode its content.
func (w *mimeWalker) endHeader() error {
	if !w.inHeader {
		return nil
	}
	w.inHeader = false
	w.header.end()
	if boundary, ok := partContainer(w.header.contentType); ok {
		return w.push(boundary)
	}
	w.base64 = isBase64(w.header.encoding)
	return nil
}

func (w *mimeWalker) push(boundary string) error {
	if len(boundary) > maxMIMEBoundary {
		return errMIMEBoundary
	}
	w.base64 = false
	w.stack = append(w.stack, newMimeContainer(boundary))
	w.termAt = append(w.termAt, -1)
	w.termFrom = append(w.termFrom, -1)
	w.note('P', len(w.stack))
	w.note('B', len(boundary))
	for i := 0; i < len(boundary); i++ {
		w.note('b', int(boundary[i]))
	}
	if depth := len(w.stack); depth > w.found.depth {
		w.found.depth = depth
		if depth > maxMIMEDepth {
			return errMIMEDepth
		}
	}
	return nil
}

// truncate ends the containers from position n of the stack on.
func (w *mimeWalker) truncate(n int) {
	if n < len(w.stack) {
		w.note('T', n)
	}
	w.stack, w.termAt, w.termFrom = w.stack[:n], w.termAt[:n], w.termFrom[:n]
}

// nextLine returns the next line with its line end.
func (w *mimeWalker) nextLine() []byte {
	line := w.raw[w.pos:]
	if end := bytes.IndexByte(line, '\n'); end >= 0 {
		line = line[:end+1]
	}
	w.pos += len(line)
	return line
}

// readHeader reads the headers at the start of the message, up to the first
// empty line.
func (w *mimeWalker) readHeader() {
	w.header.reset()
	for w.pos < len(w.raw) {
		rawLine := w.nextLine()
		w.copy(rawLine)
		line := bytes.TrimSuffix(bytes.TrimSuffix(rawLine, lf), cr)
		if len(line) == 0 {
			break
		}
		w.header.line(line)
	}
	w.header.end()
}

// copy writes a piece of the message to the cleaned copy, as it is.
func (w *mimeWalker) copy(t []byte) {
	if w.out != nil {
		w.out.Write(t)
	}
}

// mimeContainer is a multipart container as the parser reads it: its
// boundary, how many parts have started in it, whether it is reading lines
// (see scanning), and how far it has read of the current part.
type mimeContainer struct {
	boundary string
	// "--" + boundary, and the same with "--" appended.
	start []byte
	end   []byte
	parts int
	// scanning: the parser is between parts of the container, reading whole
	// lines to find the next boundary, and takes the boundary wherever it is
	// in a line. While a part is being read it only looks after a line end.
	scanning bool
	read     int
}

func newMimeContainer(boundary string) mimeContainer {
	start := []byte("--" + boundary)
	return mimeContainer{
		boundary: boundary,
		start:    start,
		end:      append(append([]byte(nil), start...), '-', '-'),
		scanning: true,
	}
}

// atStartOfPart reports whether the parser is still at the start of the
// current part at offset: it reads the first firstReadSize bytes of a part
// before it looks at any of them, and over these it takes its boundary
// wherever it is, not only after a line end.
func (c *mimeContainer) atStartOfPart(offset int) bool {
	return c.parts > 0 && c.read+offset < firstReadSize
}

// begins reports the boundary the parser ends a part on where it looks at
// the start of text, which is the message from here on, line end included.
// It looks through a window as long as the closing boundary, which it must
// be able to fill, or it does not look at all (avail is how much of the
// message there is from here): the closing one at the very start, or the
// normal one starting within the first two bytes and followed by a space.
// It takes the boundary where it first appears in the window, so one that
// does not start the text within two bytes does not count, and neither does
// one that starts with three dashes where two were asked for.
func (c *mimeContainer) begins(text []byte, avail int) bool {
	if avail < len(c.end) {
		return false
	}
	window := text[:len(c.end)]
	if bytes.HasPrefix(window, c.end) {
		return true
	}
	i := bytes.Index(window, c.start)
	return i >= 0 && i <= 1 && isSpaceByte(window[i+len(c.start)])
}

// anywhere reports a boundary anywhere in the line, as the parser takes it
// when it reads a line back to find the next boundary. A closing one counts
// wherever it is relative to a normal one. newline says whether the line
// ends here or was cut short.
func (c *mimeContainer) anywhere(line []byte, newline bool) (closes, ok bool) {
	if bytes.Contains(line, c.end) {
		return true, true
	}
	i := bytes.Index(line, c.start)
	if i < 0 {
		return false, false
	}
	rest := line[i+len(c.start):]
	// The parser reads the line with its line end, so a boundary that ends
	// the line is followed by a space as far as it is concerned.
	return false, len(rest) > 0 && isSpaceByte(rest[0]) || len(rest) == 0 && newline
}

// parsedIs counts what the parser built: the parts under the root, and how
// deeply the containers it read are nested. The message is a container when
// its type is multipart; a part is one when it has a boundary.
func parsedIs(root *enmime.Part) (parts, depth int) {
	if !strings.HasPrefix(root.ContentType, "multipart/") {
		return 0, 0
	}
	var visit func(p *enmime.Part, containers int)
	visit = func(p *enmime.Part, containers int) {
		if p.Parent != nil && p.Boundary == "" {
			return
		}
		if containers++; containers > depth {
			depth = containers
		}
		for c := p.FirstChild; c != nil; c = c.NextSibling {
			parts++
			visit(c, containers)
		}
	}
	visit(root, 0)
	return parts, depth
}

// rootContainer is the parser's decision about the message itself: it is a
// container when its Content-Type reads as multipart, boundary or not.
func rootContainer(contentType string) (boundary string, multipart bool) {
	mediaType, params, _, err := mediatype.ParseWithOptions(contentType, mediatype.MediaTypeParseOptions{})
	if err != nil || !strings.HasPrefix(mediaType, "multipart/") {
		return "", false
	}
	return params["boundary"], true
}

// partContainer is the same for a part: a boundary parameter makes it a
// container, whatever the media type says.
func partContainer(contentType string) (boundary string, container bool) {
	_, params, _, err := mediatype.ParseWithOptions(contentType, mediatype.MediaTypeParseOptions{})
	if err != nil {
		return "", false
	}
	boundary = params["boundary"]
	return boundary, boundary != ""
}

// headerValues reads a header block the way the MIME parser does and keeps
// what decides the structure: the first Content-Type and the first
// Content-Transfer-Encoding. The parser accepts what clients get wrong, and
// a part says it is a container in any of those forms:
//
//   - a line that starts with a space or a tab continues the header before it;
//   - a line without a colon continues the header before it as well;
//   - a line whose name has a space in front of the colon has it removed;
//   - a line whose name has a character that does not belong in one is
//     dropped, leaving the header before it open.
type headerValues struct {
	contentType string
	encoding    string
	entry       []byte
}

func (h *headerValues) reset() {
	h.contentType, h.encoding = "", ""
	h.entry = h.entry[:0]
}

func (h *headerValues) line(s []byte) {
	colon := bytes.IndexByte(s, ':')
	space := bytes.IndexAny(s, " \t\n\r")
	switch {
	case space == 0:
		h.entry = append(h.entry, ' ')
		h.entry = append(h.entry, trimASCIISpace(s)...)
	case colon == 0:
	case colon > 0:
		if bytes.Contains(s[:colon+1], []byte(" :")) {
			s = bytes.Replace(s, []byte(" :"), []byte(":"), 1)
			colon = bytes.IndexByte(s, ':')
		}
		for _, c := range s[:colon] {
			if c != ' ' && !validHeaderNameByte(c) {
				return
			}
		}
		h.end()
		h.entry = append(h.entry[:0], trimASCIISpace(s)...)
	case len(s) > 0:
		h.entry = append(h.entry, ' ')
		h.entry = append(h.entry, s...)
	}
}

func (h *headerValues) end() {
	entry := trimSpace(h.entry)
	h.entry = h.entry[:0]
	name, value, ok := bytes.Cut(entry, []byte(":"))
	if !ok {
		return
	}
	value = bytes.TrimLeft(value, " \t")
	switch {
	case bytes.EqualFold(name, []byte("content-type")):
		if h.contentType == "" {
			h.contentType = string(value)
		}
	case bytes.EqualFold(name, []byte("content-transfer-encoding")):
		if h.encoding == "" {
			h.encoding = string(value)
		}
	}
}

// isBase64 reports a part the parser decodes as base64, and so reads through
// its base64 cleaner: the encoding has to be exactly the word.
func isBase64(encoding string) bool {
	return strings.EqualFold(encoding, "base64")
}

// trimSpace and trimASCIISpace trim what the parser trims: spaces and tabs
// when it reads a header line back, ASCII whitespace when it repairs one.
func trimSpace(s []byte) []byte {
	return bytes.Trim(s, " \t")
}

func trimASCIISpace(s []byte) []byte {
	return bytes.Trim(s, " \t\r\n")
}

// validHeaderNameByte: printable US-ASCII except the colon.
func validHeaderNameByte(c byte) bool {
	return c > ' ' && c < 0x7f && c != ':'
}

// isSpaceByte: the bytes the parser's boundary check takes for whitespace.
func isSpaceByte(c byte) bool {
	switch c {
	case ' ', '\t', '\n', '\v', '\f', '\r', 0x85, 0xa0:
		return true
	}
	return false
}

var (
	lf = []byte("\n")
	cr = []byte("\r")
)

// base64Junk marks the bytes the parser's base64 cleaner strips and reports
// one each: anything that is not base64, and not whitespace or a padding
// "=". Bytes above 7 bits are taken by their low 7 bits.
var base64Junk = func() (table [128]bool) {
	for c := 0; c < 128; c++ {
		kept := c >= '0' && c <= '9' || c >= 'A' && c <= 'Z' || c >= 'a' && c <= 'z' ||
			c == '+' || c == '/' || c == '=' || c == ' ' || c == '\t' || c == '\r' || c == '\n'
		table[c] = !kept
	}
	return
}()

// parseDeadline fails a parse that has run longer than its budget. The
// parser pulls the message through it in small blocks and gives up on the
// first error, so whatever it is busy with ends within a block. It guards
// against a structure the walk did not see; the walk itself is what keeps a
// normal message well inside the budget.
type parseDeadline struct {
	r        io.Reader
	deadline time.Time
}

func (d *parseDeadline) Read(p []byte) (int, error) {
	if time.Now().After(d.deadline) {
		return 0, errParseTooSlow
	}
	return d.r.Read(p)
}

// parseBudget is how long a message of the given size may take to parse.
func parseBudget(size int64) time.Duration {
	seconds := 10 + size/(1<<20)
	if seconds > 60 {
		seconds = 60
	}
	return time.Duration(seconds) * time.Second
}
