package handler

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"regexp"
	"strings"
	"sync"
	"time"

	"go-backend/internal/http/response"
	"go-backend/internal/store/model"
)

const (
	gatewayInstallTimeout = 5 * time.Minute
	gatewayCommandTimeout = 30 * time.Second
	neighborScanTimeout   = 90 * time.Second
)

var (
	gatewayApplyLocks  sync.Map
	gatewayDomainRegex = regexp.MustCompile(`^(\*\.)?[a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(\.[a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)+$`)
)

func lockGatewayApply(nodeID int64) func() {
	v, _ := gatewayApplyLocks.LoadOrStore(nodeID, &sync.Mutex{})
	mu := v.(*sync.Mutex)
	mu.Lock()
	return mu.Unlock
}

type gatewayRoutePayload struct {
	Domain        string `json:"domain"`
	Mode          string `json:"mode"`
	BackendPort   int    `json:"backendPort"`
	ProxyPort     int    `json:"proxyPort,omitempty"`
	UseCFHeaders  bool   `json:"useCfHeaders,omitempty"`
	DecoyTemplate string `json:"decoyTemplate,omitempty"`
	Remark        string `json:"remark,omitempty"`
}

type gatewayApplyPayload struct {
	ACMEEmail     string                `json:"acmeEmail,omitempty"`
	HTTPPort      int                   `json:"httpPort"`
	HTTPSPort     int                   `json:"httpsPort"`
	BlackholePort int                   `json:"blackholePort"`
	Routes        []gatewayRoutePayload `json:"routes"`
	DecoyArchives map[string]string     `json:"decoyArchives,omitempty"`
	DryRun        bool                  `json:"dryRun,omitempty"`
}

type gatewayRouteView struct {
	ID            int64    `json:"id"`
	NodeID        int64    `json:"nodeId"`
	NodeName      string   `json:"nodeName"`
	InboundID     int64    `json:"inboundId"`
	KernelType    string   `json:"kernelType,omitempty"`
	Protocol      string   `json:"protocol,omitempty"`
	CertUsers     []string `json:"certUsers,omitempty"`
	Domain        string   `json:"domain"`
	Mode          string   `json:"mode"`
	BackendPort   int      `json:"backendPort"`
	ProxyPort     int      `json:"proxyPort"`
	UseCFHeaders  bool     `json:"useCfHeaders"`
	DecoyTemplate string   `json:"decoyTemplate"`
	Remark        string   `json:"remark"`
	Enabled       bool     `json:"enabled"`
	UpdatedTime   int64    `json:"updatedTime"`
}

type gatewaySettingsView struct {
	NodeID        int64  `json:"nodeId"`
	ACMEEmail     string `json:"acmeEmail"`
	HTTPPort      int    `json:"httpPort"`
	HTTPSPort     int    `json:"httpsPort"`
	BlackholePort int    `json:"blackholePort"`
	Status        string `json:"status"`
	NginxVersion  string `json:"nginxVersion"`
	CaddyVersion  string `json:"caddyVersion"`
	LastError     string `json:"lastError"`
	UpdatedTime   int64  `json:"updatedTime"`
}

func defaultGatewaySettings(nodeID int64) model.NodeGateway {
	return model.NodeGateway{
		NodeID:        nodeID,
		HTTPPort:      81,
		HTTPSPort:     444,
		BlackholePort: 59999,
		Status:        "uninstalled",
	}
}

func (h *Handler) ensureGatewaySettings(nodeID int64) (model.NodeGateway, error) {
	g, err := h.repo.GetNodeGateway(nodeID)
	if err != nil {
		return model.NodeGateway{}, err
	}
	if g == nil {
		return defaultGatewaySettings(nodeID), nil
	}
	if g.HTTPPort <= 0 {
		g.HTTPPort = 81
	}
	if g.HTTPSPort <= 0 {
		g.HTTPSPort = 444
	}
	if g.BlackholePort <= 0 {
		g.BlackholePort = 59999
	}
	return *g, nil
}

func (h *Handler) applyNodeGateway(nodeID int64) (interface{}, error) {
	return h.applyNodeGatewayWithOptions(nodeID, false)
}

func (h *Handler) applyNodeGatewayWithOptions(nodeID int64, dryRun bool) (interface{}, error) {
	unlock := lockGatewayApply(nodeID)
	defer unlock()

	settings, err := h.ensureGatewaySettings(nodeID)
	if err != nil {
		return nil, err
	}
	rows, err := h.repo.ListGatewayRoutes(nodeID)
	if err != nil {
		return nil, err
	}

	routes := make([]gatewayRoutePayload, 0, len(rows))
	decoyArchives := make(map[string]string)
	for _, r := range rows {
		if r.Enabled != 1 {
			continue
		}
		routes = append(routes, gatewayRoutePayload{
			Domain:        r.Domain,
			Mode:          r.Mode,
			BackendPort:   r.BackendPort,
			ProxyPort:     r.ProxyPort,
			UseCFHeaders:  r.UseCFHeaders == 1,
			DecoyTemplate: r.DecoyTemplate,
			Remark:        r.Remark,
		})
		if !dryRun && r.Mode == model.GatewayModeRealitySelf && r.ProxyPort == 0 && decoyIDPattern.MatchString(r.DecoyTemplate) {
			if _, loaded := decoyArchives[r.DecoyTemplate]; !loaded {
				if b64, ok := h.customDecoyArchiveBase64(r.DecoyTemplate); ok {
					decoyArchives[r.DecoyTemplate] = b64
				}
			}
		}
	}

	payload := gatewayApplyPayload{
		ACMEEmail:     settings.ACMEEmail,
		HTTPPort:      settings.HTTPPort,
		HTTPSPort:     settings.HTTPSPort,
		BlackholePort: settings.BlackholePort,
		Routes:        routes,
		DecoyArchives: decoyArchives,
		DryRun:        dryRun,
	}

	res, err := h.wsServer.SendCommand(nodeID, "GatewayApply", payload, gatewayCommandTimeout)
	if dryRun {
		if err != nil {
			return nil, err
		}
		return res.Data, nil
	}
	now := time.Now().UnixMilli()
	if err != nil {
		_ = h.repo.UpdateNodeGatewayFields(nodeID, map[string]interface{}{
			"last_error":   err.Error(),
			"updated_time": now,
		})
		return nil, err
	}
	_ = h.repo.UpdateNodeGatewayFields(nodeID, map[string]interface{}{
		"last_error":   "",
		"status":       "running",
		"updated_time": now,
	})
	return res.Data, nil
}

