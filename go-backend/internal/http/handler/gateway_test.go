package handler

import (
	"archive/zip"
	"bytes"
	"encoding/base64"
	"encoding/json"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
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

func TestDeletingRealityInboundPreservesSelfDecoySite(t *testing.T) {
	h, r := setupLatencyHandler(t, "")
	now := time.Now().UnixMilli()
	node := model.Node{Name: "66yun", Secret: "gw-test-preserve", ServerIP: "216.167.113.233", Status: 1}
	if err := r.DB().Create(&node).Error; err != nil {
		t.Fatal(err)
	}

	// 1. User creates a standalone self-hosted decoy site in 443 Gateway.
	decoy := model.GatewayRoute{
		NodeID:        node.ID,
		InboundID:     0,
		Domain:        "ceshi.tkdong.com",
		Mode:          model.GatewayModeRealitySelf,
		BackendPort:   444,
		DecoyTemplate: "ai_hub",
		Remark:        "reality伪装",
		Enabled:       1,
		CreatedTime:   now,
		UpdatedTime:   now,
	}
	if err := r.SaveGatewayRoute(&decoy); err != nil {
		t.Fatal(err)
	}

	// 2. A VLESS+Reality inbound adopts this decoy domain.
	_ = h.syncInboundGatewayRoute(node.ID, 42, true, true, "self", "ceshi.tkdong.com", 8443, "66yun-Reality")
	bound, err := r.GetGatewayRouteByNodeDomain(node.ID, "ceshi.tkdong.com")
	if err != nil || bound == nil || bound.InboundID != 42 || bound.BackendPort != 8443 {
		t.Fatalf("expected decoy to be adopted by inbound 42 on port 8443, got %+v", bound)
	}

	// 3. Deleting the VLESS+Reality inbound MUST NOT delete the self-hosted decoy site;
	// it must release it back to standalone Caddy HTTPS (:444) with InboundID=0.
	h.cleanupInboundGatewayRoute(node.ID, 42)
	preserved, err := r.GetGatewayRouteByNodeDomain(node.ID, "ceshi.tkdong.com")
	if err != nil || preserved == nil {
		t.Fatalf("self-hosted decoy site ceshi.tkdong.com was wrongly deleted on inbound removal!")
	}
	if preserved.InboundID != 0 || preserved.BackendPort != 444 || preserved.Mode != model.GatewayModeRealitySelf {
		t.Fatalf("expected preserved standalone decoy on :444, got %+v", preserved)
	}

	// 4. Conversely, deleting a temporary neighbor SNI inbound DOES delete its neighbor route.
	_ = h.syncInboundGatewayRoute(node.ID, 43, true, true, "neighbor", "neighbor.example.com", 8444, "66yun-Neighbor")
	h.cleanupInboundGatewayRoute(node.ID, 43)
	gone, _ := r.GetGatewayRouteByNodeDomain(node.ID, "neighbor.example.com")
	if gone != nil {
		t.Fatalf("expected temporary neighbor route to be cleaned up, got %+v", gone)
	}
}

func postJSONHandler(t *testing.T, fn http.HandlerFunc, body interface{}) map[string]interface{} {
	t.Helper()
	raw, err := json.Marshal(body)
	if err != nil {
		t.Fatal(err)
	}
	req := httptest.NewRequest(http.MethodPost, "/", bytes.NewReader(raw))
	rec := httptest.NewRecorder()
	fn(rec, req)
	var out map[string]interface{}
	if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
		t.Fatalf("decode response %q: %v", rec.Body.String(), err)
	}
	return out
}

