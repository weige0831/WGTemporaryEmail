package main

import (
	"bufio"
	"encoding/binary"
	"errors"
	"io"
	"net"
	"strings"
	"testing"
	"time"
)

// proxyPair is a proxyConn over one end of a pipe; the other end is what the
// forwarder writes to.
func proxyPair(t *testing.T, idle time.Duration) (*proxyConn, net.Conn) {
	t.Helper()
	forwarder, server := net.Pipe()
	t.Cleanup(func() { forwarder.Close(); server.Close() })
	return &proxyConn{Conn: server, idle: idle}, forwarder
}

// sentThrough writes what a forwarder would, and returns what the session
// reads behind it: its first line, and the address the connection now has.
func sentThrough(conn *proxyConn, forwarder net.Conn, header string) (string, net.Addr, error) {
	go func() {
		io.WriteString(forwarder, header)
	}()
	line, err := bufio.NewReader(conn).ReadString('\n')
	return line, conn.RemoteAddr(), err
}

// proxyV2 builds a version 2 header: command and family as the protocol
// numbers them, then the addresses.
func proxyV2(command, family byte, body []byte) []byte {
	header := append([]byte{}, proxySignature...)
	header = append(header, 0x20|command, family, byte(len(body)>>8), byte(len(body)))
	return append(header, body...)
}

func TestProxyHeadersThatNameTheClient(t *testing.T) {
	// TCP over IPv6: source, destination, two ports, then a TLV that is
	// read past.
	body := make([]byte, 44)
	copy(body[0:16], net.ParseIP("2001:db8::7"))
	copy(body[16:32], net.ParseIP("2001:db8::1"))
	binary.BigEndian.PutUint16(body[32:34], 61000)
	binary.BigEndian.PutUint16(body[34:36], 25)
	body[36], body[37] = 0x04, 0x04 // PP2_TYPE_NOOP, four bytes
	binary.BigEndian.PutUint16(body[38:40], 4)

	tests := []struct {
		name   string
		header string
		client string
	}{
		{"version 1, IPv4", "PROXY TCP4 198.51.100.7 10.0.0.1 4242 25\r\n", "198.51.100.7:4242"},
		{"version 1, IPv6", "PROXY TCP6 2001:db8::7 2001:db8::1 4242 25\r\n", "[2001:db8::7]:4242"},
		{"version 1, a bare line feed", "PROXY TCP4 198.51.100.7 10.0.0.1 4242 25\n", "198.51.100.7:4242"},
		{"version 1, at the length the protocol allows", "PROXY TCP4 198.51.100.7 10.0.0.1 4242 25" + strings.Repeat(" ", 107-43) + "\r\n", "198.51.100.7:4242"},
		{"version 2", string(proxyV2(1, 0x21, body)), "[2001:db8::7]:61000"},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			conn, forwarder := proxyPair(t, time.Second)
			line, client, err := sentThrough(conn, forwarder, tt.header+"EHLO client.test\r\n")
			if err != nil {
				t.Fatalf("reading behind the header: %v", err)
			}
			if line != "EHLO client.test\r\n" {
				t.Fatalf("the session read %q, want the command that followed the header", line)
			}
			if client == nil || client.String() != tt.client {
				t.Fatalf("client address = %v, want %s", client, tt.client)
			}
		})
	}
}

func TestProxyHeadersThatKeepTheForwarderAddress(t *testing.T) {
	tests := []struct {
		name   string
		header string
	}{
		{"version 1 UNKNOWN", "PROXY UNKNOWN\r\n"},
		{"version 1 UNKNOWN, with what the forwarder knew", "PROXY UNKNOWN maybe ssl, IPv4 203.0.113.1\r\n"},
		{"version 2 LOCAL", string(proxyV2(0, 0x11, make([]byte, 12)))},
		{"version 2 PROXY, a family this server does not unpack", string(proxyV2(1, 0x00, nil))},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			conn, forwarder := proxyPair(t, time.Second)
			go func() {
				io.WriteString(forwarder, tt.header+"NOOP\r\n")
			}()
			line, err := bufio.NewReader(conn).ReadString('\n')
			if err != nil || line != "NOOP\r\n" {
				t.Fatalf("reading behind the header: %q, %v", line, err)
			}
			// The header named no client: the connection keeps the
			// forwarder's address (on a pipe both ends are "pipe").
			if conn.remote != nil {
				t.Fatalf("the header named the client %v", conn.remote)
			}
			if got, want := conn.RemoteAddr().String(), conn.Conn.RemoteAddr().String(); got != want {
				t.Fatalf("connection address = %s, want the forwarder's %s", got, want)
			}
		})
	}
}

