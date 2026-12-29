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
