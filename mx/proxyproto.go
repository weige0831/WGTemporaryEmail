package main

import (
	"bufio"
	"bytes"
	"encoding/binary"
	"errors"
	"fmt"
	"io"
	"log"
	"net"
	"os"
	"strconv"
	"strings"
	"sync"
	"time"
)

// The PROXY protocol hands the real client address over at the start of a
// connection. Behind a port forwarder (frp, a load balancer in TCP mode)
// every connection otherwise comes from the forwarder's address: the logs
// name one sender for all mail, and limits per address (messages per hour,
// connections) would apply to everyone at once.
//
// It is off unless the environment variable PROXY_PROTOCOL says otherwise
// ("1", "on", "v1" or "v2"): a client that is not a forwarder would have
// its first bytes read as a header, and its connection closed. The
// forwarder must be set to send the header too, or nothing gets through.
const (
	// proxyHeaderTimeout bounds the wait for the header: a forwarder sends
	// it with the connection.
	proxyHeaderTimeout = 5 * time.Second
	// proxyV1Max is the length the protocol allows a version 1 header.
	proxyV1Max = 107
	// proxyV2Max is the most that is read of a version 2 header, TLVs
	// included: the protocol's own maximum.
	proxyV2Max = 65535
)

// proxySignature starts every version 2 header.
var proxySignature = []byte("\r\n\r\n\x00\r\nQUIT\n")

// proxyProtocol reports whether connections start with a PROXY protocol header.
func proxyProtocol() bool {
	switch strings.ToLower(strings.TrimSpace(os.Getenv("PROXY_PROTOCOL"))) {
	case "1", "on", "true", "yes", "v1", "v2":
		return true
	}
	return false
}

// proxyListener hands every accepted connection on as a proxyConn.
type proxyListener struct {
	net.Listener
	// The time the first bytes behind the header get (see proxyConn).
	idle time.Duration
}

func (l *proxyListener) Accept() (net.Conn, error) {
	c, err := l.Listener.Accept()
	if err != nil {
		return nil, err
	}
	return &proxyConn{Conn: c, idle: l.idle}, nil
}

var (
	proxyRefusalsMu   sync.Mutex
	proxyRefusalsLast time.Time
)

// logProxyRefusal says why a connection was closed, at most this often: a
// client that is not a forwarder can repeat it as fast as it likes.
const proxyRefusalLogInterval = 10 * time.Second

// logProxyRefusal says why a connection was closed, at most this often: a
// client that is not a forwarder can repeat it as fast as it likes. The
// container's own health check, which connects from the loopback address
// without a header, is not worth a line.
func logProxyRefusal(from net.Addr, err error) {
	if host, _, err := net.SplitHostPort(from.String()); err == nil {
		if ip := net.ParseIP(host); ip != nil && ip.IsLoopback() {
			return
		}
	}
	proxyRefusalsMu.Lock()
	defer proxyRefusalsMu.Unlock()
	if time.Since(proxyRefusalsLast) < proxyRefusalLogInterval {
		return
	}
	proxyRefusalsLast = time.Now()
	log.Printf("PROXY protocol: closed a connection from %s without a valid header: %v",
		sanitizeForLog(from.String()), err)
}

// proxyConn is a connection that starts with a PROXY protocol header. The
// header is read by the first read, in the connection's own goroutine: read
// when the connection is accepted, a client that connects and then says
// nothing would hold up every other connection for the whole timeout. What
// came in behind the header - a client may send its greeting at once - is
// kept for the session.
type proxyConn struct {
	net.Conn
	// How long the bytes behind the header may take to arrive.
	idle time.Duration
	// reader is nil until the header has been read; err is why reading it
	// failed, and is returned by every read after that.
	reader io.Reader
	remote net.Addr
	err    error
}

func (c *proxyConn) Read(p []byte) (int, error) {
	if c.reader == nil {
		var buffered *bufio.Reader
		c.remote, buffered, c.err = readProxyHeader(c.Conn, proxyHeaderTimeout, c.idle)
		if c.err != nil {
			// The bytes read were the client's greeting, and there is no
			// putting them back: the connection is closed, and that is that.
			logProxyRefusal(c.Conn.RemoteAddr(), c.err)
			c.Close()
			return 0, c.err
		}
		c.reader = buffered
	}
	return c.reader.Read(p)
}

func (c *proxyConn) RemoteAddr() net.Addr {
	if c.remote != nil {
		return c.remote
	}
	return c.Conn.RemoteAddr()
}

