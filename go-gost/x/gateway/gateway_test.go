package gateway

import (
	"archive/zip"
	"bytes"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/base64"
	"encoding/pem"
	"math/big"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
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
	m.validateNginx = func(string) error { return nil }
	m.validateCaddy = func(string) error { return nil }
	m.reloadServices = func() {}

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

func TestManagerApplyRollsBackOnValidationFailure(t *testing.T) {
	tmp := t.TempDir()
	ngPath := filepath.Join(tmp, "nginx.conf")
	cadPath := filepath.Join(tmp, "Caddyfile")
	decoyDir := filepath.Join(tmp, "decoy")

	const origNginx = "# previous valid nginx"
	const origCaddy = "# previous valid caddy"
	if err := os.WriteFile(ngPath, []byte(origNginx), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(cadPath, []byte(origCaddy), 0o644); err != nil {
		t.Fatal(err)
	}

	m := NewManager(filepath.Join(tmp, "state"), ngPath, cadPath)
	m.validateNginx = func(string) error { return os.ErrInvalid }
	m.validateCaddy = func(string) error { return nil }
	m.reloadServices = func() {}

	if _, err := m.Apply(ApplyRequest{
		DecoyDir: decoyDir,
		Routes: []Route{
			{Domain: "self.example.com", Mode: ModeRealitySelf, BackendPort: 18443},
		},
	}); err == nil {
		t.Fatalf("expected Apply to fail on validation error")
	}
	gotNg, _ := os.ReadFile(ngPath)
	gotCad, _ := os.ReadFile(cadPath)
	if string(gotNg) != origNginx || string(gotCad) != origCaddy {
		t.Fatalf("rollback failed: nginx=%q caddy=%q", string(gotNg), string(gotCad))
	}
	if _, err := os.Stat(ngPath + ".dryrun"); !os.IsNotExist(err) {
		t.Fatalf("expected staged dryrun nginx file to be cleaned up")
	}
}

func TestManagerApplyDryRunDoesNotTouchLiveConfigs(t *testing.T) {
	tmp := t.TempDir()
	ngPath := filepath.Join(tmp, "nginx.conf")
	cadPath := filepath.Join(tmp, "Caddyfile")
	decoyDir := filepath.Join(tmp, "decoy")
	origNginx := "# live nginx\n"
	origCaddy := "# live caddy\n"
	_ = os.WriteFile(ngPath, []byte(origNginx), 0o644)
	_ = os.WriteFile(cadPath, []byte(origCaddy), 0o644)

	reloaded := false
	validatedStaged := false
	m := NewManager(filepath.Join(tmp, "state"), ngPath, cadPath)
	m.validateNginx = func(p string) error {
		if strings.HasSuffix(p, ".dryrun") {
			validatedStaged = true
		}
		return nil
	}
	m.validateCaddy = func(string) error { return nil }
	m.reloadServices = func() { reloaded = true }

	st, err := m.Apply(ApplyRequest{
		DecoyDir: decoyDir,
		DryRun:   true,
		Routes: []Route{
			{Domain: "dry.example.com", Mode: ModeRealitySelf, BackendPort: 18443},
		},
	})
	if err != nil {
		t.Fatalf("DryRun Apply failed: %v", err)
	}
	if !validatedStaged {
		t.Fatalf("expected validation to run against staged .dryrun file")
	}
	if reloaded {
		t.Fatalf("DryRun must not reload services")
	}
	gotNg, _ := os.ReadFile(ngPath)
	gotCad, _ := os.ReadFile(cadPath)
	if string(gotNg) != origNginx || string(gotCad) != origCaddy {
		t.Fatalf("DryRun modified live files: nginx=%q caddy=%q", string(gotNg), string(gotCad))
	}
	if !strings.Contains(st.NginxConfig, "dry.example.com") || !strings.Contains(st.CaddyConfig, "dry.example.com") {
		t.Fatalf("expected DryRun response to include rendered preview configs")
	}
}

func TestListCaddyCertsDiscovery(t *testing.T) {
	tmp := t.TempDir()
	domDir := filepath.Join(tmp, "acme-v02", "hy2.vpsoso.com")
	if err := os.MkdirAll(domDir, 0o755); err != nil {
		t.Fatal(err)
	}
	priv, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	tmpl := &x509.Certificate{
		SerialNumber: big.NewInt(42),
		Subject:      pkix.Name{CommonName: "hy2.vpsoso.com"},
		Issuer:       pkix.Name{CommonName: "R11"},
		DNSNames:     []string{"hy2.vpsoso.com"},
		NotBefore:    time.Now().Add(-time.Hour),
		NotAfter:     time.Now().Add(80 * 24 * time.Hour),
	}
	der, err := x509.CreateCertificate(rand.Reader, tmpl, tmpl, &priv.PublicKey, priv)
	if err != nil {
		t.Fatal(err)
	}
	crtPEM := pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der})
	crtPath := filepath.Join(domDir, "hy2.vpsoso.com.crt")
	keyPath := filepath.Join(domDir, "hy2.vpsoso.com.key")
	if err := os.WriteFile(crtPath, crtPEM, 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(keyPath, []byte("dummy-key"), 0o600); err != nil {
		t.Fatal(err)
	}

	certs := ListCaddyCerts(tmp)
	if len(certs) != 1 {
		t.Fatalf("expected 1 cert, got %d", len(certs))
	}
	if certs[0].Domain != "hy2.vpsoso.com" || certs[0].CertFile != crtPath || certs[0].KeyFile != keyPath {
		t.Errorf("unexpected cert info: %+v", certs[0])
	}
	if certs[0].DaysLeft < 70 {
		t.Errorf("expected DaysLeft >= 70, got %d", certs[0].DaysLeft)
	}
}

func TestManagerApplySyncsCustomDecoyArchiveAndPerTemplateRoot(t *testing.T) {
	tmp := t.TempDir()
	ngPath := filepath.Join(tmp, "nginx.conf")
	cadPath := filepath.Join(tmp, "Caddyfile")
	decoyDir := filepath.Join(tmp, "decoy")

	var buf bytes.Buffer
	zw := zip.NewWriter(&buf)
	w, err := zw.Create("index.html")
	if err != nil {
		t.Fatal(err)
	}
	_, _ = w.Write([]byte("<h1>Custom AI Model Mirror</h1>"))
	w2, err := zw.Create("assets/style.css")
	if err != nil {
		t.Fatal(err)
	}
	_, _ = w2.Write([]byte("body{margin:0}"))
	if err := zw.Close(); err != nil {
		t.Fatal(err)
	}
	archiveB64 := base64.StdEncoding.EncodeToString(buf.Bytes())

	m := NewManager(filepath.Join(tmp, "state"), ngPath, cadPath)
	m.validateNginx = func(string) error { return nil }
	m.validateCaddy = func(string) error { return nil }
	m.reloadServices = func() {}

	_, err = m.Apply(ApplyRequest{
		DecoyDir: decoyDir,
		Routes: []Route{
			{Domain: "custom.vpsoso.com", Mode: ModeRealitySelf, BackendPort: 18443, DecoyTemplate: "custom_mirror"},
		},
		DecoyArchives: map[string]string{
			"custom_mirror": archiveB64,
		},
	})
	if err != nil {
		t.Fatalf("Apply with DecoyArchives failed: %v", err)
	}

	gotHTML, err := os.ReadFile(filepath.Join(decoyDir, "custom_mirror", "index.html"))
	if err != nil || !strings.Contains(string(gotHTML), "Custom AI Model Mirror") {
		t.Fatalf("expected extracted custom decoy index.html, got %q err=%v", string(gotHTML), err)
	}
	gotCSS, err := os.ReadFile(filepath.Join(decoyDir, "custom_mirror", "assets", "style.css"))
	if err != nil || string(gotCSS) != "body{margin:0}" {
		t.Fatalf("expected extracted custom decoy css, got %q err=%v", string(gotCSS), err)
	}

	cad, err := os.ReadFile(cadPath)
	if err != nil {
		t.Fatal(err)
	}
	wantRoot := "root * " + filepath.Join(decoyDir, "custom_mirror")
	if !strings.Contains(string(cad), wantRoot) {
		t.Fatalf("Caddyfile missing per-template root %q:\n%s", wantRoot, string(cad))
	}
	if strings.Contains(string(cad), "huggingface.co") {
		t.Fatalf("custom template Caddyfile should NOT include ai_hub huggingface redirects:\n%s", string(cad))
	}
}

func TestRenderRealBusinessSiteAsRealityDecoy(t *testing.T) {
	req := ApplyRequest{
		Routes: []Route{
			{
				Domain:       "blog.vpsoso.com",
				Mode:         ModeRealitySelf,
				BackendPort:  18443,
				ProxyPort:    3000,
				UseCFHeaders: true,
			},
			{
				Domain:        "video.vpsoso.com",
				Mode:          ModeRealitySelf,
				BackendPort:   18444,
				DecoyTemplate: "video_stream",
			},
		},
	}

	ng, err := RenderNginxConfig(req)
	if err != nil {
		t.Fatalf("RenderNginxConfig failed: %v", err)
	}
	if !strings.Contains(ng, "blog.vpsoso.com") || !strings.Contains(ng, "reality_18443;") {
		t.Fatalf("expected Nginx SNI routing to Xray reality_18443:\n%s", ng)
	}

	cad, err := RenderCaddyfile(req)
	if err != nil {
		t.Fatalf("RenderCaddyfile failed: %v", err)
	}
	if !strings.Contains(cad, "blog.vpsoso.com:444 {") || !strings.Contains(cad, "reverse_proxy 127.0.0.1:3000") || !strings.Contains(cad, "CF-Connecting-IP") {
		t.Fatalf("expected Caddyfile to reverse_proxy real site 127.0.0.1:3000:\n%s", cad)
	}
	if !strings.Contains(cad, "video.vpsoso.com:444 {") || !strings.Contains(cad, "root * /var/www/vpsoso-decoy/video_stream") {
		t.Fatalf("expected video_stream decoy root in Caddyfile:\n%s", cad)
	}
	for _, tpl := range []string{"ai_hub", "video_stream", "tech_blog", "cloud_status", "minimal"} {
		if html := DecoyHTMLForTemplate(tpl); !strings.Contains(html, "<!DOCTYPE html>") {
			t.Errorf("template %s returned invalid HTML", tpl)
		}
	}
}
