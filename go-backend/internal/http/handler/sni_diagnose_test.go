package handler

import (
	"bytes"
	"context"
	"crypto/tls"
	"encoding/json"
	"net"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"go-backend/internal/kernel"
	"go-backend/internal/store/model"
)

func TestIsCloudflareIP(t *testing.T) {
	if !isCloudflareIP(net.ParseIP("104.21.15.88")) {
		t.Fatal("expected 104.21.15.88 to match Cloudflare IPv4 CIDR")
	}
	if !isCloudflareIP(net.ParseIP("172.67.182.10")) {
		t.Fatal("expected 172.67.182.10 to match Cloudflare IPv4 CIDR")
	}
	if !isCloudflareIP(net.ParseIP("2606:4700:3030::6815:1001")) {
		t.Fatal("expected 2606:4700:: to match Cloudflare IPv6 CIDR")
	}
	if isCloudflareIP(net.ParseIP("8.8.8.8")) {
		t.Fatal("did not expect 8.8.8.8 to match Cloudflare CIDR")
	}
}

func TestInspectRealitySNIBlocksCloudflareAndOldTLS(t *testing.T) {
	origResolve := sniResolveIPs
	origProbe := sniProbeTLS
	t.Cleanup(func() {
		sniResolveIPs = origResolve
		sniProbeTLS = origProbe
	})

	h, _ := setupLatencyHandler(t, "")

	// 1. Cloudflare orange-cloud domain is blocked
	sniResolveIPs = func(_ context.Context, _ string) ([]net.IP, error) {
		return []net.IP{net.ParseIP("104.21.10.5")}, nil
	}
	sniProbeTLS = func(_ context.Context, _ string) (uint16, string, int64, error) {
		return tls.VersionTLS13, "h2", 25, nil
	}
	res := h.inspectRealitySNI(context.Background(), "cf-site.example.com", 0, "real")
	if res.OK || !res.BehindCloudflare {
		t.Fatalf("expected Cloudflare domain blocked, got %+v", res)
	}

	// 2. Non-CF domain with TLS 1.2 only is blocked
	sniResolveIPs = func(_ context.Context, _ string) ([]net.IP, error) {
		return []net.IP{net.ParseIP("93.184.216.34")}, nil
	}
	sniProbeTLS = func(_ context.Context, _ string) (uint16, string, int64, error) {
		return tls.VersionTLS12, "http/1.1", 40, nil
	}
	res = h.inspectRealitySNI(context.Background(), "legacy.example.com", 0, "manual")
	if res.OK || res.TLS13 {
		t.Fatalf("expected TLS 1.2 domain blocked, got %+v", res)
	}

	// 3. Clean non-CF TLS 1.3 + H2 domain passes
	sniProbeTLS = func(_ context.Context, _ string) (uint16, string, int64, error) {
		return tls.VersionTLS13, "h2", 18, nil
	}
	res = h.inspectRealitySNI(context.Background(), "yahoo.com", 0, "manual")
	if !res.OK || res.BehindCloudflare || !res.TLS13 || !res.H2 {
		t.Fatalf("expected clean TLS1.3+H2 domain to pass, got %+v", res)
	}
}

func TestInboundDiagnoseDetectsShadowrocketAndOfflineIssues(t *testing.T) {
	origResolve := sniResolveIPs
	origProbe := sniProbeTLS
	origReach := reachDial
	t.Cleanup(func() {
		sniResolveIPs = origResolve
		sniProbeTLS = origProbe
		reachDial = origReach
	})

	sniResolveIPs = func(_ context.Context, _ string) ([]net.IP, error) {
		return []net.IP{net.ParseIP("93.184.216.34")}, nil
	}
	sniProbeTLS = func(_ context.Context, _ string) (uint16, string, int64, error) {
		return tls.VersionTLS13, "h2", 15, nil
	}
	reachDial = func(_ context.Context, _ string) (net.Conn, error) {
		c1, c2 := net.Pipe()
		_ = c2.Close()
		return c1, nil
	}

	h, r := setupLatencyHandler(t, "")
	now := time.Now().UnixMilli()
	node := model.Node{Name: "diag-node", Secret: "sec-diag", ServerIP: "198.51.100.22", Status: 1}
	if err := r.DB().Create(&node).Error; err != nil {
		t.Fatal(err)
	}
	nk := model.NodeKernel{
		NodeID: node.ID, KernelType: kernel.TypeXray, Version: "v26.9.8",
		Status: kernelStatusRunning, Enabled: 1, CreatedTime: now, UpdatedTime: now,
	}
	if err := r.DB().Create(&nk).Error; err != nil {
		t.Fatal(err)
	}
	inRow := model.NodeInbound{
		NodeID: node.ID, KernelID: nk.ID, Name: "diag-reality",
		Protocol: kernel.ProtocolVLESS, Listen: "::", Port: 8443,
		Security: `{"type":"reality","sni":"yahoo.com","realityDest":"yahoo.com:443"}`,
		Enabled:  1, CreatedTime: now, UpdatedTime: now,
	}
	if err := r.DB().Create(&inRow).Error; err != nil {
		t.Fatal(err)
	}

	body, _ := json.Marshal(map[string]int64{"id": inRow.ID})
	req := httptest.NewRequest(http.MethodPost, "/api/v1/inbound/diagnose", bytes.NewReader(body))
	w := httptest.NewRecorder()
	h.inboundDiagnose(w, req)

	var resp struct {
		Code int                   `json:"code"`
		Data inboundDiagnoseReport `json:"data"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
		t.Fatalf("decode diagnose response: %v (%s)", err, w.Body.String())
	}
	if resp.Code != 0 || len(resp.Data.Steps) != 5 {
		t.Fatalf("expected 5 diagnose steps, got code=%d steps=%d", resp.Code, len(resp.Data.Steps))
	}
	if resp.Data.Steps[3].Status != "warn" {
		t.Fatalf("expected Xray v26.9.8 Shadowrocket warning on step 4, got %+v", resp.Data.Steps[3])
	}
}