// releaseOrDeleteInboundGatewayRoute unbinds an inbound from its 443 gateway
// route. For self-hosted decoy sites (reality_self), the decoy site and its
// Caddy certificate are preserved as a standalone route pointing to Caddy HTTPS
// so deleting or editing a VLESS+Reality node NEVER destroys the user's decoy
// website. Temporary neighbor SNI routes (reality_neighbor) are deleted.
// findCertReferrerInbounds returns names of active inbounds on nodeID that
// share the Caddy-managed TLS certificate of domain (e.g. Hysteria2 / TUIC
// UDP:443 reusing a Reality or AnyTLS domain's Let's Encrypt cert).
func (h *Handler) findCertReferrerInbounds(nodeID int64, domain string, excludeInboundID int64) []string {
	want := strings.ToLower(strings.TrimSpace(domain))
	if nodeID <= 0 || want == "" {
		return nil
	}
	inbounds, err := h.repo.ListNodeInboundsByNode(nodeID)
	if err != nil {
		return nil
	}
	var refs []string
	for _, row := range inbounds {
		if row.ID == excludeInboundID || isExternalInbound(&row) {
			continue
		}
		in, perr := inboundFromModel(row)
		if perr != nil {
			continue
		}
		if in.Security.Type == "tls" &&
			strings.EqualFold(strings.TrimSpace(in.Security.SNI), want) &&
			in.Security.CertMode == "file" &&
			strings.Contains(strings.ToLower(in.Security.CertFile), "caddy") {
			refs = append(refs, row.Name)
		}
	}
	return refs
}

func (h *Handler) releaseOrDeleteInboundGatewayRoute(nodeID int64, route *model.GatewayRoute, protocol ...string) error {
	if route == nil {
		return nil
	}
	if route.Mode == model.GatewayModeRealitySelf {
		// If this Reality route was piggybacking on a real business reverse-proxy
		// website (ProxyPort > 0), losslessly restore it back to pure caddy_proxy!
		if route.ProxyPort > 0 {
			route.Mode = model.GatewayModeCaddyProxy
			route.BackendPort = route.ProxyPort
			route.ProxyPort = 0
			route.InboundID = 0
			route.Enabled = 1
			if strings.HasPrefix(route.Remark, "节点联动:") {
				route.Remark = ""
			}
			route.UpdatedTime = time.Now().UnixMilli()
			return h.repo.SaveGatewayRoute(route)
		}
		settings, _ := h.ensureGatewaySettings(nodeID)
		httpsPort := settings.HTTPSPort
		if httpsPort <= 0 {
			httpsPort = 444
		}
		oldInboundID := route.InboundID
		route.InboundID = 0
		route.BackendPort = httpsPort
		route.Enabled = 1
		proto := ""
		if len(protocol) > 0 {
			proto = strings.ToLower(strings.TrimSpace(protocol[0]))
		}
		if strings.HasPrefix(route.Remark, "节点联动:") || strings.TrimSpace(route.Remark) == "" {
			if proto != "" && proto != "vless" {
				if refs := h.findCertReferrerInbounds(nodeID, route.Domain, oldInboundID); len(refs) > 0 {
					route.Remark = "TLS 证书共享中：" + strings.Join(refs, "、")
				} else {
					route.Remark = "TLS 证书托管（无关联节点，可复用或删除）"
				}
			} else {
				route.Remark = "自有伪装站（待绑定节点）"
			}
		}
		route.UpdatedTime = time.Now().UnixMilli()
		return h.repo.SaveGatewayRoute(route)
	}
	return h.repo.DeleteGatewayRoute(route.ID)
}