// readProxyHeader reads the header at the start of c and returns the client
// address it names, nil where the header says the address is the forwarder's
// own (LOCAL, UNKNOWN, or a family this server does not unpack), and the
// reader to read the connection by from here on. The header must arrive
// within wait; what follows it gets until idle, as the library's own timeout
// would have given it: the library set its deadline before reading, and
// reading the header replaced it.
func readProxyHeader(c net.Conn, wait, idle time.Duration) (net.Addr, *bufio.Reader, error) {
	if err := c.SetReadDeadline(time.Now().Add(wait)); err != nil {
		return nil, nil, err
	}
	// A version 2 header starts with a signature no command can start with;
	// a version 1 header starts with the word PROXY.
	head := make([]byte, len(proxySignature))
	if _, err := io.ReadFull(c, head); err != nil {
		return nil, nil, fmt.Errorf("header not received: %w", err)
	}
	r := bufio.NewReader(c)
	var (
		client net.Addr
		err    error
	)
	if bytes.Equal(head, proxySignature) {
		client, err = readProxyHeaderV2(r)
	} else {
		client, err = readProxyHeaderV1(string(head), r)
	}
	if err != nil {
		return nil, nil, err
	}
	deadline := time.Time{}
	if idle > 0 {
		deadline = time.Now().Add(idle)
	}
	if err := c.SetReadDeadline(deadline); err != nil {
		return nil, nil, err
	}
	return client, r, nil
}

// readProxyHeaderV1 parses the rest of a version 1 header. first is what was
// read of it already.
func readProxyHeaderV1(first string, r *bufio.Reader) (net.Addr, error) {
	// ReadSlice, not ReadString: the line ends at the reader's buffer, and a
	// sender that never gets to a line end cannot make it grow.
	rest, err := r.ReadSlice('\n')
	if errors.Is(err, bufio.ErrBufferFull) {
		return nil, fmt.Errorf("header longer than %d bytes", proxyV1Max)
	}
	if err != nil {
		return nil, fmt.Errorf("header not received: %w", err)
	}
	line := strings.TrimSuffix(strings.TrimSuffix(first+string(rest), "\n"), "\r")
	if len(line) > proxyV1Max {
		return nil, fmt.Errorf("header longer than %d bytes", proxyV1Max)
	}
	fields := strings.Fields(line)
	switch {
	case len(fields) >= 2 && fields[0] == "PROXY" && fields[1] == "UNKNOWN":
		// The forwarder could not tell: the connection keeps its address.
		return nil, nil
	case len(fields) != 6 || fields[0] != "PROXY" || fields[1] != "TCP4" && fields[1] != "TCP6":
		return nil, fmt.Errorf("not a PROXY header")
	}
	ip := net.ParseIP(fields[2])
	if ip == nil || fields[1] == "TCP4" && ip.To4() == nil || fields[1] == "TCP6" && ip.To4() != nil {
		return nil, fmt.Errorf("bad source address")
	}
	port, err := strconv.Atoi(fields[4])
	if err != nil || port < 0 || port > 65535 {
		return nil, fmt.Errorf("bad source port")
	}
	return &net.TCPAddr{IP: ip, Port: port}, nil
}

// readProxyHeaderV2 parses a version 2 header past the signature.
func readProxyHeaderV2(r *bufio.Reader) (net.Addr, error) {
	var fixed [4]byte
	if _, err := io.ReadFull(r, fixed[:]); err != nil {
		return nil, fmt.Errorf("header not received: %w", err)
	}
	version, command := fixed[0]>>4, fixed[0]&0x0f
	family, length := fixed[1], int(binary.BigEndian.Uint16(fixed[2:]))
	if version != 2 || length > proxyV2Max {
		return nil, fmt.Errorf("bad header")
	}
	// The rest is read in full, whatever it says: the session must start
	// after it.
	body := make([]byte, length)
	if _, err := io.ReadFull(r, body); err != nil {
		return nil, fmt.Errorf("header not received: %w", err)
	}
	// PROXY names the client; LOCAL (0) says the connection is the
	// forwarder's own. Of the address families only TCP over IPv4 (0x11)
	// and over IPv6 (0x21) carry an address this server can use.
	const proxyCommand = 1
	if command != proxyCommand {
		if command == 0 {
			return nil, nil
		}
		return nil, fmt.Errorf("bad header command")
	}
	switch family {
	case 0x11:
		if len(body) < 12 {
			return nil, fmt.Errorf("short header")
		}
		return &net.TCPAddr{
			IP:   net.IP(body[0:4]),
			Port: int(binary.BigEndian.Uint16(body[8:10])),
		}, nil
	case 0x21:
		if len(body) < 36 {
			return nil, fmt.Errorf("short header")
		}
		return &net.TCPAddr{
			IP:   net.IP(body[0:16]),
			Port: int(binary.BigEndian.Uint16(body[32:34])),
		}, nil
	}
	return nil, nil
}
