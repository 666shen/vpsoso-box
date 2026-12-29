package gateway

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestRenderNginxAndCaddyDualMode(t *testing.T) {
	req := ApplyRequest{
		ACMEEmail: "ops@vpsoso.com",
		Routes: []Route{
			{Domain: "decoy.vpsoso.com", Mode: ModeRealitySelf, BackendPort: 18443},
			{Domain: "neighbor.example.org", Mode: ModeRealityNeighbor, BackendPort: 18444},
			{Domain: "panel.vpsoso.com", Mode: ModeCaddyProxy, BackendPort: 6365, UseCFHeaders: true},
		},
	}

	ng, err := RenderNginxConfig(req)
	if err != nil {
		t.Fatalf("RenderNginxConfig failed: %v", err)
	}
	for _, want := range []string{
		"ssl_preread on;",
		"decoy.vpsoso.com",
		"reality_18443;",
		"neighbor.example.org",
		"reality_18444;",
		"panel.vpsoso.com",
		"caddy_https;",
		"default",
		"block_ban;",
		"server 127.0.0.1:18443;",
		"server 127.0.0.1:18444;",
		"server 127.0.0.1:444;",
		"/.well-known/acme-challenge/",
	} {
		if !strings.Contains(ng, want) {
			t.Errorf("nginx.conf missing %q\n%s", want, ng)
		}
	}

	cad, err := RenderCaddyfile(req)
	if err != nil {
		t.Fatalf("RenderCaddyfile failed: %v", err)
	}
	if !strings.Contains(cad, "email ops@vpsoso.com") {
		t.Errorf("Caddyfile missing email")
	}
	if !strings.Contains(cad, "decoy.vpsoso.com:444 {") || !strings.Contains(cad, "root * /var/www/vpsoso-decoy") {
		t.Errorf("Caddyfile missing reality_self decoy block:\n%s", cad)
	}
	if strings.Contains(cad, "neighbor.example.org") {
		t.Errorf("Caddyfile must NOT contain reality_neighbor domain:\n%s", cad)
	}
	if !strings.Contains(cad, "panel.vpsoso.com:444 {") || !strings.Contains(cad, "header_up X-Real-IP") {
		t.Errorf("Caddyfile missing CF proxy block:\n%s", cad)
	}
}

func TestRenderRejectsDuplicateAndInvalidDomains(t *testing.T) {
	if _, err := RenderNginxConfig(ApplyRequest{
		Routes: []Route{{Domain: "bad domain; rm -rf /", Mode: ModeCaddyProxy, BackendPort: 8080}},
	}); err == nil {
		t.Fatalf("expected error on invalid domain")
	}

	if _, err := RenderNginxConfig(ApplyRequest{
		Routes: []Route{
			{Domain: "dup.example.com", Mode: ModeRealitySelf, BackendPort: 18443},
			{Domain: "dup.example.com", Mode: ModeCaddyProxy, BackendPort: 8080},
		},
	}); err == nil {
		t.Fatalf("expected error on duplicate domain")
	}
}

func TestManagerApplyWritesDecoyAndConfigs(t *testing.T) {
	tmp := t.TempDir()
	ngPath := filepath.Join(tmp, "nginx.conf")
	cadPath := filepath.Join(tmp, "Caddyfile")
	decoyDir := filepath.Join(tmp, "decoy")

	m := NewManager(filepath.Join(tmp, "state"), ngPath, cadPath)
	rep, err := m.Apply(ApplyRequest{
		DecoyDir: decoyDir,
		Routes: []Route{
			{Domain: "self.example.com", Mode: ModeRealitySelf, BackendPort: 18443},
		},
	})
	if err != nil {
		t.Fatalf("Apply failed: %v", err)
	}
	if rep.RouteCount != 1 {
		t.Errorf("expected RouteCount=1, got %d", rep.RouteCount)
	}
	if _, err := os.Stat(filepath.Join(decoyDir, "index.html")); err != nil {
		t.Errorf("decoy index.html not created: %v", err)
	}
	if _, err := os.Stat(ngPath); err != nil {
		t.Errorf("nginx.conf not written: %v", err)
	}
	if _, err := os.Stat(cadPath); err != nil {
		t.Errorf("Caddyfile not written: %v", err)
	}
}