// syncInboundGatewayRoute keeps the node's 443 Gateway route in sync with a
// Reality (or TLS) inbound that has Reuse443 enabled.
func (h *Handler) syncInboundGatewayRoute(nodeID, inboundID int64, enabled, reuse443 bool, realityMode, sni string, backendPort int, inboundName string) string {
	existing, err := h.repo.GetGatewayRouteByInbound(inboundID)
	if err != nil {
		return "查询 443 网关路由失败: " + err.Error()
	}

	if !reuse443 {
		if existing != nil {
			_ = h.releaseOrDeleteInboundGatewayRoute(nodeID, existing)
			if _, err := h.applyNodeGateway(nodeID); err != nil {
				return "已解除 443 节点绑定但同步网关失败: " + err.Error()
			}
		}
		return ""
	}

	domain := strings.ToLower(strings.TrimSpace(sni))
	if domain == "" {
		return "未填写 SNI 伪装域名，无法写入 443 网关"
	}
	gwMode := model.GatewayModeRealityNeighbor
	if realityMode == "self" {
		gwMode = model.GatewayModeRealitySelf
	}

	// Check conflict with another route on the same node BEFORE mutating any existing route.
	// For reality_self, allow adopting BOTH standalone static decoy routes (reality_self)
	// AND standalone real business websites (caddy_proxy -> seamlessly preserves ProxyPort!).
	var adopted *model.GatewayRoute
	if conflict, _ := h.repo.GetGatewayRouteByNodeDomain(nodeID, domain); conflict != nil && conflict.InboundID != inboundID {
		if conflict.InboundID == 0 && gwMode == model.GatewayModeRealitySelf &&
			(conflict.Mode == model.GatewayModeRealitySelf || conflict.Mode == model.GatewayModeCaddyProxy) {
			if conflict.Mode == model.GatewayModeCaddyProxy && conflict.UseCFHeaders == 1 {
				return fmt.Sprintf("域名 %s 已开启 Cloudflare 小黄云（CDN 代理），不可用作 Reality 伪装站，请关闭小黄云或改用其他域名", domain)
			}
			adopted = conflict
		} else if conflict.InboundID == 0 {
			return fmt.Sprintf("域名 %s 已被该服务器的手动 443 路由（%s）占用，请勿重复使用", domain, conflict.Mode)
		} else {
			return fmt.Sprintf("域名 %s 已被该服务器的另一条入站路由占用", domain)
		}
	}

	// If this inbound previously used a self-hosted decoy domain and switched to
	// a different domain, preserve the old self-hosted decoy site standalone.
	if existing != nil && existing.Mode == model.GatewayModeRealitySelf && existing.Domain != domain {
		_ = h.releaseOrDeleteInboundGatewayRoute(nodeID, existing)
		existing = nil
	}

	now := time.Now().UnixMilli()
	effectivePort := backendPort
	routeEnabled := boolToInt(enabled)
	if gwMode == model.GatewayModeRealitySelf && !enabled {
		// Disabling a self-hosted Reality node MUST keep the decoy site live on Caddy HTTPS
		// instead of pointing Nginx at a dead Xray/sing-box loopback port or dropping the route.
		settings, _ := h.ensureGatewaySettings(nodeID)
		httpsPort := settings.HTTPSPort
		if httpsPort <= 0 {
			httpsPort = 444
		}
		effectivePort = httpsPort
		routeEnabled = 1
	}
	row := model.GatewayRoute{
		NodeID:        nodeID,
		InboundID:     inboundID,
		Domain:        domain,
		Mode:          gwMode,
		BackendPort:   effectivePort,
		DecoyTemplate: "ai_hub",
		Remark:        "节点联动: " + inboundName,
		Enabled:       routeEnabled,
		CreatedTime:   now,
		UpdatedTime:   now,
	}
	if adopted != nil {
		row.ID = adopted.ID
		row.CreatedTime = adopted.CreatedTime
		row.UseCFHeaders = adopted.UseCFHeaders
		if adopted.Mode == model.GatewayModeCaddyProxy && adopted.BackendPort > 0 {
			// Losslessly upgrade real business website into Reality + Caddy reverse_proxy fallback!
			row.ProxyPort = adopted.BackendPort
			if strings.TrimSpace(adopted.Remark) != "" {
				row.Remark = adopted.Remark
			}
		} else {
			row.ProxyPort = adopted.ProxyPort
			if adopted.DecoyTemplate != "" {
				row.DecoyTemplate = adopted.DecoyTemplate
			}
		}
		if existing != nil && existing.ID != adopted.ID {
			_ = h.releaseOrDeleteInboundGatewayRoute(nodeID, existing)
		}
	} else if existing != nil {
		row.ID = existing.ID
		row.CreatedTime = existing.CreatedTime
		row.ProxyPort = existing.ProxyPort
		row.UseCFHeaders = existing.UseCFHeaders
		if existing.DecoyTemplate != "" {
			row.DecoyTemplate = existing.DecoyTemplate
		}
		if existing.ProxyPort > 0 && strings.TrimSpace(existing.Remark) != "" && !strings.HasPrefix(existing.Remark, "节点联动:") {
			row.Remark = existing.Remark
		}
	}
	if err := h.repo.SaveGatewayRoute(&row); err != nil {
		return "保存 443 网关路由失败: " + err.Error()
	}
	if _, err := h.applyNodeGateway(nodeID); err != nil {
		return "443 网关规则已保存，但下发到服务器失败（请确认已安装原生 443 网关）: " + err.Error()
	}
	return ""
}

func (h *Handler) releaseInboundGatewayRouteNoApply(nodeID, inboundID int64, protocol ...string) bool {
	existing, _ := h.repo.GetGatewayRouteByInbound(inboundID)
	if existing == nil {
		return false
	}
	_ = h.releaseOrDeleteInboundGatewayRoute(nodeID, existing, protocol...)
	return true
}

func (h *Handler) cleanupInboundGatewayRoute(nodeID, inboundID int64, protocol ...string) {
	if !h.releaseInboundGatewayRouteNoApply(nodeID, inboundID, protocol...) {
		return
	}
	_, _ = h.applyNodeGateway(nodeID)
}

// syncInboundGatewayToggle updates the 443 gateway route when an inbound is
// toggled on/off. For reality_self, toggling OFF switches BackendPort to Caddy
// HTTPS (:444) so the decoy website stays reachable, and toggling ON restores
// the Xray/sing-box loopback port. For reality_neighbor, Enabled tracks the inbound.
func (h *Handler) syncInboundGatewayToggleNoApply(row *model.NodeInbound) bool {
	if row == nil || isExternalInbound(row) {
		return false
	}
	existing, _ := h.repo.GetGatewayRouteByInbound(row.ID)
	if existing == nil {
		return false
	}
	now := time.Now().UnixMilli()
	if existing.Mode == model.GatewayModeRealitySelf {
		existing.Enabled = 1
		if row.Enabled == 1 {
			existing.BackendPort = row.Port
		} else {
			settings, _ := h.ensureGatewaySettings(row.NodeID)
			httpsPort := settings.HTTPSPort
			if httpsPort <= 0 {
				httpsPort = 444
			}
			existing.BackendPort = httpsPort
		}
	} else {
		existing.Enabled = row.Enabled
		if row.Enabled == 1 && row.Port > 0 {
			existing.BackendPort = row.Port
		}
	}
	existing.UpdatedTime = now
	_ = h.repo.SaveGatewayRoute(existing)
	return true
}

