package handler

import (
	"context"
	"crypto/tls"
	"fmt"
	"net"
	"net/http"
	"strings"
	"time"

	"go-backend/internal/http/response"
)

// Official Cloudflare public IPv4 & IPv6 ranges (https://www.cloudflare.com/ips/).
var cloudflareCIDRStrings = []string{
	// IPv4
	"173.245.48.0/20",
	"103.21.244.0/22",
	"103.22.200.0/22",
	"103.31.4.0/22",
	"141.101.64.0/18",
	"108.162.192.0/18",
	"190.93.240.0/20",
	"188.114.96.0/20",
	"197.234.240.0/22",
	"198.41.128.0/17",
	"162.158.0.0/15",
	"104.16.0.0/13",
	"104.24.0.0/14",
	"172.64.0.0/13",
	"131.0.72.0/22",
	// IPv6
	"2400:cb00::/32",
	"2606:4700::/32",
	"2803:f800::/32",
	"2405:b500::/32",
	"2405:8100::/32",
	"2a06:98c0::/29",
	"2c0f:f248::/32",
}

var cloudflareNets = func() []*net.IPNet {
	out := make([]*net.IPNet, 0, len(cloudflareCIDRStrings))
	for _, s := range cloudflareCIDRStrings {
		_, ipNet, err := net.ParseCIDR(s)
		if err == nil && ipNet != nil {
			out = append(out, ipNet)
		}
	}
	return out
}()

// isCloudflareIP reports whether ip belongs to Cloudflare's public proxy ranges.
func isCloudflareIP(ip net.IP) bool {
	if ip == nil {
		return false
	}
	for _, n := range cloudflareNets {
		if n.Contains(ip) {
			return true
		}
	}
	return false
}

// sniCheckResult holds the structured output of Reality SNI health & risk checks.
type sniCheckResult struct {
	OK               bool     `json:"ok"`
	Domain           string   `json:"domain"`
	ResolvedIPs      []string `json:"resolvedIps"`
	BehindCloudflare bool     `json:"behindCloudflare"`
	PointsToNode     bool     `json:"pointsToNode"`
	TLS13            bool     `json:"tls13"`
	H2               bool     `json:"h2"`
	TLSVersion       string   `json:"tlsVersion,omitempty"`
	ALPN             string   `json:"alpn,omitempty"`
	LatencyMs        int64    `json:"latencyMs,omitempty"`
	Warnings         []string `json:"warnings"`
	Errors           []string `json:"errors"`
}

func tlsVersionLabel(v uint16) string {
	switch v {
	case tls.VersionTLS13:
		return "TLS 1.3"
	case tls.VersionTLS12:
		return "TLS 1.2"
	case tls.VersionTLS11:
		return "TLS 1.1"
	case tls.VersionTLS10:
		return "TLS 1.0"
	default:
		return ""
	}
}

// sniResolveIPs queries authoritative public DNS (1.1.1.1 -> 8.8.8.8) directly
// before falling back to the OS resolver so Cloudflare orange/gray cloud toggles
// take effect within seconds instead of being stuck behind stale 5-min OS cache.
// Replaceable in unit tests.
var sniResolveIPs = func(ctx context.Context, host string) ([]net.IP, error) {
	for _, dnsServer := range []string{"1.1.1.1:53", "8.8.8.8:53"} {
		r := &net.Resolver{
			PreferGo: true,
			Dial: func(dCtx context.Context, network, _ string) (net.Conn, error) {
				d := net.Dialer{Timeout: 1500 * time.Millisecond}
				return d.DialContext(dCtx, "udp", dnsServer)
			},
		}
		if ips, err := r.LookupIP(ctx, "ip", host); err == nil && len(ips) > 0 {
			return ips, nil
		}
	}
	return net.DefaultResolver.LookupIP(ctx, "ip", host)
}

// sniProbeTLS performs a real TLS handshake to host:443 to verify TLS 1.3 + H2.
// Replaceable in unit tests.
var sniProbeTLS = func(ctx context.Context, host string) (tlsVersion uint16, alpn string, latencyMs int64, err error) {
	start := time.Now()
	dialer := &tls.Dialer{
		NetDialer: &net.Dialer{Timeout: 4 * time.Second},
		Config: &tls.Config{
			ServerName:         host,
			NextProtos:         []string{"h2", "http/1.1"},
			MinVersion:         tls.VersionTLS12,
			InsecureSkipVerify: false,
		},
	}
	conn, err := dialer.DialContext(ctx, "tcp", net.JoinHostPort(host, "443"))
	if err != nil {
		return 0, "", 0, err
	}
	defer conn.Close()
	tlsConn, ok := conn.(*tls.Conn)
	if !ok {
		return 0, "", 0, fmt.Errorf("unexpected tls connection type")
	}
	state := tlsConn.ConnectionState()
	ms := time.Since(start).Milliseconds()
	if ms < 1 {
		ms = 1
	}
	return state.Version, state.NegotiatedProtocol, ms, nil
}

