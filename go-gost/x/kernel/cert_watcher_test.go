package kernel

import (
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestExtractCertPathsFromConfig(t *testing.T) {
	singboxCfg := `{
		"inbounds": [
			{
				"type": "anytls",
				"tls": {
					"enabled": true,
					"certificate_path": "/var/lib/caddy/certificates/acme/example.com/example.com.crt",
					"key_path": "/var/lib/caddy/certificates/acme/example.com/example.com.key"
				}
			}
		]
	}`
	got := extractCertPathsFromConfig(singboxCfg)
	if len(got) != 2 {
		t.Fatalf("expected 2 sing-box cert paths, got %v", got)
	}

	xrayCfg := `{
		"inbounds": [
			{
				"streamSettings": {
					"tlsSettings": {
						"certificates": [
							{
								"certificateFile": "/var/lib/caddy/certificates/acme/a.com/a.com.crt",
								"keyFile": "/var/lib/caddy/certificates/acme/a.com/a.com.key"
							}
						]
					}
				}
			}
		]
	}`
	gotXray := extractCertPathsFromConfig(xrayCfg)
	if len(gotXray) != 2 {
		t.Fatalf("expected 2 xray cert paths, got %v", gotXray)
	}
}

func TestCertWatcherDetectsRenewedCertificate(t *testing.T) {
	tmp := t.TempDir()
	crt := filepath.Join(tmp, "site.crt")
	key := filepath.Join(tmp, "site.key")
	if err := os.WriteFile(crt, []byte("cert-v1"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(key, []byte("key-v1"), 0o600); err != nil {
		t.Fatal(err)
	}
	past := time.Now().Add(-10 * time.Second)
	_ = os.Chtimes(crt, past, past)
	_ = os.Chtimes(key, past, past)

	m := NewManager(filepath.Join(tmp, "kernels"))
	m.instances["singbox"] = &instance{
		req: ApplyRequest{
			Type:    "singbox",
			Enabled: true,
			Files: []File{
				{
					Name:    "config.json",
					Content: `{"inbounds":[{"type":"anytls","tls":{"certificate_path":"` + crt + `","key_path":"` + key + `"}}]}`,
				},
			},
		},
		logs: &logRing{},
	}

	oldStable := certStableAge
	certStableAge = 0
	t.Cleanup(func() { certStableAge = oldStable })

	stamps := make(map[string]certFileStamp)
	// Initial baseline must not trigger reload.
	if reloaded := m.checkCertChanges(stamps, false); len(reloaded) != 0 {
		t.Fatalf("initial baseline should not reload, got %v", reloaded)
	}
	// Unchanged files must not trigger reload.
	if reloaded := m.checkCertChanges(stamps, true); len(reloaded) != 0 {
		t.Fatalf("unchanged files should not reload, got %v", reloaded)
	}

	// Simulate Caddy renewing the certificate on disk.
	if err := os.WriteFile(crt, []byte("cert-v2-renewed"), 0o600); err != nil {
		t.Fatal(err)
	}
	// Control("restart") will attempt to start processes (none configured in this mock, so it succeeds cleanly).
	reloaded := m.checkCertChanges(stamps, true)
	if len(reloaded) != 1 || reloaded[0] != "singbox" {
		t.Fatalf("expected singbox reload on cert renewal, got %v", reloaded)
	}
	// Next tick without further changes must NOT reload again.
	if again := m.checkCertChanges(stamps, true); len(again) != 0 {
		t.Fatalf("should not reload twice for same renewal, got %v", again)
	}
}