func (h *Handler) gatewayStatus(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		response.WriteJSON(w, response.ErrDefault("请求失败"))
		return
	}
	var req struct {
		NodeID      int64 `json:"nodeId"`
		IncludeLogs bool  `json:"includeLogs"`
	}
	if err := decodeJSON(r.Body, &req); err != nil || req.NodeID <= 0 {
		response.WriteJSON(w, response.ErrDefault("请选择有效的服务器"))
		return
	}
	node, err := h.repo.GetNodeByID(req.NodeID)
	if err != nil || node == nil {
		response.WriteJSON(w, response.ErrDefault("服务器不存在"))
		return
	}
	settings, err := h.ensureGatewaySettings(req.NodeID)
	if err != nil {
		response.WriteJSON(w, response.Err(-2, err.Error()))
		return
	}

	var agentStatus interface{}
	online := node.Status == 1
	if online {
		res, cmdErr := h.wsServer.SendCommand(req.NodeID, "GatewayStatus", map[string]interface{}{
			"includeLogs": req.IncludeLogs,
		}, gatewayCommandTimeout)
		if cmdErr == nil {
			agentStatus = res.Data
			// Persist detected versions/running status best-effort and alert expiring Caddy certs (<15d)
			if m := res.Data; m != nil {
				if rawCerts, ok := m["certs"].([]interface{}); ok {
					for _, c := range rawCerts {
						if cm, ok := c.(map[string]interface{}); ok {
							dom, _ := cm["domain"].(string)
							days := int(asFloat(cm["daysLeft"], 999))
							if dom != "" && days < 15 && h.notifier != nil {
								key := fmt.Sprintf("cert_expiry:%d:%s:%d", req.NodeID, dom, days/5)
								if h.notifier.alertOnce(key) {
									h.notifyForNode(req.NodeID, notifyEventNodeExpiry, "443 网关 TLS 证书即将到期",
										fmt.Sprintf("服务器：%s\n域名：%s\n剩余有效期：%d 天（请检查 80 端口 ACME 自动续签是否正常）",
											node.Name, dom, days))
								}
							}
						}
					}
				}
				if v, ok := m["nginxVersion"].(string); ok {
					settings.NginxVersion = v
				}
				if v, ok := m["caddyVersion"].(string); ok {
					settings.CaddyVersion = v
				}
				ngRun, _ := m["nginxRunning"].(bool)
				ngInst, _ := m["nginxInstalled"].(bool)
				if ngRun {
					settings.Status = "running"
				} else if ngInst {
					settings.Status = "stopped"
				} else {
					settings.Status = "uninstalled"
				}
				settings.UpdatedTime = time.Now().UnixMilli()
				_ = h.repo.UpdateNodeGatewayFields(req.NodeID, map[string]interface{}{
					"nginx_version": settings.NginxVersion,
					"caddy_version": settings.CaddyVersion,
					"status":        settings.Status,
					"updated_time":  settings.UpdatedTime,
				})
				// Re-read fresh settings so concurrent gatewaySettingsSave values are returned intact.
				if fresh, ferr := h.ensureGatewaySettings(req.NodeID); ferr == nil {
					settings = fresh
				}
			}
		}
	}

	response.WriteJSON(w, response.OK(map[string]interface{}{
		"nodeOnline": online,
		"settings": gatewaySettingsView{
			NodeID:        settings.NodeID,
			ACMEEmail:     settings.ACMEEmail,
			HTTPPort:      settings.HTTPPort,
			HTTPSPort:     settings.HTTPSPort,
			BlackholePort: settings.BlackholePort,
			Status:        settings.Status,
			NginxVersion:  settings.NginxVersion,
			CaddyVersion:  settings.CaddyVersion,
			LastError:     settings.LastError,
			UpdatedTime:   settings.UpdatedTime,
		},
		"agent": agentStatus,
	}))
}

func (h *Handler) gatewayInstall(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		response.WriteJSON(w, response.ErrDefault("请求失败"))
		return
	}
	var req struct {
		NodeID int64 `json:"nodeId"`
	}
	if err := decodeJSON(r.Body, &req); err != nil || req.NodeID <= 0 {
		response.WriteJSON(w, response.ErrDefault("请选择有效的服务器"))
		return
	}
	if _, err := h.kernelNodeEligible(req.NodeID); err != nil {
		response.WriteJSON(w, response.ErrDefault(err.Error()))
		return
	}

	unlock := lockGatewayApply(req.NodeID)
	res, err := h.wsServer.SendCommand(req.NodeID, "GatewayInstall", map[string]interface{}{}, gatewayInstallTimeout)
	unlock()
	if err != nil {
		response.WriteJSON(w, response.ErrDefault("安装原生 443 网关失败: "+err.Error()))
		return
	}

	// Immediately apply existing routes so Nginx + Caddy start cleanly right after install
	appliedData, applyErr := h.applyNodeGateway(req.NodeID)
	if applyErr != nil {
		response.WriteJSON(w, response.R{
			Code: 0,
			Msg:  "原生 Nginx 与 Caddy 已安装，但应用初始配置时出现警告: " + applyErr.Error(),
			TS:   time.Now().UnixMilli(),
			Data: res.Data,
		})
		return
	}
	response.WriteJSON(w, response.OK(appliedData))
}

