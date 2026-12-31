package handler

import (
	"context"
	"errors"
	"fmt"
	"net"
	"net/http"
	"strconv"
	"strings"
	"syscall"
	"time"

	"go-backend/internal/http/response"
	"go-backend/internal/kernel"
	"go-backend/internal/store/model"
)

type diagnoseStep struct {
	Key     string `json:"key"`
	Title   string `json:"title"`
	Status  string `json:"status"` // "ok" | "warn" | "fail" | "skip"
	Summary string `json:"summary"`
	Detail  string `json:"detail,omitempty"`
}

type inboundDiagnoseReport struct {
	InboundID   int64          `json:"inboundId"`
	InboundName string         `json:"inboundName"`
	NodeName    string         `json:"nodeName"`
	Protocol    string         `json:"protocol"`
	Endpoint    string         `json:"endpoint"`
	KernelType  string         `json:"kernelType"`
	KernelVer   string         `json:"kernelVersion"`
	Verdict     string         `json:"verdict"`     // "ok" | "warn" | "fail"
	VerdictText string         `json:"verdictText"` // human-readable root cause
	Steps       []diagnoseStep `json:"steps"`
	Suggestions []string       `json:"suggestions"`
	CheckedAt   int64          `json:"checkedAt"`
}

func isXrayMLKEMVersion(version string) bool {
	v := strings.TrimPrefix(strings.TrimSpace(version), "v")
	parts := strings.Split(v, ".")
	if len(parts) < 3 {
		return false
	}
	major, err1 := strconv.Atoi(parts[0])
	minor, err2 := strconv.Atoi(parts[1])
	patchStr := parts[2]
	for i := 0; i < len(patchStr); i++ {
		if patchStr[i] < '0' || patchStr[i] > '9' {
			patchStr = patchStr[:i]
			break
		}
	}
	patch, err3 := strconv.Atoi(patchStr)
	if err1 != nil || err2 != nil || err3 != nil {
		return false
	}
	if major > 26 {
		return true
	}
	if major == 26 && (minor > 9 || (minor == 9 && patch >= 8)) {
		return true
	}
	return false
}

// probeTCPDetailed distinguishes OK, RST (connection refused), DROP (timeout), DNS failure, and no-route.
func probeTCPDetailed(ctx context.Context, host string, port int) (ok bool, kind string, latencyMs int64, errText string) {
	start := time.Now()
	conn, err := reachDial(ctx, net.JoinHostPort(host, strconv.Itoa(port)))
	if err == nil {
		_ = conn.Close()
		ms := time.Since(start).Milliseconds()
		if ms < 1 {
			ms = 1
		}
		return true, "ok", ms, ""
	}
	if panelNoRoute(err) {
		return false, "no_route", 0, errPanelNoRoute.Error()
	}
	var dnsErr *net.DNSError
	if errors.As(err, &dnsErr) {
		return false, "dns", 0, "域名 DNS 解析失败"
	}
	if errors.Is(err, syscall.ECONNREFUSED) {
		return false, "rst", 0, "端口返回 TCP RST（连接被拒绝，服务未监听该端口或被防火墙主动拒绝）"
	}
	var netErr net.Error
	if errors.As(err, &netErr) && netErr.Timeout() {
		return false, "timeout", 0, "TCP 连接超时（数据包被丢弃：可能是云服务器安全组/UFW 未放行端口，或 IP/端口被阻断）"
	}
	return false, "error", 0, err.Error()
}