// inspectRealitySNI validates a domain for Reality SNI usage.
// mode: "real" | "self" | "manual" | "neighbor" | ""
func (h *Handler) inspectRealitySNI(ctx context.Context, rawDomain string, nodeID int64, mode string) sniCheckResult {
	domain := strings.ToLower(strings.TrimSpace(rawDomain))
	domain = strings.TrimPrefix(domain, "https://")
	domain = strings.TrimPrefix(domain, "http://")
	if idx := strings.IndexByte(domain, '/'); idx >= 0 {
		domain = domain[:idx]
	}
	if hostOnly, _, err := net.SplitHostPort(domain); err == nil && hostOnly != "" {
		domain = hostOnly
	}

	res := sniCheckResult{
		OK:          true,
		Domain:      domain,
		ResolvedIPs: []string{},
		Warnings:    []string{},
		Errors:      []string{},
	}

	if domain == "" || !gatewayDomainRegex.MatchString(domain) || strings.HasPrefix(domain, "*.") {
		res.OK = false
		res.Errors = append(res.Errors, "域名格式无效，请填写具体二级/三级域名（如 www.yahoo.com）")
		return res
	}

	// Collect node public IPs if nodeID is provided.
	nodeIPs := map[string]bool{}
	if nodeID > 0 && h != nil && h.repo != nil {
		if node, err := h.repo.GetNodeByID(nodeID); err == nil && node != nil {
			for _, candidate := range []string{node.ServerIP, node.ServerIPV4.String, node.ServerIPV6.String} {
				if ip := net.ParseIP(strings.TrimSpace(candidate)); ip != nil {
					nodeIPs[ip.String()] = true
				}
			}
		}
	}

	dnsCtx, cancelDNS := context.WithTimeout(ctx, 3*time.Second)
	ips, dnsErr := sniResolveIPs(dnsCtx, domain)
	cancelDNS()
	if dnsErr != nil || len(ips) == 0 {
		res.OK = false
		res.Errors = append(res.Errors, "域名 DNS 解析失败，无法连接到该目标")
		return res
	}

	seen := map[string]bool{}
	for _, ip := range ips {
		ipStr := ip.String()
		if !seen[ipStr] {
			seen[ipStr] = true
			res.ResolvedIPs = append(res.ResolvedIPs, ipStr)
		}
		if isCloudflareIP(ip) {
			res.BehindCloudflare = true
		}
		if nodeIPs[ipStr] {
			res.PointsToNode = true
		}
	}

	if res.BehindCloudflare {
		res.OK = false
		if mode == "real" || mode == "self" {
			res.Errors = append(res.Errors, "检测到该域名已套 Cloudflare 小黄云（CDN 代理），不可用作 Reality 伪装站：流量将被 CF 边缘拦截或遭偷跑，且会导致 Reality 握手失败。请先关闭小黄云（仅 DNS 灰云）或换用其他域名。")
		} else {
			res.Errors = append(res.Errors, "该域名解析到 Cloudflare CDN 节点（小黄云），Reality 伪装不建议使用 Cloudflare 域名，容易握手异常或被特征识别。")
		}
	}

	if (mode == "real" || mode == "self") && len(nodeIPs) > 0 && !res.PointsToNode && !res.BehindCloudflare {
		res.Warnings = append(res.Warnings, "当前域名 DNS 尚未解析到本服务器 IP，若未配置解析，Caddy 将无法申请证书且 443 复用可能异常。")
	}

	// If this is a brand-new self-hosted decoy domain that isn't live yet, skip hard failure on TLS probe
	// when mode == "self" and it points to node (Caddy will issue cert right after creation).
	tlsCtx, cancelTLS := context.WithTimeout(ctx, 4*time.Second)
	ver, alpn, ms, tlsErr := sniProbeTLS(tlsCtx, domain)
	cancelTLS()
	if tlsErr != nil {
		if mode == "self" && res.PointsToNode && !res.BehindCloudflare {
			res.Warnings = append(res.Warnings, "443 端口当前尚未签发证书（若刚解析域名，创建节点并启用 443 网关后 Caddy 会自动签发）。")
		} else {
			res.OK = false
			res.Errors = append(res.Errors, "目标 443 端口 TLS 握手失败（不可达或证书无效）: "+tlsErr.Error())
		}
		return res
	}

	res.TLSVersion = tlsVersionLabel(ver)
	res.ALPN = alpn
	res.LatencyMs = ms
	res.TLS13 = ver == tls.VersionTLS13
	res.H2 = alpn == "h2"

	if !res.TLS13 {
		res.OK = false
		res.Errors = append(res.Errors, fmt.Sprintf("目标站点不支持 TLS 1.3（当前为 %s），Reality 强制要求 TLS 1.3。", firstNonEmpty(res.TLSVersion, "未知版本")))
	}
	if !res.H2 {
		res.Warnings = append(res.Warnings, fmt.Sprintf("目标站点未协商 HTTP/2（当前 ALPN: %s），伪装效果较弱，建议换用支持 H2 的域名。", firstNonEmpty(alpn, "http/1.1")))
	}

	return res
}

// gatewaySNICheck runs a fast live Reality SNI check (Cloudflare orange-cloud + DNS + TLS 1.3 + H2).
func (h *Handler) gatewaySNICheck(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		response.WriteJSON(w, response.ErrDefault("请求失败"))
		return
	}
	var req struct {
		Domain string `json:"domain"`
		NodeID int64  `json:"nodeId"`
		Mode   string `json:"mode"`
	}
	if err := decodeJSON(r.Body, &req); err != nil {
		response.WriteJSON(w, response.ErrDefault("请求参数错误"))
		return
	}
	res := h.inspectRealitySNI(r.Context(), req.Domain, req.NodeID, strings.TrimSpace(req.Mode))
	response.WriteJSON(w, response.OK(res))
}
