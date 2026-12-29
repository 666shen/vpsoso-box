package gateway

import (
	"crypto/x509"
	"encoding/pem"
	"io/fs"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"
)

// CertInfo describes a TLS certificate managed by native Caddy that can be
// reused directly by sing-box (Hysteria2 / TUIC / AnyTLS) on UDP:443.
type CertInfo struct {
	Domain   string `json:"domain"`
	CertFile string `json:"certFile"`
	KeyFile  string `json:"keyFile"`
	Issuer   string `json:"issuer"`
	NotAfter int64  `json:"notAfter"`
	DaysLeft int    `json:"daysLeft"`
}

var defaultCaddyCertRoots = []string{
	"/var/lib/caddy/caddy/certificates",
	"/var/lib/caddy/.local/share/caddy/certificates",
	"/root/.local/share/caddy/certificates",
}

// ListCaddyCerts scans standard native Caddy certificate storage directories
// (or custom roots when provided) and returns valid cert/key pairs.
func ListCaddyCerts(roots ...string) []CertInfo {
	if len(roots) == 0 {
		roots = defaultCaddyCertRoots
	}
	byDomain := make(map[string]CertInfo)
	now := time.Now()

	for _, root := range roots {
		if _, err := os.Stat(root); err != nil {
			continue
		}
		_ = filepath.WalkDir(root, func(path string, d fs.DirEntry, err error) error {
			if err != nil || d.IsDir() || !strings.HasSuffix(d.Name(), ".crt") {
				return nil
			}
			keyPath := strings.TrimSuffix(path, ".crt") + ".key"
			if _, err := os.Stat(keyPath); err != nil {
				return nil
			}
			raw, err := os.ReadFile(path)
			if err != nil {
				return nil
			}
			block, _ := pem.Decode(raw)
			if block == nil {
				return nil
			}
			cert, err := x509.ParseCertificate(block.Bytes)
			if err != nil {
				return nil
			}
			domain := ""
			if len(cert.DNSNames) > 0 {
				domain = strings.ToLower(strings.TrimSpace(cert.DNSNames[0]))
			}
			if domain == "" {
				domain = strings.ToLower(strings.TrimSpace(cert.Subject.CommonName))
			}
			if domain == "" {
				domain = strings.TrimSuffix(d.Name(), ".crt")
			}
			issuer := cert.Issuer.CommonName
			if issuer == "" && len(cert.Issuer.Organization) > 0 {
				issuer = cert.Issuer.Organization[0]
			}
			days := int(cert.NotAfter.Sub(now).Hours() / 24)
			info := CertInfo{
				Domain:   domain,
				CertFile: path,
				KeyFile:  keyPath,
				Issuer:   issuer,
				NotAfter: cert.NotAfter.UnixMilli(),
				DaysLeft: days,
			}
			// Keep the certificate with the longest remaining validity per domain
			if prev, ok := byDomain[domain]; !ok || info.NotAfter > prev.NotAfter {
				byDomain[domain] = info
			}
			return nil
		})
	}

	out := make([]CertInfo, 0, len(byDomain))
	for _, c := range byDomain {
		out = append(out, c)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Domain < out[j].Domain })
	return out
}