// inboundDiagnose runs a 5-step deep diagnostic for a built inbound and returns
// step-by-step findings plus an automated root-cause verdict and fix list.
func (h *Handler) inboundDiagnose(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		response.WriteJSON(w, response.ErrDefault("请求失败"))
		return
	}
	var req struct {
		ID int64 `json:"id"`
	}
	if err := decodeJSON(r.Body, &req); err != nil || req.ID <= 0 {
		response.WriteJSON(w, response.ErrDefault("请选择有效的入站节点"))
		return
	}

	row, err := h.repo.GetNodeInbound(req.ID)
	if err != nil || row == nil {
		response.WriteJSON(w, response.ErrDefault("入站节点不存在"))
		return
	}
	if isExternalInbound(row) {
		response.WriteJSON(w, response.ErrDefault("外部导入节点请使用连通性测试"))
		return
	}

	node, _ := h.repo.GetNodeByID(row.NodeID)
	k, _ := h.repo.GetNodeKernel(row.KernelID)
	in, _ := inboundFromModel(*row)

	nodeOnline := node != nil && node.Status == 1
	shareHost := ""
	if node != nil {
		shareHost = firstNonEmpty(strings.TrimSpace(row.ShareHost), inboundShareAddress(row, node))
	}
	publicPort := row.Port
	if row.Reuse443 == 1 {
		publicPort = 443
	}

	report := inboundDiagnoseReport{
		InboundID:   row.ID,
		InboundName: row.Name,
		Protocol:    row.Protocol,
		Endpoint:    net.JoinHostPort(shareHost, strconv.Itoa(publicPort)),
		Steps:       make([]diagnoseStep, 0, 5),
		Suggestions: []string{},
		CheckedAt:   time.Now().UnixMilli(),
	}
	if node != nil {
		report.NodeName = node.Name
	}
	if k != nil {
		report.KernelType = k.KernelType
		report.KernelVer = k.Version
	}

	addSuggestion := func(s string) {
		for _, existing := range report.Suggestions {
			if existing == s {
				return
			}
		}
		report.Suggestions = append(report.Suggestions, s)
	}

	// =========================================================================
	// Step 1: Server online + Kernel process + 443 Gateway status
	// =========================================================================
	kernelOK := false
	gatewayOK := true
	var step1Detail []string
	if !nodeOnline {
		report.Steps = append(report.Steps, diagnoseStep{
			Key:     "kernel_and_gateway",
			Title:   "1. 进程、监听与 443 网关状态",
			Status:  "fail",
			Summary: "所属服务器当前离线",
			Detail:  "Agent 未连接到主控面板，无法下发配置或执行远端探测。",
		})
		addSuggestion("先检查服务器是否开机、Agent 服务是否正常运行（systemctl status vpsoso-agent）。")
	} else if k == nil || k.Status != kernelStatusRunning {
		statusDesc := "内核未安装"
		if k != nil {
			statusDesc = fmt.Sprintf("内核状态异常（%s）", k.Status)
			if strings.TrimSpace(k.LastError) != "" {
				step1Detail = append(step1Detail, "最近报错: "+k.LastError)
			}
		}
		report.Steps = append(report.Steps, diagnoseStep{
			Key:     "kernel_and_gateway",
			Title:   "1. 进程、监听与 443 网关状态",
			Status:  "fail",
			Summary: statusDesc,
			Detail:  strings.Join(step1Detail, "；"),
		})
		addSuggestion("前往「服务器 → 配置 → 内核管理」查看内核日志并重新启动内核。")
	} else {
		kernelOK = true
		step1Detail = append(step1Detail, fmt.Sprintf("内核 %s (%s) 运行中，本地监听 %s:%d", k.KernelType, firstNonEmpty(k.Version, "未知版本"), firstNonEmpty(row.Listen, "::"), row.Port))
		if row.Enabled != 1 {
			step1Detail = append(step1Detail, "该入站当前处于停用状态")
		}
		if row.Reuse443 == 1 {
			gw, _ := h.repo.GetNodeGateway(row.NodeID)
			rt, _ := h.repo.GetGatewayRouteByInbound(row.ID)
			if gw == nil || gw.Status != "running" {
				gatewayOK = false
				step1Detail = append(step1Detail, "已开启 443 复用，但 443 网关未运行（当前: "+firstNonEmpty(gwStatusText(gw), "未安装")+"）")
				addSuggestion("前往「服务器 → 配置 → 443 网关」安装并启动原生 Nginx + Caddy 网关，或在入站编辑中关闭「复用 443 端口」。")
			} else if rt == nil || rt.Enabled != 1 {
				gatewayOK = false
				step1Detail = append(step1Detail, "443 网关运行中，但未找到该入站对应的 SNI 路由记录")
				addSuggestion("重新编辑并保存该入站，或前往「配置 → 443 网关」点击「重新下发全部路由」。")
			} else {
				step1Detail = append(step1Detail, fmt.Sprintf("443 网关运行正常，SNI %s → 127.0.0.1:%d", rt.Domain, rt.BackendPort))
			}
		} else if isLoopbackListen(row.Listen) {
			gatewayOK = false
			step1Detail = append(step1Detail, "监听地址为本机回环 "+row.Listen+"，但未开启 443 复用，公网客户端无法直连")
			addSuggestion("编辑该入站，将监听地址改为 :: 或 0.0.0.0，或者开启「复用 443 端口」。")
		}

		st := "ok"
		sum := "内核与监听配置正常"
		if !gatewayOK {
			st = "fail"
			sum = "监听地址或 443 网关配置存在故障"
		} else if row.Enabled != 1 {
			st = "warn"
			sum = "内核运行中，但该节点已被停用"
			addSuggestion("在节点列表右侧打开启用开关以恢复服务。")
		}
		report.Steps = append(report.Steps, diagnoseStep{
			Key:     "kernel_and_gateway",
			Title:   "1. 进程、监听与 443 网关状态",
			Status:  st,
			Summary: sum,
			Detail:  strings.Join(step1Detail, "；"),
		})
	}

	// =========================================================================
	// Step 2: Reality Dest reachability / Chain Outbound reachability
	// =========================================================================
	step2 := diagnoseStep{
		Key:     "upstream_and_dest",
		Title:   "2. 伪装回落目标 / 链式出站连通性",
		Status:  "skip",
		Summary: "该协议无额外上游目标（直连模式）",
	}
	if nodeOnline {
		var checks []string
		step2Fail := false
		step2Warn := false
		ranCheck := false

		if in.Security.Type == kernel.SecurityReality {
			dest := strings.TrimSpace(in.Security.RealityDest)
			if dest == "" && strings.TrimSpace(in.Security.SNI) != "" {
				dest = net.JoinHostPort(strings.TrimSpace(in.Security.SNI), "443")
			}
			dHost, dPortStr, splitErr := net.SplitHostPort(dest)
			dPort, _ := strconv.Atoi(dPortStr)
			if splitErr == nil && dHost != "" && dPort > 0 {
				ranCheck = true
				data, pingErr := nodeLatencyPing(h, row.NodeID, dHost, dPort)
				if pingErr != nil {
					step2Warn = true
					checks = append(checks, fmt.Sprintf("Reality 回落目标 %s 探测失败: %v", dest, pingErr))
				} else if !asBool(data["success"], false) {
					step2Fail = true
					checks = append(checks, fmt.Sprintf("服务器无法连通 Reality 回落目标 %s（握手将被卡死）", dest))
					if strings.HasPrefix(dest, "127.0.0.1:") {
						addSuggestion("本机回落端口 " + dest + " 无响应，请前往「配置 → 443 网关」检查 Caddy 是否正常运行。")
					} else {
						addSuggestion("当前 VPS 无法访问伪装目标 " + dest + "，请更换其他邻居域名或改用 yahoo.com。")
					}
				} else {
					ms := int64(asFloat(data["averageTime"], 0) + 0.5)
					checks = append(checks, fmt.Sprintf("Reality 回落目标 %s 连通正常（%d ms）", dest, max(ms, 1)))
				}
			}
		}

		if row.OutboundID > 0 {
			ranCheck = true
			target, _ := h.repo.GetNodeInbound(row.OutboundID)
			if target == nil {
				step2Fail = true
				checks = append(checks, "绑定的链式落地出站已被删除")
				addSuggestion("前往「链式代理」重新绑定有效的出站落地节点。")
			} else if ep, epErr := h.chainEndpoint(target, row.NodeID); epErr != nil {
				step2Fail = true
				checks = append(checks, "链式出站参数异常: "+epErr.Error())
			} else {
				data, pingErr := nodeLatencyPing(h, row.NodeID, ep.Host, ep.Port)
				if pingErr != nil {
					step2Warn = true
					checks = append(checks, fmt.Sprintf("链式落地 %s (%s:%d) 探测超时: %v", target.Name, ep.Host, ep.Port, pingErr))
				} else if !asBool(data["success"], false) {
					step2Fail = true
					checks = append(checks, fmt.Sprintf("前置机无法连通落地出站 %s (%s:%d)", target.Name, ep.Host, ep.Port))
					addSuggestion(fmt.Sprintf("前置服务器到落地机 %s:%d 不通，请检查落地机防火墙端口或更换落地节点。", ep.Host, ep.Port))
				} else {
					ms := int64(asFloat(data["averageTime"], 0) + 0.5)
					checks = append(checks, fmt.Sprintf("链式落地 %s (%s:%d) 连通正常（%d ms）", target.Name, ep.Host, ep.Port, max(ms, 1)))
				}
			}
		}

		if ranCheck {
			step2.Detail = strings.Join(checks, "；")
			if step2Fail {
				step2.Status = "fail"
				step2.Summary = "回落目标或链式落地不可达"
			} else if step2Warn {
				step2.Status = "warn"
				step2.Summary = "上游探测出现警告"
			} else {
				step2.Status = "ok"
				step2.Summary = "回落目标与上游出站均连通正常"
			}
		}
	} else {
		step2.Summary = "服务器离线，跳过远端回落/落地探测"
	}
	report.Steps = append(report.Steps, step2)

	// =========================================================================
	// Step 3: Panel TCPing to Public Endpoint (OK / RST / DROP timeout)
	// =========================================================================
	panelProbeOK := false
	panelProbeKind := "skip"
	if row.Protocol == kernel.ProtocolHysteria2 || row.Protocol == kernel.ProtocolTUIC || row.Protocol == kernel.ProtocolWireGuard {
		report.Steps = append(report.Steps, diagnoseStep{
			Key:     "panel_tcping",
			Title:   "3. 主控公网端口 TCP 连通性",
			Status:  "skip",
			Summary: fmt.Sprintf("%s 为 UDP 协议，跳过 TCP 端口握手检测", strings.ToUpper(row.Protocol)),
			Detail:  fmt.Sprintf("公网入口 %s:%d；请确保云厂商安全组与系统防火墙已放行 UDP/%d 端口。", shareHost, publicPort, publicPort),
		})
	} else if shareHost == "" || publicPort <= 0 {
		report.Steps = append(report.Steps, diagnoseStep{
			Key:     "panel_tcping",
			Title:   "3. 主控公网端口 TCP 连通性",
			Status:  "fail",
			Summary: "无法确定节点的公网访问地址或端口",
		})
	} else {
		ok, kind, ms, errText := probeTCPDetailed(r.Context(), shareHost, publicPort)
		panelProbeOK = ok
		panelProbeKind = kind
		switch kind {
		case "ok":
			report.Steps = append(report.Steps, diagnoseStep{
				Key:     "panel_tcping",
				Title:   "3. 主控公网端口 TCP 连通性",
				Status:  "ok",
				Summary: fmt.Sprintf("主控直连 %s:%d 成功（%d ms）", shareHost, publicPort, ms),
				Detail:  "公网 TCP 握手正常，端口对外可达。",
			})
		case "no_route":
			report.Steps = append(report.Steps, diagnoseStep{
				Key:     "panel_tcping",
				Title:   "3. 主控公网端口 TCP 连通性",
				Status:  "warn",
				Summary: "主控服务器无对应协议栈路由（常见于纯 IPv6 节点）",
				Detail:  errText,
			})
		case "rst":
			report.Steps = append(report.Steps, diagnoseStep{
				Key:     "panel_tcping",
				Title:   "3. 主控公网端口 TCP 连通性",
				Status:  "fail",
				Summary: fmt.Sprintf("主控连接 %s:%d 被拒绝（TCP RST）", shareHost, publicPort),
				Detail:  errText,
			})
			if publicPort == 443 {
				addSuggestion("443 端口返回 RST：请确认 443 网关（Nginx）或内核正在监听 443 端口，且未被其他进程抢占。")
			} else {
				addSuggestion(fmt.Sprintf("端口 %d 返回 RST：请检查内核是否正常运行，以及节点监听地址是否为 :: 或 0.0.0.0。", publicPort))
			}
		case "timeout":
			report.Steps = append(report.Steps, diagnoseStep{
				Key:     "panel_tcping",
				Title:   "3. 主控公网端口 TCP 连通性",
				Status:  "fail",
				Summary: fmt.Sprintf("主控连接 %s:%d 超时（DROP 无响应）", shareHost, publicPort),
				Detail:  errText,
			})
			addSuggestion(fmt.Sprintf("公网端口 %d 超时无响应：优先检查云厂商安全组 / UFW / firewalld 是否放行了 TCP %d；若确认已放行，尝试更换一个高位随机端口排除运营商/端口封锁。", publicPort, publicPort))
		default:
			report.Steps = append(report.Steps, diagnoseStep{
				Key:     "panel_tcping",
				Title:   "3. 主控公网端口 TCP 连通性",
				Status:  "fail",
				Summary: fmt.Sprintf("主控连接 %s:%d 失败", shareHost, publicPort),
				Detail:  errText,
			})
		}
	}

	// =========================================================================
	// Step 4: Protocol, SNI & Client Compatibility Audit
	// =========================================================================
	var auditErrors []string
	var auditWarns []string
	if k != nil && k.KernelType == kernel.TypeXray && in.Security.Type == kernel.SecurityReality && isXrayMLKEMVersion(k.Version) {
		auditWarns = append(auditWarns, fmt.Sprintf("当前 Xray 版本为 %s（v26.9.8+ 默认启用 Reality MLKEM768），Shadowrocket 小火箭客户端会出现连不上/超时现象", k.Version))
		addSuggestion("若使用小火箭（Shadowrocket），请前往「服务器 → 配置 → 内核管理」将 Xray 切换为兼容版本 v26.7.28。")
	}
	if in.Security.Type == kernel.SecurityReality && strings.TrimSpace(in.Security.SNI) != "" {
		sni := strings.TrimSpace(in.Security.SNI)
		sniRes := h.inspectRealitySNI(r.Context(), sni, row.NodeID, row.RealityMode)
		if sniRes.BehindCloudflare {
			auditErrors = append(auditErrors, fmt.Sprintf("Reality 伪装域名 %s 解析到了 Cloudflare 小黄云（%s），会导致握手失败或流量异常", sni, strings.Join(sniRes.ResolvedIPs, ", ")))
			addSuggestion("立即关闭该域名的 Cloudflare 小黄云（切为仅 DNS 灰云），或更换为未套 CF 的域名。")
		} else if !sniRes.OK && len(sniRes.Errors) > 0 {
			auditErrors = append(auditErrors, fmt.Sprintf("Reality 伪装域名 %s 体检不通过：%s", sni, strings.Join(sniRes.Errors, "；")))
			addSuggestion("更换支持 TLS 1.3 + HTTP/2 的伪装域名（如扫邻居获取或使用 yahoo.com）。")
		} else if len(sniRes.Warnings) > 0 {
			auditWarns = append(auditWarns, sniRes.Warnings...)
		}
	}
	if len(auditErrors) > 0 {
		report.Steps = append(report.Steps, diagnoseStep{
			Key:     "protocol_audit",
			Title:   "4. 协议参数、SNI 风险与客户端兼容审查",
			Status:  "fail",
			Summary: fmt.Sprintf("发现 %d 项严重协议/SNI 问题", len(auditErrors)),
			Detail:  strings.Join(append(auditErrors, auditWarns...), "；"),
		})
	} else if len(auditWarns) > 0 {
		report.Steps = append(report.Steps, diagnoseStep{
			Key:     "protocol_audit",
			Title:   "4. 协议参数、SNI 风险与客户端兼容审查",
			Status:  "warn",
			Summary: fmt.Sprintf("发现 %d 项兼容性提醒", len(auditWarns)),
			Detail:  strings.Join(auditWarns, "；"),
		})
	} else {
		report.Steps = append(report.Steps, diagnoseStep{
			Key:     "protocol_audit",
			Title:   "4. 协议参数、SNI 风险与客户端兼容审查",
			Status:  "ok",
			Summary: "协议参数、SNI 证书与主流客户端均兼容",
			Detail:  "未发现 Cloudflare 代理冲突、TLS 版本不足或客户端版本不兼容问题。",
		})
	}

	// =========================================================================
	// Step 5: Domestic 3-Carrier Reachability Comparison (GFW vs Firewall)
	// =========================================================================
	var domesticOK, domesticFail int
	var domesticSummary []string
	if lp, ok := h.nodeLatency.get(row.NodeID); ok && len(lp.Points) > 0 {
		for _, pt := range lp.Points {
			if pt.OK {
				domesticOK++
				domesticSummary = append(domesticSummary, fmt.Sprintf("%s %dms", pt.Name, pt.LatencyMs))
			} else {
				domesticFail++
				domesticSummary = append(domesticSummary, fmt.Sprintf("%s 超时", pt.Name))
			}
		}
	}
	if domesticOK+domesticFail == 0 {
		report.Steps = append(report.Steps, diagnoseStep{
			Key:     "domestic_reach",
			Title:   "5. 国内三网连通性对照（排查 IP/端口阻断）",
			Status:  "skip",
			Summary: "尚未配置国内延迟测试点",
			Detail:  "前往「分发 → 探针页 → 延迟测试点」勾选国内三网节点后，可自动比对主控与国内三网连通差异。",
		})
	} else if domesticOK == 0 && domesticFail > 0 {
		report.Steps = append(report.Steps, diagnoseStep{
			Key:     "domestic_reach",
			Title:   "5. 国内三网连通性对照（排查 IP/端口阻断）",
			Status:  "fail",
			Summary: fmt.Sprintf("国内 %d 个测试点全部超时（疑似服务器 IP 被国内阻断或路由故障）", domesticFail),
			Detail:  strings.Join(domesticSummary, " · "),
		})
		addSuggestion("该服务器到国内三网测试点全军覆没：如果主控端正常但国内不通，极可能是服务器 IP 被墙，建议使用「链式代理」或「中转转发」绕行，或更换机房 IP。")
	} else if domesticFail > 0 {
		report.Steps = append(report.Steps, diagnoseStep{
			Key:     "domestic_reach",
			Title:   "5. 国内三网连通性对照（排查 IP/端口阻断）",
			Status:  "warn",
			Summary: fmt.Sprintf("国内 %d/%d 个测试点正常（部分运营商丢包/超时）", domesticOK, domesticOK+domesticFail),
			Detail:  strings.Join(domesticSummary, " · "),
		})
	} else {
		report.Steps = append(report.Steps, diagnoseStep{
			Key:     "domestic_reach",
			Title:   "5. 国内三网连通性对照（排查 IP/端口阻断）",
			Status:  "ok",
			Summary: fmt.Sprintf("国内 %d 个测试点全部可达", domesticOK),
			Detail:  strings.Join(domesticSummary, " · "),
		})
	}

	// =========================================================================
	// Final Root-Cause Verdict
	// =========================================================================
	failCount := 0
	warnCount := 0
	for _, s := range report.Steps {
		if s.Status == "fail" {
			failCount++
		} else if s.Status == "warn" {
			warnCount++
		}
	}
	switch {
	case failCount > 0:
		report.Verdict = "fail"
		if !kernelOK || !gatewayOK {
			report.VerdictText = "服务侧异常：内核进程或 443 网关未就绪，请先修复下方标红项。"
		} else if panelProbeKind == "timeout" || panelProbeKind == "rst" {
			report.VerdictText = "公网端口不可达：请重点排查云厂商安全组/防火墙放行状态或更换端口。"
		} else if len(auditErrors) > 0 {
			report.VerdictText = "协议或伪装域名存在致命配置风险，请按建议修改后重新下发。"
		} else if domesticOK == 0 && domesticFail > 0 && panelProbeOK {
			report.VerdictText = "海外直连正常但国内三网全不通，高度疑似 IP/路由受限，建议套中转或换 IP。"
		} else {
			report.VerdictText = fmt.Sprintf("检测到 %d 项故障，请按下方排查建议逐项修复。", failCount)
		}
	case warnCount > 0:
		report.Verdict = "warn"
		report.VerdictText = fmt.Sprintf("节点基本可用，但存在 %d 项兼容性或网络警告（若特定客户端连不上，请优先查看警告项）。", warnCount)
	default:
		report.Verdict = "ok"
		report.VerdictText = "全链路 5 项体检全部通过！若个别设备仍连不上，请检查本地代理客户端时间同步（误差需 < 30 秒）或尝试更换端口排除运营商限速/QoS。"
	}

	response.WriteJSON(w, response.OK(report))
}

func gwStatusText(gw *model.NodeGateway) string {
	if gw == nil {
		return ""
	}
	return gw.Status
}