func (h *Handler) gatewaySettingsSave(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		response.WriteJSON(w, response.ErrDefault("请求失败"))
		return
	}
	var req struct {
		NodeID        int64  `json:"nodeId"`
		ACMEEmail     string `json:"acmeEmail"`
		HTTPPort      int    `json:"httpPort"`
		HTTPSPort     int    `json:"httpsPort"`
		BlackholePort int    `json:"blackholePort"`
	}
	if err := decodeJSON(r.Body, &req); err != nil || req.NodeID <= 0 {
		response.WriteJSON(w, response.ErrDefault("参数错误"))
		return
	}
	unlock := lockGatewayApply(req.NodeID)
	settings, err := h.ensureGatewaySettings(req.NodeID)
	if err != nil {
		unlock()
		response.WriteJSON(w, response.Err(-2, err.Error()))
		return
	}
	oldHTTPSPort := settings.HTTPSPort
	settings.ACMEEmail = strings.TrimSpace(req.ACMEEmail)
	if req.HTTPPort > 0 && req.HTTPPort <= 65535 {
		settings.HTTPPort = req.HTTPPort
	}
	if req.HTTPSPort > 0 && req.HTTPSPort <= 65535 {
		settings.HTTPSPort = req.HTTPSPort
	}
	if req.BlackholePort > 0 && req.BlackholePort <= 65535 {
		settings.BlackholePort = req.BlackholePort
	}
	if settings.HTTPPort == 80 || settings.HTTPPort == 443 || settings.HTTPSPort == 80 || settings.HTTPSPort == 443 ||
		settings.HTTPPort == settings.HTTPSPort || settings.BlackholePort == settings.HTTPPort || settings.BlackholePort == settings.HTTPSPort {
		unlock()
		response.WriteJSON(w, response.ErrDefault("网关内部端口 (HTTP/HTTPS/黑洞) 不能为 80/443 且不可互相冲突"))
		return
	}
	now := time.Now().UnixMilli()
	settings.UpdatedTime = now
	if err := h.repo.SaveNodeGateway(&settings); err != nil {
		unlock()
		response.WriteJSON(w, response.Err(-2, err.Error()))
		return
	}
	// If Caddy HTTPS port changed, cascade update standalone/disabled reality_self routes
	// and reality_self inbound RealityDest so decoy sites and handshakes never break.
	affectedKernelIDs := make([]int64, 0)
	if oldHTTPSPort > 0 && settings.HTTPSPort != oldHTTPSPort {
		if routes, rerr := h.repo.ListGatewayRoutes(req.NodeID); rerr == nil {
			for i := range routes {
				rt := routes[i]
				if rt.Mode == model.GatewayModeRealitySelf && rt.BackendPort == oldHTTPSPort {
					rt.BackendPort = settings.HTTPSPort
					rt.UpdatedTime = now
					_ = h.repo.SaveGatewayRoute(&rt)
				}
			}
		}
		oldDest := fmt.Sprintf("127.0.0.1:%d", oldHTTPSPort)
		newDest := fmt.Sprintf("127.0.0.1:%d", settings.HTTPSPort)
		seenK := make(map[int64]bool)
		if ins, ierr := h.repo.ListNodeInboundsByNode(req.NodeID); ierr == nil {
			for i := range ins {
				row := ins[i]
				if row.RealityMode != "self" {
					continue
				}
				in, perr := inboundFromModel(row)
				if perr != nil || in.Security.RealityDest != oldDest {
					continue
				}
				in.Security.RealityDest = newDest
				if applyInboundToModel(in, &row) == nil {
					row.UpdatedTime = now
					if h.repo.SaveNodeInbound(&row) == nil && row.KernelID > 0 && !seenK[row.KernelID] {
						seenK[row.KernelID] = true
						affectedKernelIDs = append(affectedKernelIDs, row.KernelID)
					}
				}
			}
		}
	}
	unlock()

	data, applyErr := h.applyNodeGateway(req.NodeID)
	var warns []string
	if applyErr != nil {
		warns = append(warns, "网关下发失败: "+applyErr.Error())
	}
	for _, kid := range affectedKernelIDs {
		if kerr := h.applyKernel(kid, false); kerr != nil {
			warns = append(warns, "同步 Reality 回落端口到内核失败: "+kerr.Error())
		}
	}
	if len(warns) > 0 {
		response.WriteJSON(w, response.R{Code: 0, Msg: "设置已保存，但" + strings.Join(warns, "；"), TS: time.Now().UnixMilli()})
		return
	}
	response.WriteJSON(w, response.OK(data))
}

func (h *Handler) gatewayRouteList(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		response.WriteJSON(w, response.ErrDefault("请求失败"))
		return
	}
	var req struct {
		NodeID int64 `json:"nodeId"`
	}
	_ = decodeJSON(r.Body, &req)
	rows, err := h.repo.ListGatewayRoutes(req.NodeID)
	if err != nil {
		response.WriteJSON(w, response.Err(-2, err.Error()))
		return
	}
	nodeNames := make(map[int64]string)
	out := make([]gatewayRouteView, 0, len(rows))
	for _, row := range rows {
		name, ok := nodeNames[row.NodeID]
		if !ok {
			if n, err := h.repo.GetNodeByID(row.NodeID); err == nil && n != nil {
				name = n.Name
			}
			nodeNames[row.NodeID] = name
		}
		kernelType := ""
		protocol := ""
		if row.InboundID > 0 {
			if inRow, ierr := h.repo.GetNodeInbound(row.InboundID); ierr == nil && inRow != nil {
				protocol = inRow.Protocol
				if kRow, kerr := h.repo.GetNodeKernel(inRow.KernelID); kerr == nil && kRow != nil {
					kernelType = kRow.KernelType
				}
			}
		}
		certUsers := h.findCertReferrerInbounds(row.NodeID, row.Domain, row.InboundID)
		out = append(out, gatewayRouteView{
			ID:            row.ID,
			NodeID:        row.NodeID,
			NodeName:      name,
			InboundID:     row.InboundID,
			KernelType:    kernelType,
			Protocol:      protocol,
			CertUsers:     certUsers,
			Domain:        row.Domain,
			Mode:          row.Mode,
			BackendPort:   row.BackendPort,
			ProxyPort:     row.ProxyPort,
			UseCFHeaders:  row.UseCFHeaders == 1,
			DecoyTemplate: row.DecoyTemplate,
			Remark:        row.Remark,
			Enabled:       row.Enabled == 1,
			UpdatedTime:   row.UpdatedTime,
		})
	}
	response.WriteJSON(w, response.OK(out))
}

