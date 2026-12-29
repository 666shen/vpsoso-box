package handler

import (
	"path/filepath"
	"testing"
	"time"

	"go-backend/internal/kernel"
	"go-backend/internal/store/model"
	"go-backend/internal/store/repo"
)

func openGatewayTestHandler(t *testing.T) (*Handler, *repo.Repository) {
	t.Helper()
	r, err := repo.Open(filepath.Join(t.TempDir(), "gateway.db"))
	if err != nil {
		t.Fatalf("open repo: %v", err)
	}
	t.Cleanup(func() { _ = r.Close() })
	return New(r, "test-jwt-secret"), r
}

func TestReuse443SharePortAndLoopbackDirectEndpoint(t *testing.T) {
	h, r := openGatewayTestHandler(t)
	now := time.Now().UnixMilli()

	node := &model.Node{
		Name:     "us-west-1",
		Secret:   "sec-443",
		ServerIP: "198.51.100.10",
		Status:   1,
	}
	if err := r.DB().Create(node).Error; err != nil {
		t.Fatal(err)
	}
	nk := &model.NodeKernel{
		NodeID:      node.ID,
		KernelType:  kernel.TypeXray,
		Version:     "latest",
		Status:      "running",
		Enabled:     1,
		CreatedTime: now,
		UpdatedTime: now,
	}
	if err := r.DB().Create(nk).Error; err != nil {
		t.Fatal(err)
	}

	// Create a Reality inbound listening on loopback 127.0.0.1:18443 with Reuse443=1
	in := kernel.Inbound{
		Protocol:  kernel.ProtocolVLESS,
		Listen:    "127.0.0.1",
		Port:      18443,
		Settings:  kernel.Settings{Flow: kernel.FlowVision},
		Transport: kernel.Transport{Type: kernel.TransportTCP},
		Security: kernel.Security{
			Type:        kernel.SecurityReality,
			SNI:         "decoy.vpsoso.com",
			RealityDest: "127.0.0.1:444",
		},
	}
	if err := kernel.Normalize(kernel.TypeXray, &in); err != nil {
		t.Fatal(err)
	}
	row := model.NodeInbound{
		KernelID:    nk.ID,
		NodeID:      node.ID,
		Name:        "美西-443复用",
		Enabled:     1,
		Reuse443:    1,
		RealityMode: "self",
		CreatedTime: now,
		UpdatedTime: now,
	}
	if err := applyInboundToModel(in, &row); err != nil {
		t.Fatal(err)
	}
	if err := r.CreateNodeInbound(&row); err != nil {
		t.Fatal(err)
	}

	endpoints, kinds := h.inboundEndpoints([]model.NodeInbound{row})
	if len(endpoints) != 1 {
		t.Fatalf("expected 1 direct endpoint for Reuse443 loopback inbound, got %d", len(endpoints))
	}
	if kinds[0] != "direct" {
		t.Errorf("expected kind=direct, got %s", kinds[0])
	}
	if endpoints[0].Port != 443 {
		t.Errorf("expected public share port to be rewritten to 443, got %d", endpoints[0].Port)
	}
	if endpoints[0].Host != "198.51.100.10" {
		t.Errorf("expected host 198.51.100.10, got %s", endpoints[0].Host)
	}
}

func TestGatewayRouteRepositoryCRUD(t *testing.T) {
	_, r := openGatewayTestHandler(t)
	now := time.Now().UnixMilli()

	route := &model.GatewayRoute{
		NodeID:        1,
		InboundID:     42,
		Domain:        "DECOY.VPSOSO.COM",
		Mode:          model.GatewayModeRealitySelf,
		BackendPort:   18443,
		DecoyTemplate: "ai_hub",
		Enabled:       1,
		CreatedTime:   now,
		UpdatedTime:   now,
	}
	if err := r.SaveGatewayRoute(route); err != nil {
		t.Fatalf("SaveGatewayRoute failed: %v", err)
	}
	got, err := r.GetGatewayRouteByNodeDomain(1, "decoy.vpsoso.com")
	if err != nil || got == nil {
		t.Fatalf("GetGatewayRouteByNodeDomain failed: %v", err)
	}
	if got.Domain != "decoy.vpsoso.com" || got.BackendPort != 18443 {
		t.Errorf("unexpected route: %+v", got)
	}

	if err := r.DeleteGatewayRoutesByInbound(42); err != nil {
		t.Fatalf("DeleteGatewayRoutesByInbound failed: %v", err)
	}
	after, err := r.GetGatewayRouteByInbound(42)
	if err != nil || after != nil {
		t.Fatalf("expected route deleted, got %+v err=%v", after, err)
	}
}

func TestMergeUniqueUnlockTagsPreservesCustomTags(t *testing.T) {
	got := mergeUniqueTags(
		[]string{"美西家宽", "OpenAI-HK", "NF-Orig", "主力"},
		[]string{"OpenAI-US", "Claude", "NF-Full", "TK-US"},
	)
	want := []string{"美西家宽", "主力", "OpenAI-US", "Claude", "NF-Full", "TK-US"}
	if len(got) != len(want) {
		t.Fatalf("expected %v, got %v", want, got)
	}
	for i := range want {
		if got[i] != want[i] {
			t.Errorf("tag[%d]: expected %q, got %q", i, want[i], got[i])
		}
	}
}

func TestUDP443Hysteria2CoexistsWithTCP443Reality(t *testing.T) {
	h, r := openGatewayTestHandler(t)
	now := time.Now().UnixMilli()

	node := &model.Node{Name: "jp-edge", Secret: "sec-jp", ServerIP: "203.0.113.20", Status: 1}
	if err := r.DB().Create(node).Error; err != nil {
		t.Fatal(err)
	}
	sb := &model.NodeKernel{
		NodeID: node.ID, KernelType: kernel.TypeSingbox, Version: "latest",
		Status: "running", Enabled: 1, CreatedTime: now, UpdatedTime: now,
	}
	if err := r.DB().Create(sb).Error; err != nil {
		t.Fatal(err)
	}
	hy2 := kernel.Inbound{
		Protocol: kernel.ProtocolHysteria2,
		Listen:   "::",
		Port:     443,
		Security: kernel.Security{
			Type:     kernel.SecurityTLS,
			SNI:      "hy2.vpsoso.com",
			CertMode: kernel.CertModeFile,
			CertFile: "/var/lib/caddy/caddy/certificates/acme/hy2.vpsoso.com/hy2.vpsoso.com.crt",
			KeyFile:  "/var/lib/caddy/caddy/certificates/acme/hy2.vpsoso.com/hy2.vpsoso.com.key",
		},
	}
	if err := kernel.Normalize(kernel.TypeSingbox, &hy2); err != nil {
		t.Fatal(err)
	}
	row := model.NodeInbound{
		KernelID: sb.ID, NodeID: node.ID, Name: "日本-Hy2-UDP443",
		Enabled: 1, Reuse443: 1, CreatedTime: now, UpdatedTime: now,
	}
	if err := applyInboundToModel(hy2, &row); err != nil {
		t.Fatal(err)
	}
	if err := r.CreateNodeInbound(&row); err != nil {
		t.Fatal(err)
	}

	endpoints, _ := h.inboundEndpoints([]model.NodeInbound{row})
	if len(endpoints) != 1 || endpoints[0].Port != 443 {
		t.Fatalf("expected 1 UDP:443 endpoint, got %+v", endpoints)
	}
}