func TestInboundToggleAndBatchDeleteGatewayLinkage(t *testing.T) {
	h, r := setupLatencyHandler(t, "")
	now := time.Now().UnixMilli()
	node := model.Node{Name: "jp-link", Secret: "sec-link", ServerIP: "198.51.100.22", Status: 1}
	if err := r.DB().Create(&node).Error; err != nil {
		t.Fatal(err)
	}
	nk := model.NodeKernel{
		NodeID: node.ID, KernelType: kernel.TypeXray, Version: "latest",
		Status: "running", Enabled: 1, CreatedTime: now, UpdatedTime: now,
	}
	if err := r.DB().Create(&nk).Error; err != nil {
		t.Fatal(err)
	}

	makeInbound := func(name string, port int, sni, mode string) model.NodeInbound {
		in := kernel.Inbound{
			Protocol:  kernel.ProtocolVLESS,
			Listen:    "127.0.0.1",
			Port:      port,
			Settings:  kernel.Settings{Flow: kernel.FlowVision},
			Transport: kernel.Transport{Type: kernel.TransportTCP},
			Security: kernel.Security{
				Type:        kernel.SecurityReality,
				SNI:         sni,
				RealityDest: "127.0.0.1:444",
			},
		}
		if err := kernel.Normalize(kernel.TypeXray, &in); err != nil {
			t.Fatal(err)
		}
		row := model.NodeInbound{
			KernelID: nk.ID, NodeID: node.ID, Name: name,
			Enabled: 1, Reuse443: 1, RealityMode: mode,
			CreatedTime: now, UpdatedTime: now,
		}
		if err := applyInboundToModel(in, &row); err != nil {
			t.Fatal(err)
		}
		if err := r.CreateNodeInbound(&row); err != nil {
			t.Fatal(err)
		}
		_ = h.syncInboundGatewayRoute(node.ID, row.ID, true, true, mode, sni, port, name)
		return row
	}

	selfIn := makeInbound("self-node", 18443, "decoy.vpsoso.com", "self")
	nbrIn := makeInbound("nbr-node", 18444, "nbr.example.com", "neighbor")

	// 1. Toggling OFF reality_self switches route BackendPort to Caddy :444 and keeps Enabled=1
	postJSONHandler(t, h.inboundToggle, map[string]interface{}{"id": selfIn.ID, "enabled": false})
	selfRoute, _ := r.GetGatewayRouteByInbound(selfIn.ID)
	if selfRoute == nil || selfRoute.Enabled != 1 || selfRoute.BackendPort != 444 {
		t.Fatalf("expected disabled self inbound to keep decoy live on :444, got %+v", selfRoute)
	}

	// 2. Toggling ON reality_self restores BackendPort back to 18443
	postJSONHandler(t, h.inboundToggle, map[string]interface{}{"id": selfIn.ID, "enabled": true})
	selfRoute, _ = r.GetGatewayRouteByInbound(selfIn.ID)
	if selfRoute == nil || selfRoute.Enabled != 1 || selfRoute.BackendPort != 18443 {
		t.Fatalf("expected re-enabled self inbound to restore port 18443, got %+v", selfRoute)
	}

	// 3. Batch toggling OFF neighbor disables its route
	postJSONHandler(t, h.inboundBatchToggle, map[string]interface{}{"ids": []int64{nbrIn.ID}, "enabled": false})
	nbrRoute, _ := r.GetGatewayRouteByInbound(nbrIn.ID)
	if nbrRoute == nil || nbrRoute.Enabled != 0 {
		t.Fatalf("expected disabled neighbor inbound to disable route, got %+v", nbrRoute)
	}

	// 4. Attempting to delete a gateway route still bound to an active Reuse443 inbound is blocked
	delRes := postJSONHandler(t, h.gatewayRouteDelete, map[string]interface{}{"id": selfRoute.ID})
	if code, _ := delRes["code"].(float64); code == 0 {
		t.Fatalf("expected gatewayRouteDelete to reject deleting route bound to active inbound, got %v", delRes)
	}

	// 5. Batch-deleting both inbounds preserves reality_self standalone on :444 and deletes reality_neighbor
	postJSONHandler(t, h.inboundBatchDelete, map[string]interface{}{"ids": []int64{selfIn.ID, nbrIn.ID}})
	preserved, _ := r.GetGatewayRouteByNodeDomain(node.ID, "decoy.vpsoso.com")
	if preserved == nil || preserved.InboundID != 0 || preserved.BackendPort != 444 || preserved.Enabled != 1 {
		t.Fatalf("expected batch delete to preserve standalone decoy on :444, got %+v", preserved)
	}
	if gone, _ := r.GetGatewayRouteByNodeDomain(node.ID, "nbr.example.com"); gone != nil {
		t.Fatalf("expected batch delete to remove neighbor route, got %+v", gone)
	}

	// 6. Now that decoy is standalone (InboundID=0), deleting it explicitly in 443 Gateway succeeds
	delStandalone := postJSONHandler(t, h.gatewayRouteDelete, map[string]interface{}{"id": preserved.ID})
	if code, _ := delStandalone["code"].(float64); code != 0 {
		t.Fatalf("expected deleting standalone decoy to succeed, got %v", delStandalone)
	}
}

func TestGatewayRouteSaveDefaultPortAndDeleteNodeCascade(t *testing.T) {
	h, r := setupLatencyHandler(t, "")
	node := model.Node{Name: "cascade-node", Secret: "sec-cas", ServerIP: "198.51.100.33", Status: 1}
	if err := r.DB().Create(&node).Error; err != nil {
		t.Fatal(err)
	}

	// 1. Saving standalone reality_self with backendPort=0 auto-fills Caddy HTTPS port (444)
	res := postJSONHandler(t, h.gatewayRouteSave, map[string]interface{}{
		"nodeId":      node.ID,
		"domain":      "standalone.vpsoso.com",
		"mode":        model.GatewayModeRealitySelf,
		"backendPort": 0,
	})
	if code, _ := res["code"].(float64); code != 0 {
		t.Fatalf("expected gatewayRouteSave with backendPort=0 for reality_self to succeed, got %v", res)
	}
	route, _ := r.GetGatewayRouteByNodeDomain(node.ID, "standalone.vpsoso.com")
	if route == nil || route.BackendPort != 444 {
		t.Fatalf("expected default backendPort=444, got %+v", route)
	}

	// 2. DeleteNodeCascade cleans up both node_gateway and node_gateway_route
	if err := r.DeleteNodeCascade(node.ID); err != nil {
		t.Fatalf("DeleteNodeCascade failed: %v", err)
	}
	if gw, _ := r.GetNodeGateway(node.ID); gw != nil {
		t.Fatalf("expected node_gateway cleaned on DeleteNodeCascade, got %+v", gw)
	}
	if routes, _ := r.ListGatewayRoutes(node.ID); len(routes) != 0 {
		t.Fatalf("expected node_gateway_route cleaned on DeleteNodeCascade, got %+v", routes)
	}
}