func (h *Handler) gatewayRouteSave(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		response.WriteJSON(w, response.ErrDefault("请求失败"))
		return
	}
	var req struct {
		ID            int64  `json:"id"`
		NodeID        int64  `json:"nodeId"`
		Domain        string `json:"domain"`
		Mode          string `json:"mode"`
		BackendPort   int    `json:"backendPort"`
		ProxyPort     int    `json:"proxyPort"`
		UseCFHeaders  bool   `json:"useCfHeaders"`
		DecoyTemplate string `json:"decoyTemplate"`
		Remark        string `json:"remark"`
		Enabled       *bool  `json:"enabled"`
	}
	if err := decodeJSON(r.Body, &req); err != nil {
		response.WriteJSON(w, response.ErrDefault("请求参数错误"))
		return
	}
	req.Domain = strings.ToLower(strings.TrimSpace(req.Domain))
	if req.NodeID <= 0 || !gatewayDomainRegex.MatchString(req.Domain) {
		response.WriteJSON(w, response.ErrDefault("请选择服务器并输入合法域名"))
		return
	}
	switch req.Mode {
	case model.GatewayModeRealitySelf, model.GatewayModeRealityNeighbor, model.GatewayModeCaddyProxy:
	default:
		response.WriteJSON(w, response.ErrDefault("无效路由模式"))
		return
	}
	settings, _ := h.ensureGatewaySettings(req.NodeID)
	httpsPort := settings.HTTPSPort
	if httpsPort <= 0 {
		httpsPort = 444
	}
	if req.Mode == model.GatewayModeRealitySelf && req.BackendPort == 0 {
		req.BackendPort = httpsPort
	}
	if req.BackendPort < 1 || req.BackendPort > 65535 {
		response.WriteJSON(w, response.ErrDefault("后端端口需在 1-65535 之间"))
		return
	}
	if req.Mode == model.GatewayModeCaddyProxy &&
		(req.BackendPort == 80 || req.BackendPort == 443 || req.BackendPort == httpsPort || req.BackendPort == settings.HTTPPort) {
		response.WriteJSON(w, response.ErrDefault(fmt.Sprintf("网站反代目标端口不能为网关占用端口 (80/443/%d/%d)，请填写你的本地应用端口", settings.HTTPPort, httpsPort)))
		return
	}
	if req.Mode == model.GatewayModeRealitySelf && req.ProxyPort != 0 {
		if req.ProxyPort < 1 || req.ProxyPort > 65535 || req.ProxyPort == 80 || req.ProxyPort == 443 || req.ProxyPort == httpsPort || req.ProxyPort == settings.HTTPPort {
			response.WriteJSON(w, response.ErrDefault(fmt.Sprintf("真实业务反代端口不能为网关占用端口 (80/443/%d/%d)，请填写 1-65535 之间的本地应用端口", settings.HTTPPort, httpsPort)))
			return
		}
	}

	if dup, _ := h.repo.GetGatewayRouteByNodeDomain(req.NodeID, req.Domain); dup != nil && dup.ID != req.ID {
		response.WriteJSON(w, response.ErrDefault(fmt.Sprintf("域名 %s 在该服务器已存在", req.Domain)))
		return
	}

	now := time.Now().UnixMilli()
	row := model.GatewayRoute{
		ID:            req.ID,
		NodeID:        req.NodeID,
		Domain:        req.Domain,
		Mode:          req.Mode,
		BackendPort:   req.BackendPort,
		ProxyPort:     req.ProxyPort,
		UseCFHeaders:  boolToInt(req.UseCFHeaders),
		DecoyTemplate: firstNonEmpty(strings.TrimSpace(req.DecoyTemplate), "ai_hub"),
		Remark:        strings.TrimSpace(req.Remark),
		Enabled:       1,
		CreatedTime:   now,
		UpdatedTime:   now,
	}
	if req.ID > 0 {
		existing, err := h.repo.GetGatewayRoute(req.ID)
		if err != nil || existing == nil {
			response.WriteJSON(w, response.ErrDefault("路由不存在"))
			return
		}
		row.CreatedTime = existing.CreatedTime
		row.InboundID = existing.InboundID
		row.Enabled = existing.Enabled
		// If editing a reality_self route that is currently bound to an active Reality inbound,
		// preserve the inbound's Xray loopback port unless explicitly changed.
		if existing.InboundID > 0 && req.Mode == model.GatewayModeRealitySelf && req.BackendPort == httpsPort && existing.BackendPort != httpsPort {
			row.BackendPort = existing.BackendPort
		}
	}
	if req.Enabled != nil {
		row.Enabled = boolToInt(*req.Enabled)
	}
	if err := h.repo.SaveGatewayRoute(&row); err != nil {
		response.WriteJSON(w, response.Err(-2, err.Error()))
		return
	}
	if _, err := h.applyNodeGateway(row.NodeID); err != nil {
		response.WriteJSON(w, response.R{
			Code: 0,
			Msg:  "路由已保存，但下发到服务器失败: " + err.Error(),
			TS:   now,
			Data: map[string]interface{}{"id": row.ID},
		})
		return
	}
	response.WriteJSON(w, response.OK(map[string]interface{}{"id": row.ID}))
}

func (h *Handler) gatewayRouteDelete(w http.ResponseWriter, r *http.Request) {
	id := idFromBody(r, w)
	if id <= 0 {
		return
	}
	row, err := h.repo.GetGatewayRoute(id)
	if err != nil || row == nil {
		response.WriteJSON(w, response.ErrDefault("路由不存在"))
		return
	}
	if row.InboundID > 0 {
		if bound, _ := h.repo.GetNodeInbound(row.InboundID); bound != nil && bound.Reuse443 == 1 {
			response.WriteJSON(w, response.ErrDefault(fmt.Sprintf("该 443 路由正被节点「%s」复用，请先在「节点」页关闭该节点的 443 复用或删除该节点后再删除", bound.Name)))
			return
		}
	}
	if certRefs := h.findCertReferrerInbounds(row.NodeID, row.Domain, 0); len(certRefs) > 0 {
		response.WriteJSON(w, response.ErrDefault(fmt.Sprintf("该域名的 SSL 证书正被节点「%s」共享复用，删除会导致证书停止自动续签；请先修改或删除对应节点后再删除", strings.Join(certRefs, "、"))))
		return
	}
	if err := h.repo.DeleteGatewayRoute(id); err != nil {
		response.WriteJSON(w, response.Err(-2, err.Error()))
		return
	}
	if _, err := h.applyNodeGateway(row.NodeID); err != nil {
		response.WriteJSON(w, response.R{Code: 0, Msg: "已删除，但同步网关失败: " + err.Error(), TS: time.Now().UnixMilli()})
		return
	}
	response.WriteJSON(w, response.OKEmpty())
}