func TestProxyHeadersThatAreRefused(t *testing.T) {
	tooLong := "PROXY TCP4 198.51.100.7 10.0.0.1 4242 25 " + strings.Repeat("x", 70) + "\r\n"

	tests := []struct {
		name   string
		header string
	}{
		{"a client that sends no header", "EHLO client.test\r\n"},
		{"the word alone", "PROXY\r\n"},
		{"another word first", "HELO TCP4 198.51.100.7 10.0.0.1 4242 25\r\n"},
		{"a field missing", "PROXY TCP4 198.51.100.7 10.0.0.1 4242\r\n"},
		{"a bad source address", "PROXY TCP4 999.51.100.7 10.0.0.1 4242 25\r\n"},
		{"an IPv6 address in a TCP4 header", "PROXY TCP4 2001:db8::7 10.0.0.1 4242 25\r\n"},
		{"an IPv4 address in a TCP6 header", "PROXY TCP6 198.51.100.7 2001:db8::1 4242 25\r\n"},
		{"a port out of range", "PROXY TCP4 198.51.100.7 10.0.0.1 70000 25\r\n"},
		{"a port that is not a number", "PROXY TCP4 198.51.100.7 10.0.0.1 25x 25\r\n"},
		{"longer than the protocol allows", tooLong},
		{"a line that never ends", strings.Repeat("x", 9000)},
		{"version 2 of another version", string(proxyV2(1, 0x11, make([]byte, 12)))[:12] + "\x30\x11\x00\x0c" + string(make([]byte, 12))},
		{"version 2 with another command", string(proxyV2(2, 0x11, make([]byte, 12)))},
		{"version 2 cut short", string(proxyV2(1, 0x21, nil)[:16]) + string(make([]byte, 10))},
		{"version 2, addresses shorter than the family has", string(proxyV2(1, 0x11, make([]byte, 8)))},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			conn, forwarder := proxyPair(t, time.Second)
			go func() {
				io.WriteString(forwarder, tt.header)
			}()
			buf := make([]byte, 64)
			if n, err := conn.Read(buf); err == nil {
				t.Fatalf("read %q behind a header that is no header", buf[:n])
			}
			// It stays refused, and does not read on.
			if n, err := conn.Read(buf); err == nil || n != 0 {
				t.Fatalf("second read = %d, %v; want the refusal again", n, err)
			}
		})
	}
}

func TestTheHeaderHasATimeLimit(t *testing.T) {
	forwarder, server := net.Pipe()
	defer forwarder.Close()
	defer server.Close()
	go func() {
		io.WriteString(forwarder, "PROXY T")
	}()

	start := time.Now()
	_, _, err := readProxyHeader(server, 80*time.Millisecond, time.Second)
	if err == nil {
		t.Fatal("a header that stops midway was taken")
	}
	if waited := time.Since(start); waited < 60*time.Millisecond || waited > 2*time.Second {
		t.Fatalf("waited %v for a header that stops midway, want the time given", waited)
	}
}