func TestDisablingReuse443RestoresPublicListen(t *testing.T) {
	h, r := setupLatencyHandler(t, "")
	now := time.Now().UnixMilli()
	node := model.Node{Name: "unreuse-node", Secret: "sec-unreuse", ServerIP: "198.51.100.44", Status: 1}
	if err := r.DB().Create(&node).Error; err != nil {
		t.Fatal(err)
	}
	nk := model.NodeKernel{
		NodeID: node.ID, KernelType: kernel.TypeXray, Version: "latest",
		Status: "running", Enabled: 1, CreatedTime: now, UpdatedTime: now,
	}
	if err := r.DB().Create(&nk).Error; err != nil {
		t.Fatal(err)
	}

	// Create Reuse443=true reality_self inbound -> Listen locked to 127.0.0.1
	createRes := postJSONHandler(t, h.inboundCreate, map[string]interface{}{
		"nodeId":      node.ID,
		"kernelType":  kernel.TypeXray,
		"name":        "reality-443",
		"protocol":    kernel.ProtocolVLESS,
		"port":        19443,
		"settings":    map[string]interface{}{"flow": kernel.FlowVision},
		"transport":   map[string]interface{}{"type": kernel.TransportTCP},
		"security":    map[string]interface{}{"type": kernel.SecurityReality, "sni": "unreuse.vpsoso.com"},
		"reuse443":    true,
		"realityMode": "self",
		"enabled":     true,
	})
	if code, _ := createRes["code"].(float64); code != 0 {
		t.Fatalf("inboundCreate failed: %v", createRes)
	}
	dataMap, _ := createRes["data"].(map[string]interface{})
	inID := int64(dataMap["id"].(float64))
	created, _ := r.GetNodeInbound(inID)
	if created == nil || created.Listen != "127.0.0.1" || created.Reuse443 != 1 {
		t.Fatalf("expected 127.0.0.1 listen when Reuse443=1, got %+v", created)
	}

	// Edit inbound turning Reuse443 OFF -> Listen MUST automatically reset to "::" and decoy preserved!
	updateRes := postJSONHandler(t, h.inboundUpdate, map[string]interface{}{
		"id":          inID,
		"nodeId":      node.ID,
		"kernelType":  kernel.TypeXray,
		"name":        "reality-direct",
		"protocol":    kernel.ProtocolVLESS,
		"listen":      "127.0.0.1",
		"port":        19443,
		"settings":    map[string]interface{}{"flow": kernel.FlowVision},
		"transport":   map[string]interface{}{"type": kernel.TransportTCP},
		"security":    map[string]interface{}{"type": kernel.SecurityReality, "sni": "unreuse.vpsoso.com"},
		"reuse443":    false,
		"realityMode": "self",
		"enabled":     true,
	})
	if code, _ := updateRes["code"].(float64); code != 0 {
		t.Fatalf("inboundUpdate failed: %v", updateRes)
	}
	updated, _ := r.GetNodeInbound(inID)
	if updated == nil || updated.Listen != "::" || updated.Reuse443 != 0 {
		t.Fatalf("expected Listen restored to :: when Reuse443 turned off, got %+v", updated)
	}
	decoy, _ := r.GetGatewayRouteByNodeDomain(node.ID, "unreuse.vpsoso.com")
	if decoy == nil || decoy.InboundID != 0 || decoy.BackendPort != 444 {
		t.Fatalf("expected self decoy site preserved standalone on :444 after turning off Reuse443, got %+v", decoy)
	}
}

func TestKernelCapsXrayOutboundVersionCompat(t *testing.T) {
	for _, legacy := range []string{"v1.8.24", "1.8.4", "v24.12.31", "v25.10.15", "25.12.1"} {
		if !kernelCaps(legacy).XrayLegacyOutbounds {
			t.Errorf("expected Xray %s to use legacy servers/vnext format", legacy)
		}
	}
	for _, modern := range []string{"", "latest", "v26.1.0", "v26.12.22", "27.0.0"} {
		if kernelCaps(modern).XrayLegacyOutbounds {
			t.Errorf("expected Xray %q to use modern flat settings format", modern)
		}
	}
}