func (h *Handler) gatewayControl(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		response.WriteJSON(w, response.ErrDefault("请求失败"))
		return
	}
	var req struct {
		NodeID  int64  `json:"nodeId"`
		Service string `json:"service"` // nginx | caddy | all
		Action  string `json:"action"`  // start | stop | restart | reload | upgrade_caddy | upgrade_nginx
		Version string `json:"version"` // optional target version for caddy (e.g. "v2.10.2")
		Channel string `json:"channel"` // optional channel for nginx ("distro" | "official")
	}
	if err := decodeJSON(r.Body, &req); err != nil || req.NodeID <= 0 {
		response.WriteJSON(w, response.ErrDefault("参数错误"))
		return
	}
	timeout := gatewayCommandTimeout
	if req.Action == "upgrade_caddy" || req.Action == "upgrade_nginx" {
		timeout = gatewayInstallTimeout
	}
	payload := map[string]interface{}{
		"service": req.Service,
		"action":  req.Action,
	}
	if v := strings.TrimSpace(req.Version); v != "" {
		payload["version"] = v
	}
	if ch := strings.TrimSpace(req.Channel); ch != "" {
		payload["channel"] = ch
	}
	res, err := h.wsServer.SendCommand(req.NodeID, "GatewayControl", payload, timeout)
	if err != nil {
		response.WriteJSON(w, response.ErrDefault("网关控制失败: "+err.Error()))
		return
	}
	response.WriteJSON(w, response.OK(res.Data))
}

var (
	caddyVersionsMu       sync.Mutex
	caddyVersionsCache    []gatewayVersionItem
	caddyVersionsCachedAt time.Time
)

type gatewayVersionItem struct {
	Version     string `json:"version"`
	PublishedAt string `json:"publishedAt,omitempty"`
	Prerelease  bool   `json:"prerelease,omitempty"`
}

func (h *Handler) gatewayVersions(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		response.WriteJSON(w, response.ErrDefault("请求失败"))
		return
	}
	caddyVersionsMu.Lock()
	cached := caddyVersionsCache
	fresh := len(cached) > 0 && time.Since(caddyVersionsCachedAt) < 15*time.Minute
	caddyVersionsMu.Unlock()

	if !fresh {
		if fetched, err := fetchCaddyReleases(); err == nil && len(fetched) > 0 {
			caddyVersionsMu.Lock()
			caddyVersionsCache = fetched
			caddyVersionsCachedAt = time.Now()
			cached = fetched
			caddyVersionsMu.Unlock()
		} else if len(cached) == 0 {
			cached = []gatewayVersionItem{
				{Version: "v2.10.2"},
				{Version: "v2.10.0"},
				{Version: "v2.9.1"},
			}
		}
	}
	response.WriteJSON(w, response.OK(map[string]interface{}{
		"caddy": cached,
	}))
}