// The library set its deadline before the header was read, and reading the
// header replaced it: what follows must get the idle time, and not be cut off
// by the header's own limit.
func TestTheBytesBehindTheHeaderGetTheIdleTime(t *testing.T) {
	forwarder, server := net.Pipe()
	defer forwarder.Close()
	defer server.Close()
	go func() {
		io.WriteString(forwarder, "PROXY TCP4 198.51.100.7 10.0.0.1 4242 25\r\n")
		time.Sleep(60 * time.Millisecond)
		io.WriteString(forwarder, "EHLO client.test\r\n")
	}()

	_, r, err := readProxyHeader(server, 20*time.Millisecond, 2*time.Second)
	if err != nil {
		t.Fatalf("readProxyHeader() error = %v", err)
	}
	if line, err := r.ReadString('\n'); err != nil || line != "EHLO client.test\r\n" {
		t.Fatalf("command behind the header = %q, %v", line, err)
	}
}

// Reading the header when the connection is accepted would let a client
// that says nothing hold up every other connection for the whole timeout.
func TestAConnectionWithoutAHeaderDoesNotHoldUpTheNext(t *testing.T) {
	inner, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("listening: %v", err)
	}
	defer inner.Close()
	listener := &proxyListener{Listener: inner, idle: time.Second}

	silent, err := net.Dial("tcp", inner.Addr().String())
	if err != nil {
		t.Fatalf("dialing: %v", err)
	}
	defer silent.Close()
	first, err := listener.Accept()
	if err != nil {
		t.Fatalf("accepting the connection that says nothing: %v", err)
	}
	defer first.Close()

	// The next one is accepted, and read, while the first is still silent.
	talking, err := net.Dial("tcp", inner.Addr().String())
	if err != nil {
		t.Fatalf("dialing: %v", err)
	}
	defer talking.Close()
	go func() {
		io.WriteString(talking, "PROXY TCP4 198.51.100.7 10.0.0.1 4242 25\r\nEHLO client.test\r\n")
	}()
	second, err := listener.Accept()
	if err != nil {
		t.Fatalf("accepting the connection behind it: %v", err)
	}
	defer second.Close()
	if err := second.SetReadDeadline(time.Now().Add(2 * time.Second)); err != nil {
		t.Fatalf("setting a deadline: %v", err)
	}
	line, err := bufio.NewReader(second).ReadString('\n')
	if err != nil || line != "EHLO client.test\r\n" {
		t.Fatalf("the second connection read %q, %v", line, err)
	}
	if got, want := second.RemoteAddr().String(), "198.51.100.7:4242"; got != want {
		t.Fatalf("client address = %s, want %s", got, want)
	}
}

func TestProxyProtocolIsOffUnlessAsked(t *testing.T) {
	for _, value := range []string{"", "0", "off", "false", "no", "proxy"} {
		t.Setenv("PROXY_PROTOCOL", value)
		if proxyProtocol() {
			t.Errorf("PROXY_PROTOCOL=%q switched the protocol on", value)
		}
	}
	for _, value := range []string{"1", "on", "true", "yes", "v1", "V2", " On "} {
		t.Setenv("PROXY_PROTOCOL", value)
		if !proxyProtocol() {
			t.Errorf("PROXY_PROTOCOL=%q left the protocol off", value)
		}
	}
}

// The health check connects from the loopback address without a header; a
// line for it every half minute would bury the real ones. Others are said
// once in a while.
func TestProxyRefusalsAreLoggedForOthersThanTheHealthCheck(t *testing.T) {
	refused := errors.New("header not received")
	for _, ip := range []string{"127.0.0.1", "::1"} {
		proxyRefusalsLast = time.Time{}
		logProxyRefusal(&net.TCPAddr{IP: net.ParseIP(ip), Port: 40000}, refused)
		if !proxyRefusalsLast.IsZero() {
			t.Errorf("a connection from %s without a header was logged", ip)
		}
	}

	proxyRefusalsLast = time.Time{}
	logProxyRefusal(&net.TCPAddr{IP: net.ParseIP("172.18.0.1"), Port: 40000}, refused)
	first := proxyRefusalsLast
	if first.IsZero() {
		t.Fatal("a connection from the forwarder without a header was not logged")
	}
	logProxyRefusal(&net.TCPAddr{IP: net.ParseIP("172.18.0.1"), Port: 40001}, refused)
	if proxyRefusalsLast != first {
		t.Error("a second connection without a header was logged inside the interval")
	}
}