func TestRealityAdoptsCaddyProxyAndRestoresLosslessly(t *testing.T) {
	h, r := setupLatencyHandler(t, "")
	now := time.Now().UnixMilli()
	node := model.Node{Name: "gw-real-site", Secret: "sec-gw-real", ServerIP: "198.51.100.77", Status: 1}
	if err := r.DB().Create(&node).Error; err != nil {
		t.Fatal(err)
	}

	proxyRoute := model.GatewayRoute{
		NodeID:       node.ID,
		InboundID:    0,
		Domain:       "blog.vpsoso.com",
		Mode:         model.GatewayModeCaddyProxy,
		BackendPort:  3000,
		UseCFHeaders: 0,
		Remark:       "我的博客",
		Enabled:      1,
		CreatedTime:  now,
		UpdatedTime:  now,
	}
	if err := r.SaveGatewayRoute(&proxyRoute); err != nil {
		t.Fatal(err)
	}

	// 0. A real business site with Cloudflare orange-cloud (UseCFHeaders=1) MUST be rejected!
	cfProxy := model.GatewayRoute{
		NodeID:       node.ID,
		InboundID:    0,
		Domain:       "cf.vpsoso.com",
		Mode:         model.GatewayModeCaddyProxy,
		BackendPort:  3001,
		UseCFHeaders: 1,
		Remark:       "套了CF的站点",
		Enabled:      1,
		CreatedTime:  now,
		UpdatedTime:  now,
	}
	if err := r.SaveGatewayRoute(&cfProxy); err != nil {
		t.Fatal(err)
	}
	cfWarn := h.syncInboundGatewayRoute(node.ID, 100, true, true, "self", "cf.vpsoso.com", 18444, "reality-cf")
	if !strings.Contains(cfWarn, "Cloudflare") {
		t.Fatalf("expected Cloudflare orange-cloud rejection, got %q", cfWarn)
	}

	// 1. A non-CF self-hosted Reality inbound adopts the existing real business website:
	// Mode upgrades to reality_self, BackendPort becomes Xray :18443, ProxyPort preserves :3000!
	_ = h.syncInboundGatewayRoute(node.ID, 99, true, true, "self", "blog.vpsoso.com", 18443, "reality-blog")
	adopted, err := r.GetGatewayRouteByNodeDomain(node.ID, "blog.vpsoso.com")
	if err != nil || adopted == nil {
		t.Fatalf("expected adopted route, got %+v err=%v", adopted, err)
	}
	if adopted.Mode != model.GatewayModeRealitySelf || adopted.InboundID != 99 || adopted.BackendPort != 18443 || adopted.ProxyPort != 3000 || adopted.Remark != "我的博客" {
		t.Fatalf("unexpected adopted real-site Reality route: %+v", adopted)
	}

	// 2. Deleting / releasing the Reality inbound losslessly restores pure caddy_proxy on :3000!
	h.cleanupInboundGatewayRoute(node.ID, 99)
	restored, err := r.GetGatewayRouteByNodeDomain(node.ID, "blog.vpsoso.com")
	if err != nil || restored == nil {
		t.Fatalf("expected real business site preserved after inbound removal, got %+v err=%v", restored, err)
	}
	if restored.Mode != model.GatewayModeCaddyProxy || restored.InboundID != 0 || restored.BackendPort != 3000 || restored.ProxyPort != 0 {
		t.Fatalf("expected lossless restore back to caddy_proxy :3000, got %+v", restored)
	}
}