func fetchCaddyReleases() ([]gatewayVersionItem, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, "https://api.github.com/repos/caddyserver/caddy/releases?per_page=15", nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Accept", "application/vnd.github+json")
	req.Header.Set("User-Agent", "vpsoso-box")
	if tok := strings.TrimSpace(githubToken()); tok != "" {
		req.Header.Set("Authorization", "Bearer "+tok)
	}
	resp, err := (&http.Client{Timeout: 10 * time.Second}).Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("github status %d", resp.StatusCode)
	}
	var releases []struct {
		TagName     string `json:"tag_name"`
		PublishedAt string `json:"published_at"`
		Prerelease  bool   `json:"prerelease"`
		Draft       bool   `json:"draft"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&releases); err != nil {
		return nil, err
	}
	out := make([]gatewayVersionItem, 0, len(releases))
	for _, rel := range releases {
		if rel.Draft || rel.Prerelease || !strings.HasPrefix(rel.TagName, "v2.") {
			continue
		}
		pub := rel.PublishedAt
		if len(pub) >= 10 {
			pub = pub[:10]
		}
		out = append(out, gatewayVersionItem{
			Version:     rel.TagName,
			PublishedAt: pub,
			Prerelease:  rel.Prerelease,
		})
	}
	return out, nil
}

func (h *Handler) gatewayApply(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		response.WriteJSON(w, response.ErrDefault("请求失败"))
		return
	}
	var req struct {
		NodeID int64 `json:"nodeId"`
		DryRun bool  `json:"dryRun"`
	}
	if err := decodeJSON(r.Body, &req); err != nil || req.NodeID <= 0 {
		response.WriteJSON(w, response.ErrDefault("请选择有效的服务器"))
		return
	}
	data, err := h.applyNodeGatewayWithOptions(req.NodeID, req.DryRun)
	if err != nil {
		prefix := "同步 443 网关失败: "
		if req.DryRun {
			prefix = "443 网关预检未通过: "
		}
		response.WriteJSON(w, response.ErrDefault(prefix+err.Error()))
		return
	}
	response.WriteJSON(w, response.OK(data))
}

func (h *Handler) gatewayListCerts(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		response.WriteJSON(w, response.ErrDefault("请求失败"))
		return
	}
	var req struct {
		NodeID int64 `json:"nodeId"`
	}
	if err := decodeJSON(r.Body, &req); err != nil || req.NodeID <= 0 {
		response.WriteJSON(w, response.ErrDefault("请选择有效的服务器"))
		return
	}
	// Query GatewayStatus (object payload) instead of bare-array GatewayListCerts
	// so SendCommand's map[string]interface{} decoder always returns certs cleanly
	// across ALL agent versions without returning null.
	res, err := h.wsServer.SendCommand(req.NodeID, "GatewayStatus", map[string]interface{}{
		"includeLogs": false,
	}, gatewayCommandTimeout)
	if err != nil {
		response.WriteJSON(w, response.ErrDefault("获取 Caddy 证书列表失败: "+err.Error()))
		return
	}
	certs := []interface{}{}
	if res.Data != nil {
		if raw, ok := res.Data["certs"].([]interface{}); ok {
			certs = raw
		}
	}
	response.WriteJSON(w, response.OK(certs))
}

func extractGatewayCertByDomain(data map[string]interface{}, domain string) (certFile, keyFile string, ok bool) {
	if data == nil {
		return "", "", false
	}
	rawCerts, exists := data["certs"].([]interface{})
	if !exists {
		return "", "", false
	}
	want := strings.ToLower(strings.TrimSpace(domain))
	for _, item := range rawCerts {
		cm, isMap := item.(map[string]interface{})
		if !isMap {
			continue
		}
		dom, _ := cm["domain"].(string)
		if strings.ToLower(strings.TrimSpace(dom)) != want {
			continue
		}
		cf, _ := cm["certFile"].(string)
		kf, _ := cm["keyFile"].(string)
		if strings.TrimSpace(cf) != "" && strings.TrimSpace(kf) != "" {
			return strings.TrimSpace(cf), strings.TrimSpace(kf), true
		}
	}
	return "", "", false
}

// ensureGatewayCertForDomain guarantees that the node's 443 Gateway (Caddy via
// Nginx 80 -> 81 HTTP-01) holds a real Let's Encrypt / ZeroSSL certificate for
// domain, returning its on-disk (certFile, keyFile) paths. If Caddy already
// issued a cert for domain, it returns immediately without touching routes.
// Otherwise it creates/upgrades a Caddy cert-issuance route, applies the
// gateway, and polls until the cert appears on disk.
func (h *Handler) ensureGatewayCertForDomain(nodeID int64, domain string, blockCF bool) (string, string, error) {
	domain = strings.ToLower(strings.TrimSpace(domain))
	if domain == "" || !gatewayDomainRegex.MatchString(domain) {
		return "", "", fmt.Errorf("请填写解析到本机的合法域名（例如 node.yourdomain.com）")
	}
	res, err := h.wsServer.SendCommand(nodeID, "GatewayStatus", map[string]interface{}{
		"includeLogs": false,
	}, gatewayCommandTimeout)
	if err != nil {
		return "", "", fmt.Errorf("查询 443 网关状态失败: %v", err)
	}
	ngInst, _ := res.Data["nginxInstalled"].(bool)
	cdInst, _ := res.Data["caddyInstalled"].(bool)
	if !ngInst || !cdInst {
		return "", "", fmt.Errorf("该服务器尚未安装 443 网关（Nginx + Caddy），请先前往「服务器 → 配置 → 443 网关」一键安装，或切换为自签证书")
	}
	if cf, kf, found := extractGatewayCertByDomain(res.Data, domain); found {
		return cf, kf, nil
	}

	// Fast DNS/CF guard before triggering ACME HTTP-01 issuance (bypasses OS cache via 1.1.1.1/8.8.8.8).
	if blockCF {
		dnsCtx, cancel := context.WithTimeout(context.Background(), 4*time.Second)
		ips, dnsErr := sniResolveIPs(dnsCtx, domain)
		cancel()
		if dnsErr == nil {
			for _, ip := range ips {
				if isCloudflareIP(ip) {
					return "", "", fmt.Errorf("域名 %s 已开启 Cloudflare 小黄云（CDN 代理），443 网关无法直连签发正规证书且节点不可直连，请切为仅 DNS（灰云）后重试", domain)
				}
			}
		}
	}

	settings, _ := h.ensureGatewaySettings(nodeID)
	httpsPort := settings.HTTPSPort
	if httpsPort <= 0 {
		httpsPort = 444
	}
	now := time.Now().UnixMilli()
	existing, _ := h.repo.GetGatewayRouteByNodeDomain(nodeID, domain)
	if existing == nil {
		row := model.GatewayRoute{
			NodeID:        nodeID,
			InboundID:     0,
			Domain:        domain,
			Mode:          model.GatewayModeRealitySelf,
			BackendPort:   httpsPort,
			DecoyTemplate: "ai_hub",
			Remark:        "443 网关自动签发证书",
			Enabled:       1,
			CreatedTime:   now,
			UpdatedTime:   now,
		}
		if err := h.repo.SaveGatewayRoute(&row); err != nil {
			return "", "", fmt.Errorf("创建 443 网关证书路由失败: %v", err)
		}
	} else if existing.Mode == model.GatewayModeRealityNeighbor {
		existing.Mode = model.GatewayModeRealitySelf
		existing.Enabled = 1
		if strings.TrimSpace(existing.DecoyTemplate) == "" {
			existing.DecoyTemplate = "ai_hub"
		}
		existing.UpdatedTime = now
		if err := h.repo.SaveGatewayRoute(existing); err != nil {
			return "", "", fmt.Errorf("更新 443 网关证书路由失败: %v", err)
		}
	}

	if _, err := h.applyNodeGateway(nodeID); err != nil {
		return "", "", fmt.Errorf("下发 443 网关申请证书失败: %v", err)
	}

	// Poll GatewayStatus until Caddy finishes HTTP-01 issuance (typically 3-8s).
	deadline := time.Now().Add(26 * time.Second)
	for {
		time.Sleep(1500 * time.Millisecond)
		stRes, stErr := h.wsServer.SendCommand(nodeID, "GatewayStatus", map[string]interface{}{
			"includeLogs": false,
		}, gatewayCommandTimeout)
		if stErr == nil {
			if cf, kf, found := extractGatewayCertByDomain(stRes.Data, domain); found {
				return cf, kf, nil
			}
		}
		if time.Now().After(deadline) {
			break
		}
	}
	return "", "", fmt.Errorf("443 网关正在为 %s 申请正规证书（等待超时），请确认域名已解析到本机 IP（灰云）且公网 80 端口放行，约 10 秒后重试即可直接复用", domain)
}

func (h *Handler) gatewayScanNeighbors(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		response.WriteJSON(w, response.ErrDefault("请求失败"))
		return
	}
	var req struct {
		NodeID      int64    `json:"nodeId"`
		Targets     []string `json:"targets"`
		Port        int      `json:"port"`
		Concurrency int      `json:"concurrency"`
		TimeoutMs   int      `json:"timeoutMs"`
		TopN        int      `json:"topN"`
		MaxHosts    int      `json:"maxHosts"`
	}
	if err := decodeJSON(r.Body, &req); err != nil || req.NodeID <= 0 {
		response.WriteJSON(w, response.ErrDefault("请选择要扫描邻居的服务器"))
		return
	}
	res, err := h.wsServer.SendCommand(req.NodeID, "RealityScanNeighbors", map[string]interface{}{
		"targets":     req.Targets,
		"port":        req.Port,
		"concurrency": req.Concurrency,
		"timeoutMs":   req.TimeoutMs,
		"topN":        req.TopN,
		"maxHosts":    req.MaxHosts,
	}, neighborScanTimeout)
	if err != nil {
		response.WriteJSON(w, response.ErrDefault("邻居域名扫描失败: "+err.Error()))
		return
	}
	response.WriteJSON(w, response.OK(res.Data))
}
