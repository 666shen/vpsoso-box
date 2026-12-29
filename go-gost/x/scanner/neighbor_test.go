package scanner

import (
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"math/big"
	"net"
	"testing"
	"time"
)

func TestScanLocalTLS13Neighbor(t *testing.T) {
	// Start an in-process TLS 1.3 + h2 test server to verify real handshake scanning
	priv, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	tmpl := &x509.Certificate{
		SerialNumber: big.NewInt(1),
		Subject:      pkix.Name{CommonName: "edge.vpsoso-neighbor.test"},
		Issuer:       pkix.Name{CommonName: "Test CA"},
		DNSNames:     []string{"edge.vpsoso-neighbor.test", "*.wildcard.test"},
		NotBefore:    time.Now().Add(-time.Hour),
		NotAfter:     time.Now().Add(24 * time.Hour),
		KeyUsage:     x509.KeyUsageDigitalSignature,
		ExtKeyUsage:  []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth},
	}
	der, err := x509.CreateCertificate(rand.Reader, tmpl, tmpl, &priv.PublicKey, priv)
	if err != nil {
		t.Fatal(err)
	}
	cert := tls.Certificate{Certificate: [][]byte{der}, PrivateKey: priv}

	ln, err := tls.Listen("tcp", "127.0.0.1:0", &tls.Config{
		Certificates: []tls.Certificate{cert},
		MinVersion:   tls.VersionTLS13,
		NextProtos:   []string{"h2", "http/1.1"},
	})
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()

	go func() {
		for {
			c, err := ln.Accept()
			if err != nil {
				return
			}
			go func(conn net.Conn) {
				defer conn.Close()
				_ = conn.(*tls.Conn).Handshake()
			}(c)
		}
	}()

	res, err := Scan(context.Background(), ScanRequest{
		Targets:   []string{ln.Addr().String()},
		TimeoutMs: 2000,
	})
	if err != nil {
		t.Fatalf("Scan failed: %v", err)
	}
	if len(res.Neighbors) != 1 {
		t.Fatalf("expected 1 neighbor, got %d", len(res.Neighbors))
	}
	n := res.Neighbors[0]
	if n.Domain != "edge.vpsoso-neighbor.test" {
		t.Errorf("unexpected domain: %s", n.Domain)
	}
	if n.TLSVersion != "TLS 1.3" || n.ALPN != "h2" {
		t.Errorf("unexpected tls/alpn: %s / %s", n.TLSVersion, n.ALPN)
	}
	if n.Score < 90 {
		t.Errorf("expected score >= 90 for TLS1.3+h2 low-latency neighbor, got %d", n.Score)
	}
}

func TestPickCleanDomainsFiltersJunkAndWildcards(t *testing.T) {
	primary, all := pickCleanDomains(
		[]string{
			"*.duckdns.org",
			"tianyiproxy.duckdns.org",
			"216-167-114-48.sslip.io",
			"192.168.1.1",
			"*.example-shop.com",
			"my-xray-node.com",
			"blog.example-shop.com",
		},
		"example-shop.com",
	)
	if primary != "example-shop.com" {
		t.Fatalf("expected primary example-shop.com, got %q (all=%v)", primary, all)
	}
	for _, d := range all {
		if d == "tianyiproxy.duckdns.org" || d == "my-xray-node.com" || d == "192.168.1.1" || d == "216-167-114-48.sslip.io" {
			t.Errorf("junk domain leaked through filter: %q", d)
		}
	}
}

func TestExpandTargetsExcludesSelfAndRespectsCIDR(t *testing.T) {
	selfIP := net.ParseIP("216.167.113.233")
	addrs, nets := expandTargets([]string{"216.167.113.0/24"}, 443, 254, selfIP)
	if len(nets) != 1 {
		t.Fatalf("expected 1 allowed net, got %d", len(nets))
	}
	// /24 has 254 usable hosts (.1-.254), minus selfIP (.233) = 253
	if len(addrs) != 253 {
		t.Fatalf("expected 253 addresses excluding self IP, got %d", len(addrs))
	}
	for _, a := range addrs {
		if a == "216.167.113.233:443" {
			t.Fatalf("self IP should be excluded from scan targets")
		}
	}
	// Verify CIDR containment rejects external CDN IPs (e.g. www.python.org -> 151.101.64.223)
	if nets[0].Contains(net.ParseIP("151.101.64.223")) {
		t.Fatal("external CDN IP must not match target /24 subnet")
	}
	if !nets[0].Contains(net.ParseIP("216.167.113.88")) {
		t.Fatal("same-subnet IP should match target /24 subnet")
	}

	// Verify /21 expansion honors maxHosts=2048
	addrs21, nets21 := expandTargets([]string{"216.167.112.0/21"}, 443, 2048, selfIP)
	if len(nets21) != 1 || len(addrs21) < 2000 || len(addrs21) > 2048 {
		t.Fatalf("unexpected /21 expansion: nets=%d addrs=%d", len(nets21), len(addrs21))
	}
}

func TestScanRejectsHTTP11OnlyServer(t *testing.T) {
	priv, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	tmpl := &x509.Certificate{
		SerialNumber: big.NewInt(2),
		Subject:      pkix.Name{CommonName: "http11-only.vpsoso-neighbor.test"},
		Issuer:       pkix.Name{CommonName: "Test CA"},
		DNSNames:     []string{"http11-only.vpsoso-neighbor.test"},
		NotBefore:    time.Now().Add(-time.Hour),
		NotAfter:     time.Now().Add(24 * time.Hour),
		KeyUsage:     x509.KeyUsageDigitalSignature,
		ExtKeyUsage:  []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth},
	}
	der, err := x509.CreateCertificate(rand.Reader, tmpl, tmpl, &priv.PublicKey, priv)
	if err != nil {
		t.Fatal(err)
	}
	cert := tls.Certificate{Certificate: [][]byte{der}, PrivateKey: priv}

	ln, err := tls.Listen("tcp", "127.0.0.1:0", &tls.Config{
		Certificates: []tls.Certificate{cert},
		MinVersion:   tls.VersionTLS13,
		NextProtos:   []string{"http/1.1"},
	})
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()

	go func() {
		for {
			c, err := ln.Accept()
			if err != nil {
				return
			}
			go func(conn net.Conn) {
				defer conn.Close()
				_ = conn.(*tls.Conn).Handshake()
			}(c)
		}
	}()

	res, err := Scan(context.Background(), ScanRequest{
		Targets:   []string{ln.Addr().String()},
		TimeoutMs: 2000,
	})
	if err != nil {
		t.Fatalf("Scan failed: %v", err)
	}
	if len(res.Neighbors) != 0 {
		t.Fatalf("expected http/1.1-only neighbor to be rejected, got %+v", res.Neighbors)
	}
}