func TestGatewaySettingsSaveCascadesHTTPSPort(t *testing.T) {
	h, r := setupLatencyHandler(t, "")
	now := time.Now().UnixMilli()
	node := model.Node{Name: "gw-cascade", Secret: "sec-gw-cascade", ServerIP: "198.51.100.88", Status: 1}
	if err := r.DB().Create(&node).Error; err != nil {
		t.Fatal(err)
	}
	nk := model.NodeKernel{
		NodeID: node.ID, KernelType: kernel.TypeXray, Version: "latest",
		Status: "running", Enabled: 1, CreatedTime: now, UpdatedTime: now,
	}
	if err := r.DB().Create(&nk).Error; err != nil {
		t.Fatal(err)
	}

	standalone := model.GatewayRoute{
		NodeID:        node.ID,
		InboundID:     0,
		Domain:        "decoy1.vpsoso.com",
		Mode:          model.GatewayModeRealitySelf,
		BackendPort:   444,
		DecoyTemplate: "ai_hub",
		Enabled:       1,
		CreatedTime:   now,
		UpdatedTime:   now,
	}
	if err := r.SaveGatewayRoute(&standalone); err != nil {
		t.Fatal(err)
	}

	in := kernel.Inbound{
		Protocol:  kernel.ProtocolVLESS,
		Listen:    "127.0.0.1",
		Port:      18443,
		Settings:  kernel.Settings{Flow: kernel.FlowVision},
		Transport: kernel.Transport{Type: kernel.TransportTCP},
		Security: kernel.Security{
			Type:        kernel.SecurityReality,
			SNI:         "decoy2.vpsoso.com",
			RealityDest: "127.0.0.1:444",
		},
	}
	if err := kernel.Normalize(kernel.TypeXray, &in); err != nil {
		t.Fatal(err)
	}
	row := model.NodeInbound{
		KernelID:    nk.ID,
		NodeID:      node.ID,
		Name:        "reality-cascade",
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

	res := postJSONHandler(t, h.gatewaySettingsSave, map[string]interface{}{
		"nodeId":        node.ID,
		"httpPort":      81,
		"httpsPort":     8444,
		"blackholePort": 445,
	})
	if code, _ := res["code"].(float64); code != 0 {
		t.Fatalf("gatewaySettingsSave failed: %v", res)
	}

	updatedRoute, _ := r.GetGatewayRouteByNodeDomain(node.ID, "decoy1.vpsoso.com")
	if updatedRoute == nil || updatedRoute.BackendPort != 8444 {
		t.Fatalf("expected standalone reality_self route backendPort updated to 8444, got %+v", updatedRoute)
	}
	updatedIn, _ := r.GetNodeInbound(row.ID)
	if updatedIn == nil {
		t.Fatalf("expected inbound %d to exist", row.ID)
	}
	var sec kernel.Security
	if err := json.Unmarshal([]byte(updatedIn.Security), &sec); err != nil {
		t.Fatal(err)
	}
	if sec.RealityDest != "127.0.0.1:8444" {
		t.Fatalf("expected inbound RealityDest cascaded to 127.0.0.1:8444, got %q", sec.RealityDest)
	}
}

func TestInboundListReturnsImportedProxy(t *testing.T) {
	h, r := openGatewayTestHandler(t)
	now := time.Now().UnixMilli()
	proxyJSON, err := json.Marshal(kernel.Proxy{
		"name":     "ceshi-att",
		"type":     "ss",
		"server":   "47.178.15.55",
		"port":     15167,
		"cipher":   "aes-256-gcm",
		"password": "secret-ss-password",
	})
	if err != nil {
		t.Fatal(err)
	}
	row := model.NodeInbound{
		NodeID:       0,
		KernelID:     0,
		Name:         "ceshi-att",
		Protocol:     "ss",
		Port:         15167,
		Listen:       "47.178.15.55",
		Enabled:      1,
		ImportedName: "ceshi-att",
		Extra:        string(proxyJSON),
		CreatedTime:  now,
		UpdatedTime:  now,
	}
	if err := r.CreateNodeInbound(&row); err != nil {
		t.Fatal(err)
	}

	req := httptest.NewRequest(http.MethodPost, "/api/v1/inbound/list", bytes.NewReader([]byte(`{}`)))
	req.Header.Set("Content-Type", "application/json")
	rec := httptest.NewRecorder()
	h.inboundList(rec, req)

	var body struct {
		Code int `json:"code"`
		Data []struct {
			ID            int64                  `json:"id"`
			Extra         string                 `json:"extra"`
			ImportedProxy map[string]interface{} `json:"importedProxy"`
		} `json:"data"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatalf("decode inboundList: %v", err)
	}
	if body.Code != 0 || len(body.Data) != 1 {
		t.Fatalf("unexpected inboundList response: %+v", body)
	}
	if body.Data[0].Extra != "" {
		t.Errorf("expected Extra stripped for legacy contract, got %q", body.Data[0].Extra)
	}
	if body.Data[0].ImportedProxy == nil || body.Data[0].ImportedProxy["cipher"] != "aes-256-gcm" || body.Data[0].ImportedProxy["password"] != "secret-ss-password" {
		t.Fatalf("expected ImportedProxy populated with real cipher & password, got %+v", body.Data[0].ImportedProxy)
	}
}

func TestShadowsocksInboundRejectsStaleReuse443AndLoopback(t *testing.T) {
	h, r := setupLatencyHandler(t, "")
	now := time.Now().UnixMilli()
	node := model.Node{Name: "aaitr-sz", Secret: "sec-ss-443", ServerIP: "47.178.15.55", Status: 1}
	if err := r.DB().Create(&node).Error; err != nil {
		t.Fatal(err)
	}
	nk := model.NodeKernel{
		NodeID: node.ID, KernelType: kernel.TypeXray, Version: "26.7.28",
		Status: "running", Enabled: 1, CreatedTime: now, UpdatedTime: now,
	}
	if err := r.DB().Create(&nk).Error; err != nil {
		t.Fatal(err)
	}

	// Simulate frontend switching from VLESS+Reality+443 to Shadowsocks with stale fields
	res := postJSONHandler(t, h.inboundCreate, map[string]interface{}{
		"nodeId":      node.ID,
		"kernelType":  kernel.TypeXray,
		"name":        "aaitr-sz-SS",
		"protocol":    kernel.ProtocolShadowsocks,
		"listen":      "127.0.0.1",
		"port":        25607,
		"settings":    map[string]interface{}{"method": "2022-blake3-aes-128-gcm"},
		"transport":   map[string]interface{}{"type": kernel.TransportTCP},
		"security":    map[string]interface{}{"type": kernel.SecurityNone},
		"reuse443":    true,
		"realityMode": "self",
		"enabled":     true,
	})
	if code, _ := res["code"].(float64); code != 0 {
		t.Fatalf("inboundCreate failed: %v", res)
	}
	dataMap, _ := res["data"].(map[string]interface{})
	inID := int64(dataMap["id"].(float64))
	created, _ := r.GetNodeInbound(inID)
	if created == nil {
		t.Fatalf("expected created SS inbound")
	}
	if created.Reuse443 != 0 || created.RealityMode != "" {
		t.Fatalf("expected SS inbound Reuse443=0 and RealityMode='', got reuse443=%d realityMode=%q", created.Reuse443, created.RealityMode)
	}
	if created.Listen != "::" {
		t.Fatalf("expected SS inbound Listen sanitized to ::, got %q", created.Listen)
	}
	endpoints, _ := h.inboundEndpoints([]model.NodeInbound{*created})
	if len(endpoints) != 1 || endpoints[0].Port != 25607 {
		t.Fatalf("expected SS share port 25607 (NOT 443), got %+v", endpoints)
	}
}

func TestGatewayRouteSaveRejectsCaddyProxyOnGatewayPorts(t *testing.T) {
	h, r := setupLatencyHandler(t, "")
	node := model.Node{Name: "gw-port-guard", Secret: "sec-port-guard", ServerIP: "198.51.100.99", Status: 1}
	if err := r.DB().Create(&node).Error; err != nil {
		t.Fatal(err)
	}

	for _, badPort := range []int{80, 443, 81, 444} {
		res := postJSONHandler(t, h.gatewayRouteSave, map[string]interface{}{
			"nodeId":      node.ID,
			"domain":      "app.vpsoso.com",
			"mode":        model.GatewayModeCaddyProxy,
			"backendPort": badPort,
		})
		if code, _ := res["code"].(float64); code == 0 {
			t.Fatalf("expected caddy_proxy on reserved gateway port %d to be rejected, got %v", badPort, res)
		}
	}

	okRes := postJSONHandler(t, h.gatewayRouteSave, map[string]interface{}{
		"nodeId":      node.ID,
		"domain":      "app.vpsoso.com",
		"mode":        model.GatewayModeCaddyProxy,
		"backendPort": 8080,
	})
	if code, _ := okRes["code"].(float64); code != 0 {
		t.Fatalf("expected caddy_proxy on port 8080 to succeed, got %v", okRes)
	}
}

func postMultipartDecoy(t *testing.T, fn http.HandlerFunc, fields map[string]string, filename string, fileContent []byte) map[string]interface{} {
	t.Helper()
	var buf bytes.Buffer
	mw := multipart.NewWriter(&buf)
	for k, v := range fields {
		if err := mw.WriteField(k, v); err != nil {
			t.Fatal(err)
		}
	}
	part, err := mw.CreateFormFile("file", filename)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := part.Write(fileContent); err != nil {
		t.Fatal(err)
	}
	if err := mw.Close(); err != nil {
		t.Fatal(err)
	}
	req := httptest.NewRequest(http.MethodPost, "/api/v1/gateway/decoy/upload", &buf)
	req.Header.Set("Content-Type", mw.FormDataContentType())
	rec := httptest.NewRecorder()
	fn(rec, req)
	var out map[string]interface{}
	if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
		t.Fatalf("decode multipart response %q: %v", rec.Body.String(), err)
	}
	return out
}

func makeTestZip(t *testing.T, entries map[string]string) []byte {
	t.Helper()
	var buf bytes.Buffer
	zw := zip.NewWriter(&buf)
	for name, body := range entries {
		w, err := zw.Create(name)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := w.Write([]byte(body)); err != nil {
			t.Fatal(err)
		}
	}
	if err := zw.Close(); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

func TestGatewayDecoyUploadPreviewDeleteAndSecurity(t *testing.T) {
	h, r := setupLatencyHandler(t, "")
	h.SetDecoyTemplatesDir(t.TempDir())

	node := model.Node{Name: "decoy-node", Secret: "sec-decoy", ServerIP: "198.51.100.66", Status: 1}
	if err := r.DB().Create(&node).Error; err != nil {
		t.Fatal(err)
	}

	// 1. Upload single HTML decoy site
	htmlRes := postMultipartDecoy(t, h.gatewayDecoyUpload,
		map[string]string{"name": "CDN 测速站", "description": "单页测试"},
		"index.html", []byte("<!doctype html><html><head><title>CDN Mirror</title></head><body><h1>Fast CDN</h1></body></html>"),
	)
	if code, _ := htmlRes["code"].(float64); code != 0 {
		t.Fatalf("HTML decoy upload failed: %v", htmlRes)
	}
	htmlData := htmlRes["data"].(map[string]interface{})
	htmlID := htmlData["id"].(string)
	if !strings.HasPrefix(htmlID, "custom_") {
		t.Fatalf("expected custom_ prefix id, got %q", htmlID)
	}

	// 2. Upload multi-file ZIP with single top-level wrapper folder & relative CSS
	zipBytes := makeTestZip(t, map[string]string{
		"site/index.html":    `<!doctype html><html><head><link rel="stylesheet" href="css/app.css"></head><body>Mirror</body></html>`,
		"site/css/app.css":   `body { color: #333; }`,
		"__MACOSX/._garbage": `ignored`,
	})
	zipRes := postMultipartDecoy(t, h.gatewayDecoyUpload,
		map[string]string{"name": "Linux 镜像站"},
		"mirror.zip", zipBytes,
	)
	if code, _ := zipRes["code"].(float64); code != 0 {
		t.Fatalf("ZIP decoy upload failed: %v", zipRes)
	}
	zipData := zipRes["data"].(map[string]interface{})
	zipID := zipData["id"].(string)

	// 3. Preview inlines local CSS cleanly
	prevRes := postJSONHandler(t, h.gatewayDecoyPreview, map[string]interface{}{"id": zipID})
	if code, _ := prevRes["code"].(float64); code != 0 {
		t.Fatalf("decoy preview failed: %v", prevRes)
	}
	prevHTML := prevRes["data"].(map[string]interface{})["html"].(string)
	if !strings.Contains(prevHTML, "body { color: #333; }") {
		t.Fatalf("expected preview HTML to inline local CSS, got %q", prevHTML)
	}

	// 4. Archive export produces valid base64 zip with normalized index.html at root
	b64, ok := h.customDecoyArchiveBase64(zipID)
	if !ok || b64 == "" {
		t.Fatalf("customDecoyArchiveBase64 failed: ok=%v", ok)
	}
	rawArchive, err := base64.StdEncoding.DecodeString(b64)
	if err != nil {
		t.Fatalf("decode archive base64: %v", err)
	}
	zr, err := zip.NewReader(bytes.NewReader(rawArchive), int64(len(rawArchive)))
	if err != nil {
		t.Fatalf("open exported zip: %v", err)
	}
	foundIndex := false
	for _, f := range zr.File {
		if f.Name == "index.html" {
			foundIndex = true
		}
	}
	if !foundIndex {
		t.Fatalf("expected stripped root index.html inside exported archive")
	}

	// 5. Security: reject server-side scripts (.php) and Zip Slip paths (../evil)
	phpZip := makeTestZip(t, map[string]string{
		"index.html": "<h1>hi</h1>",
		"shell.php":  "<?php echo 1; ?>",
	})
	if res := postMultipartDecoy(t, h.gatewayDecoyUpload, map[string]string{"name": "bad-php"}, "bad.zip", phpZip); res["code"].(float64) == 0 {
		t.Fatalf("expected .php inside zip to be rejected, got %v", res)
	}
	slipZip := makeTestZip(t, map[string]string{
		"index.html":      "<h1>hi</h1>",
		"../../etc/hosts": "pwned",
	})
	if res := postMultipartDecoy(t, h.gatewayDecoyUpload, map[string]string{"name": "bad-slip"}, "slip.zip", slipZip); res["code"].(float64) == 0 {
		t.Fatalf("expected Zip Slip path to be rejected, got %v", res)
	}

	// 6. Delete protection when referenced by a GatewayRoute
	now := time.Now().UnixMilli()
	route := &model.GatewayRoute{
		NodeID:        node.ID,
		Domain:        "cdn.vpsoso.com",
		Mode:          model.GatewayModeRealitySelf,
		BackendPort:   444,
		DecoyTemplate: htmlID,
		Enabled:       1,
		CreatedTime:   now,
		UpdatedTime:   now,
	}
	if err := r.SaveGatewayRoute(route); err != nil {
		t.Fatal(err)
	}
	if delInUse := postJSONHandler(t, h.gatewayDecoyDelete, map[string]interface{}{"id": htmlID}); delInUse["code"].(float64) == 0 {
		t.Fatalf("expected deleting in-use decoy template to be refused, got %v", delInUse)
	}

	// 7. Overwrite-update an in-use decoy template succeeds asynchronously without blocking
	updRes := postMultipartDecoy(t, h.gatewayDecoyUpload,
		map[string]string{"id": htmlID, "name": "CDN 测速站 v2", "description": "已更新"},
		"index.html", []byte("<!doctype html><html><body><h1>Fast CDN v2</h1></body></html>"),
	)
	if code, _ := updRes["code"].(float64); code != 0 {
		t.Fatalf("overwrite-update of in-use decoy failed: %v", updRes)
	}
	prevUpd := postJSONHandler(t, h.gatewayDecoyPreview, map[string]interface{}{"id": htmlID})
	if html := prevUpd["data"].(map[string]interface{})["html"].(string); !strings.Contains(html, "Fast CDN v2") {
		t.Fatalf("expected updated preview content, got %q", html)
	}

	if delUnused := postJSONHandler(t, h.gatewayDecoyDelete, map[string]interface{}{"id": zipID}); delUnused["code"].(float64) != 0 {
		t.Fatalf("expected deleting unused decoy template to succeed, got %v", delUnused)
	}
}

func TestGatewayAndDecoyTemplatesBackupRoundTrip(t *testing.T) {
	srcH, srcR := setupLatencyHandler(t, "")
	srcH.SetDecoyTemplatesDir(t.TempDir())
	now := time.Now().UnixMilli()

	node := model.Node{Name: "gw-bak-node", Secret: "sec-bak", ServerIP: "198.51.100.77", Status: 1}
	if err := srcR.DB().Create(&node).Error; err != nil {
		t.Fatal(err)
	}
	gw := &model.NodeGateway{
		NodeID:        node.ID,
		ACMEEmail:     "ops@vpsoso.com",
		HTTPPort:      81,
		HTTPSPort:     444,
		BlackholePort: 59999,
		Status:        "running",
		UpdatedTime:   now,
	}
	if err := srcR.DB().Create(gw).Error; err != nil {
		t.Fatal(err)
	}
	upRes := postMultipartDecoy(t, srcH.gatewayDecoyUpload,
		map[string]string{"name": "备份测试伪装站"},
		"index.html", []byte("<!doctype html><html><body><h1>Backup Decoy OK</h1></body></html>"),
	)
	tplID := upRes["data"].(map[string]interface{})["id"].(string)

	rt := &model.GatewayRoute{
		NodeID:        node.ID,
		Domain:        "bak.vpsoso.com",
		Mode:          model.GatewayModeRealitySelf,
		BackendPort:   444,
		DecoyTemplate: tplID,
		Remark:        "backup-test",
		Enabled:       1,
		CreatedTime:   now,
		UpdatedTime:   now,
	}
	if err := srcR.SaveGatewayRoute(rt); err != nil {
		t.Fatal(err)
	}

	backup, err := srcR.ExportAll()
	if err != nil {
		t.Fatalf("ExportAll failed: %v", err)
	}
	backup.DecoyTemplates = srcH.exportDecoyTemplatesBackup()

	// Restore into a completely fresh handler + SQLite DB + empty decoy dir
	dstH, dstR := setupLatencyHandler(t, "")
	dstH.SetDecoyTemplatesDir(t.TempDir())
	if _, err := dstR.Import(backup, []string{"nodes", "inbounds"}); err != nil {
		t.Fatalf("Import failed: %v", err)
	}
	dstH.restoreDecoyTemplatesBackup(backup.DecoyTemplates)

	gotGW, err := dstR.GetNodeGateway(node.ID)
	if err != nil || gotGW == nil || gotGW.ACMEEmail != "ops@vpsoso.com" || gotGW.Status != "running" {
		t.Fatalf("expected restored NodeGateway, got %+v err=%v", gotGW, err)
	}
	gotRT, err := dstR.GetGatewayRouteByNodeDomain(node.ID, "bak.vpsoso.com")
	if err != nil || gotRT == nil || gotRT.DecoyTemplate != tplID {
		t.Fatalf("expected restored GatewayRoute with decoy %s, got %+v err=%v", tplID, gotRT, err)
	}
	prevRes := postJSONHandler(t, dstH.gatewayDecoyPreview, map[string]interface{}{"id": tplID})
	if code, _ := prevRes["code"].(float64); code != 0 {
		t.Fatalf("expected restored decoy template previewable, got %v", prevRes)
	}
	if html := prevRes["data"].(map[string]interface{})["html"].(string); !strings.Contains(html, "Backup Decoy OK") {
		t.Fatalf("expected restored decoy HTML, got %q", html)
	}
}

func TestInboundCreateRejectsGatewayReservedPorts(t *testing.T) {
	h, r := setupLatencyHandler(t, "")
	now := time.Now().UnixMilli()
	node := model.Node{Name: "port-guard-node", Secret: "sec-pg", ServerIP: "198.51.100.55", Status: 1}
	if err := r.DB().Create(&node).Error; err != nil {
		t.Fatal(err)
	}
	nk := model.NodeKernel{
		NodeID: node.ID, KernelType: kernel.TypeXray, Version: "26.7.28",
		Status: "running", Enabled: 1, CreatedTime: now, UpdatedTime: now,
	}
	if err := r.DB().Create(&nk).Error; err != nil {
		t.Fatal(err)
	}
	sb := model.NodeKernel{
		NodeID: node.ID, KernelType: kernel.TypeSingbox, Version: "latest",
		Status: "running", Enabled: 1, CreatedTime: now, UpdatedTime: now,
	}
	if err := r.DB().Create(&sb).Error; err != nil {
		t.Fatal(err)
	}
	gw := model.NodeGateway{
		NodeID: node.ID, HTTPPort: 81, HTTPSPort: 444, BlackholePort: 59999,
		Status: "running", UpdatedTime: now,
	}
	if err := r.DB().Create(&gw).Error; err != nil {
		t.Fatal(err)
	}

	// TCP Shadowsocks on 80, 443, 81, 444, 59999 must all be rejected
	for _, port := range []int{80, 443, 81, 444, 59999} {
		res := postJSONHandler(t, h.inboundCreate, map[string]interface{}{
			"nodeId":     node.ID,
			"kernelType": kernel.TypeXray,
			"name":       "ss-conflict",
			"protocol":   kernel.ProtocolShadowsocks,
			"port":       port,
			"settings":   map[string]interface{}{"method": "2022-blake3-aes-128-gcm"},
			"transport":  map[string]interface{}{"type": kernel.TransportTCP},
			"security":   map[string]interface{}{"type": kernel.SecurityNone},
			"enabled":    true,
		})
		if code, _ := res["code"].(float64); code == 0 {
			t.Fatalf("expected SS inbound on gateway reserved port %d to be rejected, got %v", port, res)
		}
	}

	// UDP Hysteria2 on 443 MUST still succeed alongside Nginx TCP:443
	hy2Res := postJSONHandler(t, h.inboundCreate, map[string]interface{}{
		"nodeId":     node.ID,
		"kernelType": kernel.TypeSingbox,
		"name":       "hy2-udp443",
		"protocol":   kernel.ProtocolHysteria2,
		"port":       443,
		"transport":  map[string]interface{}{"type": kernel.TransportQUIC},
		"security":   map[string]interface{}{"type": kernel.SecurityTLS, "sni": "hy2.vpsoso.com"},
		"enabled":    true,
	})
	if code, _ := hy2Res["code"].(float64); code != 0 {
		t.Fatalf("expected UDP Hysteria2 on 443 to coexist with 443 Gateway, got %v", hy2Res)
	}
}
