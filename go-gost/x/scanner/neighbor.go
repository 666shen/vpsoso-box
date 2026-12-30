package scanner

import (
	"context"
	"crypto/tls"
	"fmt"
	"io"
	"net"
	"net/http"
	"regexp"
	"sort"
	"strings"
	"sync"
	"time"
)

// ScanRequest configures a Reality neighbor TLS 1.3 scan run directly on the target VPS.
type ScanRequest struct {
	// Targets can be CIDRs (e.g. "216.167.113.0/24" or "/21"), IPs, or host:port strings.
	// If empty, the scanner auto-detects the VPS's own public IPv4 /24 subnet.
	Targets     []string `json:"targets,omitempty"`
	Port        int      `json:"port,omitempty"`        // default 443
	Concurrency int      `json:"concurrency,omitempty"` // default 80
	TimeoutMs   int      `json:"timeoutMs,omitempty"`   // default 1500
	TopN        int      `json:"topN,omitempty"`        // default 25
	MaxHosts    int      `json:"maxHosts,omitempty"`    // default 254, max 2048 (/21)
}

// NeighborResult represents one verified Reality-eligible TLS 1.3 neighbor domain.
type NeighborResult struct {
	IP         string   `json:"ip"`
	Domain     string   `json:"domain"`
	SANs       []string `json:"sans,omitempty"`
	Issuer     string   `json:"issuer"`
	TLSVersion string   `json:"tlsVersion"`
	ALPN       string   `json:"alpn"`
	SiteType   string   `json:"siteType,omitempty"`
	LatencyMs  int64    `json:"latencyMs"`
	Score      int      `json:"score"`
}

// ScanResponse wraps discovered neighbors and scan metadata.
type ScanResponse struct {
	Subnet    string           `json:"subnet"`
	Scanned   int              `json:"scanned"`
	Matched   int              `json:"matched"`
	Neighbors []NeighborResult `json:"neighbors"`
}

var (
	reHTMLTitle  = regexp.MustCompile(`(?is)<title[^>]*>(.*?)</title>`)
	reHTMLDesc   = regexp.MustCompile(`(?is)<meta[^>]+name=["']description["'][^>]+content=["'](.*?)["']`)
	reWhitespace = regexp.MustCompile(`\s+`)
)

// Scan executes a 4-stage pipeline modeled on reality.py:
//  1. Harvest all candidate certificate domains across the target IP/CIDR range.
//  2. Strictly verify each domain's DNS A record resolves INSIDE the target CIDR
//     (eliminates 100% of CDN domains and stolen Reality certs like icloud/python/cloudflare).
//  3. Perform a real SNI TLS 1.3 + X25519 + H2 handshake against domain:443.
//  4. Concurrently classify each qualified website's business type (title/meta).
func Scan(ctx context.Context, req ScanRequest) (*ScanResponse, error) {
	if req.Port <= 0 {
		req.Port = 443
	}
	// Gentle default concurrency (25, max 60) avoids triggering VPS provider NetScan/Abuse alerts.
	if req.Concurrency <= 0 {
		req.Concurrency = 25
	} else if req.Concurrency > 60 {
		req.Concurrency = 60
	}
	if req.TimeoutMs <= 0 || req.TimeoutMs > 10000 {
		req.TimeoutMs = 1500
	}
	if req.TopN <= 0 || req.TopN > 60 {
		req.TopN = 25
	}
	if req.MaxHosts <= 0 {
		req.MaxHosts = inferMaxHostsFromTargets(req.Targets)
	} else if req.MaxHosts > 1024 {
		req.MaxHosts = 1024
	}

	localIP, _ := detectLocalPublicIP()
	subnetLabel := ""
	targets := req.Targets
	if len(targets) == 0 {
		if localIP == nil {
			return nil, fmt.Errorf("无法自动探测本机公网网段，请手动输入网段或 IP")
		}
		cidr := fmt.Sprintf("%d.%d.%d.0/24", localIP[0], localIP[1], localIP[2])
		subnetLabel = cidr
		targets = []string{cidr}
	} else {
		subnetLabel = strings.Join(targets, ", ")
	}

	addrs, allowedNets := expandTargets(targets, req.Port, req.MaxHosts, localIP)
	if len(addrs) == 0 {
		return &ScanResponse{Subnet: subnetLabel, Neighbors: []NeighborResult{}}, nil
	}

	timeout := time.Duration(req.TimeoutMs) * time.Millisecond

	// Non-CIDR direct endpoint scan (used for single-host / unit-test probes)
	if len(allowedNets) == 0 {
		return scanDirectTargets(ctx, subnetLabel, addrs, timeout, req.Concurrency, req.TopN), nil
	}

	// Stage 1: Harvest candidate certificate domains from all IPs in the CIDR(s).
	// Cap Stage 1 to 55% of the remaining context deadline so Stages 2-4 never starve on /21 scans.
	stage1Ctx := ctx
	var stage1Cancel context.CancelFunc
	if deadline, ok := ctx.Deadline(); ok {
		if rem := time.Until(deadline); rem > 10*time.Second {
			stage1Ctx, stage1Cancel = context.WithTimeout(ctx, rem*55/100)
		}
	}
	domainToIP := harvestCertDomains(stage1Ctx, addrs, timeout, req.Concurrency)
	if stage1Cancel != nil {
		stage1Cancel()
	}
	if len(domainToIP) == 0 {
		return &ScanResponse{Subnet: subnetLabel, Scanned: len(addrs), Neighbors: []NeighborResult{}}, nil
	}

	// Stage 2: Strict DNS A-record check — domain MUST resolve inside the target CIDR(s).
	verifiedDomains := filterDomainsInSubnets(ctx, domainToIP, allowedNets, 50)
	if len(verifiedDomains) == 0 {
		return &ScanResponse{Subnet: subnetLabel, Scanned: len(addrs), Neighbors: []NeighborResult{}}, nil
	}

	// Stage 3: Real SNI TLS 1.3 + X25519 + H2 handshake verification against domain:port.
	qualified := verifyDomainsTLS13(ctx, verifiedDomains, req.Port, 2500*time.Millisecond, 30)
	if len(qualified) == 0 {
		return &ScanResponse{Subnet: subnetLabel, Scanned: len(addrs), Neighbors: []NeighborResult{}}, nil
	}

	sort.Slice(qualified, func(i, j int) bool {
		if qualified[i].LatencyMs != qualified[j].LatencyMs {
			return qualified[i].LatencyMs < qualified[j].LatencyMs
		}
		return qualified[i].Domain < qualified[j].Domain
	})
	if len(qualified) > 80 {
		qualified = qualified[:80]
	}

	// Stage 4: Probe HTTP reachability & website business type — strictly drop timeouts & >= 400 errors.
	healthy := filterAndAnnotateWebsites(ctx, qualified, req.Port, 25)
	sort.Slice(healthy, func(i, j int) bool {
		if healthy[i].Score != healthy[j].Score {
			return healthy[i].Score > healthy[j].Score
		}
		if healthy[i].LatencyMs != healthy[j].LatencyMs {
			return healthy[i].LatencyMs < healthy[j].LatencyMs
		}
		return healthy[i].Domain < healthy[j].Domain
	})
	if len(healthy) > req.TopN {
		healthy = healthy[:req.TopN]
	}

	return &ScanResponse{
		Subnet:    subnetLabel,
		Scanned:   len(addrs),
		Matched:   len(healthy),
		Neighbors: healthy,
	}, nil
}

func harvestCertDomains(ctx context.Context, addrs []string, timeout time.Duration, concurrency int) map[string]string {
	sem := make(chan struct{}, concurrency)
	var (
		wg         sync.WaitGroup
		mu         sync.Mutex
		domainToIP = make(map[string]string)
	)
loop:
	for _, addr := range addrs {
		select {
		case <-ctx.Done():
			break loop
		case sem <- struct{}{}:
		}
		wg.Add(1)
		go func(targetAddr string) {
			defer wg.Done()
			defer func() {
				// Mild pacing so NetFlow/IDS never sees an instantaneous SYN flood burst
				select {
				case <-ctx.Done():
				case <-time.After(15 * time.Millisecond):
				}
				<-sem
			}()

			host, _, err := net.SplitHostPort(targetAddr)
			if err != nil {
				return
			}
			domains := extractCertDomainsFromAddr(ctx, targetAddr, timeout)
			if len(domains) == 0 {
				return
			}
			mu.Lock()
			for _, d := range domains {
				if _, exists := domainToIP[d]; !exists {
					domainToIP[d] = host
				}
			}
			mu.Unlock()
		}(addr)
	}
	wg.Wait()
	return domainToIP
}

func extractCertDomainsFromAddr(ctx context.Context, addr string, timeout time.Duration) []string {
	dialer := &net.Dialer{Timeout: timeout}
	rawConn, err := dialer.DialContext(ctx, "tcp", addr)
	if err != nil {
		return nil
	}
	defer rawConn.Close()
	_ = rawConn.SetDeadline(time.Now().Add(timeout))

	tlsConn := tls.Client(rawConn, &tls.Config{
		InsecureSkipVerify: true,
		MinVersion:         tls.VersionTLS12,
		NextProtos:         []string{"h2", "http/1.1"},
	})
	if err := tlsConn.HandshakeContext(ctx); err != nil {
		return nil
	}
	state := tlsConn.ConnectionState()
	if len(state.PeerCertificates) == 0 {
		return nil
	}
	leaf := state.PeerCertificates[0]
	now := time.Now()
	if now.Before(leaf.NotBefore) || now.After(leaf.NotAfter) {
		return nil
	}
	_, all := pickCleanDomains(leaf.DNSNames, leaf.Subject.CommonName)
	return all
}

func filterDomainsInSubnets(ctx context.Context, domainToIP map[string]string, nets []*net.IPNet, concurrency int) map[string]string {
	sem := make(chan struct{}, concurrency)
	var (
		wg       sync.WaitGroup
		mu       sync.Mutex
		verified = make(map[string]string)
	)
	for dom := range domainToIP {
		if ctx.Err() != nil {
			break
		}
		wg.Add(1)
		sem <- struct{}{}
		go func(domain string) {
			defer wg.Done()
			defer func() { <-sem }()

			dnsCtx, cancel := context.WithTimeout(ctx, 1800*time.Millisecond)
			defer cancel()
			addrs, err := net.DefaultResolver.LookupIPAddr(dnsCtx, domain)
			if err != nil || len(addrs) == 0 {
				return
			}
			for _, a := range addrs {
				ip4 := a.IP.To4()
				if ip4 == nil {
					continue
				}
				for _, n := range nets {
					if n.Contains(ip4) {
						mu.Lock()
						verified[domain] = ip4.String()
						mu.Unlock()
						return
					}
				}
			}
		}(dom)
	}
	wg.Wait()
	return verified
}

func verifyDomainsTLS13(ctx context.Context, verified map[string]string, port int, timeout time.Duration, concurrency int) []NeighborResult {
	sem := make(chan struct{}, concurrency)
	var (
		wg  sync.WaitGroup
		mu  sync.Mutex
		out []NeighborResult
	)
	for dom, resolvedIP := range verified {
		if ctx.Err() != nil {
			break
		}
		wg.Add(1)
		sem <- struct{}{}
		go func(domain, ipStr string) {
			defer wg.Done()
			defer func() { <-sem }()

			addr := net.JoinHostPort(ipStr, fmt.Sprintf("%d", port))
			res, ok := probeTLS13WithSNI(ctx, addr, domain, ipStr, timeout)
			if !ok {
				return
			}
			mu.Lock()
			out = append(out, res)
			mu.Unlock()
		}(dom, resolvedIP)
	}
	wg.Wait()
	return out
}

func probeTLS13WithSNI(ctx context.Context, dialAddr, sni, ipStr string, timeout time.Duration) (NeighborResult, bool) {
	dialer := &net.Dialer{Timeout: timeout}
	start := time.Now()
	rawConn, err := dialer.DialContext(ctx, "tcp", dialAddr)
	if err != nil {
		return NeighborResult{}, false
	}
	defer rawConn.Close()
	_ = rawConn.SetDeadline(time.Now().Add(timeout))

	tlsCfg := &tls.Config{
		InsecureSkipVerify: true, // Explicit expiry & domain checks below
		MinVersion:         tls.VersionTLS13,
		CurvePreferences:   []tls.CurveID{tls.X25519},
		NextProtos:         []string{"h2", "http/1.1"},
	}
	if sni != "" {
		tlsCfg.ServerName = sni
	}

	tlsConn := tls.Client(rawConn, tlsCfg)
	if err := tlsConn.HandshakeContext(ctx); err != nil {
		return NeighborResult{}, false
	}
	latency := time.Since(start).Milliseconds()

	state := tlsConn.ConnectionState()
	if state.Version != tls.VersionTLS13 || len(state.PeerCertificates) == 0 {
		return NeighborResult{}, false
	}
	// Reality strictly requires HTTP/2 (h2) support alongside TLS 1.3 + X25519.
	alpn := state.NegotiatedProtocol
	if alpn != "h2" {
		return NeighborResult{}, false
	}
	leaf := state.PeerCertificates[0]
	now := time.Now()
	if now.Before(leaf.NotBefore) || now.After(leaf.NotAfter) {
		return NeighborResult{}, false
	}

	primary, sans := pickCleanDomains(leaf.DNSNames, leaf.Subject.CommonName)
	domain := sni
	if domain == "" {
		domain = primary
	}
	if domain == "" {
		return NeighborResult{}, false
	}
	// When probing with explicit SNI, make sure the peer cert actually covers that domain
	if sni != "" && leaf.VerifyHostname(sni) != nil {
		return NeighborResult{}, false
	}

	issuer := leaf.Issuer.CommonName
	if issuer == "" && len(leaf.Issuer.Organization) > 0 {
		issuer = leaf.Issuer.Organization[0]
	}

	score := 90
	if latency < 20 {
		score += 10
	} else if latency < 60 {
		score += 5
	}

	return NeighborResult{
		IP:         ipStr,
		Domain:     domain,
		SANs:       sans,
		Issuer:     issuer,
		TLSVersion: "TLS 1.3",
		ALPN:       alpn,
		LatencyMs:  latency,
		Score:      score,
	}, true
}

func scanDirectTargets(ctx context.Context, subnetLabel string, addrs []string, timeout time.Duration, concurrency, topN int) *ScanResponse {
	sem := make(chan struct{}, concurrency)
	var (
		wg      sync.WaitGroup
		mu      sync.Mutex
		byDom   = make(map[string]NeighborResult)
		matched int
	)
loop:
	for _, addr := range addrs {
		select {
		case <-ctx.Done():
			break loop
		case sem <- struct{}{}:
		}
		wg.Add(1)
		go func(targetAddr string) {
			defer wg.Done()
			defer func() {
				// Mild pacing so NetFlow/IDS never sees an instantaneous SYN flood burst
				select {
				case <-ctx.Done():
				case <-time.After(15 * time.Millisecond):
				}
				<-sem
			}()

			host, _, err := net.SplitHostPort(targetAddr)
			if err != nil {
				return
			}
			sni := ""
			if net.ParseIP(host) == nil {
				sni = host
			}
			res, ok := probeTLS13WithSNI(ctx, targetAddr, sni, host, timeout)
			if !ok {
				return
			}
			mu.Lock()
			matched++
			prev, exists := byDom[res.Domain]
			if !exists || res.Score > prev.Score || (res.Score == prev.Score && res.LatencyMs < prev.LatencyMs) {
				byDom[res.Domain] = res
			}
			mu.Unlock()
		}(addr)
	}
	wg.Wait()

	list := make([]NeighborResult, 0, len(byDom))
	for _, r := range byDom {
		list = append(list, r)
	}
	sort.Slice(list, func(i, j int) bool {
		if list[i].Score != list[j].Score {
			return list[i].Score > list[j].Score
		}
		if list[i].LatencyMs != list[j].LatencyMs {
			return list[i].LatencyMs < list[j].LatencyMs
		}
		return list[i].Domain < list[j].Domain
	})
	if len(list) > topN {
		list = list[:topN]
	}
	return &ScanResponse{
		Subnet:    subnetLabel,
		Scanned:   len(addrs),
		Matched:   matched,
		Neighbors: list,
	}
}

func filterAndAnnotateWebsites(ctx context.Context, list []NeighborResult, port, concurrency int) []NeighborResult {
	sem := make(chan struct{}, concurrency)
	var (
		wg  sync.WaitGroup
		mu  sync.Mutex
		out = make([]NeighborResult, 0, len(list))
	)
	for i := range list {
		select {
		case <-ctx.Done():
			wg.Wait()
			return out
		case sem <- struct{}{}:
		}
		wg.Add(1)
		go func(item NeighborResult) {
			defer wg.Done()
			defer func() { <-sem }()
			// Pin DialContext to the verified neighbor IP and port so Stage 4 never
			// re-resolves DNS to an unrelated IP or ignores custom ports.
			pinnedAddr := net.JoinHostPort(item.IP, fmt.Sprintf("%d", port))
			dialer := &net.Dialer{Timeout: 2500 * time.Millisecond}
			client := &http.Client{
				Timeout: 2500 * time.Millisecond,
				Transport: &http.Transport{
					DialContext: func(dctx context.Context, network, _ string) (net.Conn, error) {
						return dialer.DialContext(dctx, "tcp4", pinnedAddr)
					},
					TLSClientConfig:   &tls.Config{InsecureSkipVerify: true, ServerName: item.Domain},
					DisableKeepAlives: true,
				},
			}
			siteType, ok := inspectWebsiteType(ctx, client, item.Domain)
			if !ok {
				return
			}
			item.SiteType = siteType
			if siteType == "服务器默认页 / 空站" {
				item.Score -= 10
			} else if siteType != "API / 接口服务" {
				item.Score += 5
			}
			mu.Lock()
			out = append(out, item)
			mu.Unlock()
		}(list[i])
	}
	wg.Wait()
	return out
}

func inspectWebsiteType(ctx context.Context, client *http.Client, domain string) (string, bool) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, "https://"+domain, nil)
	if err != nil {
		return "", false
	}
	req.Header.Set("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36")
	resp, err := client.Do(req)
	if err != nil {
		return "", false
	}
	defer resp.Body.Close()

	// Drop all 4xx/5xx error pages (404, 403, 502, 503, etc.) — only keep healthy 2xx/3xx websites.
	if resp.StatusCode >= 400 {
		return "", false
	}
	if strings.Contains(strings.ToLower(resp.Header.Get("Content-Type")), "application/json") {
		return "API / 接口服务", true
	}

	raw, _ := io.ReadAll(io.LimitReader(resp.Body, 45*1024))
	html := string(raw)
	htmlLower := strings.ToLower(html)

	title := ""
	if m := reHTMLTitle.FindStringSubmatch(html); len(m) > 1 {
		title = strings.TrimSpace(reWhitespace.ReplaceAllString(m[1], " "))
	}
	desc := ""
	if m := reHTMLDesc.FindStringSubmatch(html); len(m) > 1 {
		desc = strings.ToLower(strings.TrimSpace(m[1]))
	}
	combined := strings.ToLower(title) + " " + desc

	for _, k := range []string{"design", "studio", "rendering", "architecture", "interior", "创意", "设计", "建筑"} {
		if strings.Contains(combined, k) {
			return "设计 / 工作室展示站", true
		}
	}
	for _, k := range []string{"blog", "wiki", "docs", "documentation", "笔记", "博客", "个人"} {
		if strings.Contains(combined, k) {
			return "博客 / 文档站", true
		}
	}
	for _, sig := range []string{"wp-content", "typecho", "hexo", "hugo"} {
		if strings.Contains(htmlLower, sig) {
			return "博客 / 文档站", true
		}
	}
	for _, sig := range []string{"welcome to nginx", "apache2 ubuntu default page", "iis windows server", "test page"} {
		if strings.Contains(htmlLower, sig) {
			return "服务器默认页 / 空站", true
		}
	}
	if title != "" {
		runes := []rune(title)
		if len(runes) > 18 {
			title = string(runes[:18]) + "…"
		}
		return "业务站 (" + title + ")", true
	}
	return "企业门户 / 业务站", true
}

func isJunkNeighborDomain(d string) bool {
	badDomains := []string{
		"local", "internal", "localhost", "arpa",
		"duckdns.org", "no-ip.org", "no-ip.biz", "ddns.net",
		"freeddns.org", "dynv6.net", "hopto.org", "zapto.org",
		"sslip.io", "nip.io", "xip.io",
	}
	for _, s := range badDomains {
		if d == s || strings.HasSuffix(d, "."+s) {
			return true
		}
	}
	badKeywords := []string{"proxy", "v2ray", "xray", "trojan", "shadowsocks", "clash"}
	for _, kw := range badKeywords {
		if strings.Contains(d, kw) {
			return true
		}
	}
	return false
}

func pickCleanDomains(dnsNames []string, cn string) (string, []string) {
	var clean []string
	seen := make(map[string]bool)
	add := func(d string) {
		d = strings.ToLower(strings.TrimSpace(d))
		d = strings.TrimPrefix(d, "*.")
		if d == "" || !strings.Contains(d, ".") || strings.Contains(d, " ") || strings.Contains(d, "*") {
			return
		}
		if net.ParseIP(d) != nil || isJunkNeighborDomain(d) {
			return
		}
		if !seen[d] {
			seen[d] = true
			clean = append(clean, d)
		}
	}
	for _, n := range dnsNames {
		add(n)
	}
	add(cn)
	if len(clean) == 0 {
		return "", nil
	}
	if len(clean) > 8 {
		clean = clean[:8]
	}
	return clean[0], clean
}

func inferMaxHostsFromTargets(targets []string) int {
	maxWanted := 254
	for _, raw := range targets {
		raw = strings.TrimSpace(raw)
		if _, ipNet, err := net.ParseCIDR(raw); err == nil {
			ones, bits := ipNet.Mask.Size()
			if bits == 32 && ones >= 20 && ones <= 30 {
				hosts := (1 << uint(32-ones)) - 2
				if hosts > maxWanted {
					maxWanted = hosts
				}
			}
		}
	}
	if maxWanted > 1024 {
		return 1024
	}
	return maxWanted
}

func detectLocalPublicIP() (net.IP, error) {
	conn, err := net.DialTimeout("udp4", "1.1.1.1:53", 500*time.Millisecond)
	if err == nil {
		defer conn.Close()
		if localAddr, ok := conn.LocalAddr().(*net.UDPAddr); ok && localAddr.IP != nil {
			if ip4 := localAddr.IP.To4(); ip4 != nil && !ip4.IsPrivate() && !ip4.IsLoopback() {
				return ip4, nil
			}
		}
	}
	// Fallback for NAT cloud VPSes (AWS/GCP/Oracle/Aliyun) where local interface is RFC1918.
	client := &http.Client{Timeout: 3 * time.Second}
	for _, u := range []string{"https://api.ipify.org", "https://ifconfig.me/ip"} {
		resp, err := client.Get(u)
		if err != nil {
			continue
		}
		body, _ := io.ReadAll(io.LimitReader(resp.Body, 64))
		resp.Body.Close()
		if ip := net.ParseIP(strings.TrimSpace(string(body))); ip != nil {
			if ip4 := ip.To4(); ip4 != nil && !ip4.IsPrivate() {
				return ip4, nil
			}
		}
	}
	return nil, fmt.Errorf("no public ipv4 detected")
}

func expandTargets(targets []string, defaultPort, maxHosts int, excludeIP net.IP) ([]string, []*net.IPNet) {
	var out []string
	var nets []*net.IPNet
	seen := make(map[string]bool)
	excludeStr := ""
	if excludeIP != nil {
		excludeStr = excludeIP.String()
	}
	push := func(a string) {
		if len(out) >= maxHosts || seen[a] {
			return
		}
		seen[a] = true
		out = append(out, a)
	}

	for _, t := range targets {
		t = strings.TrimSpace(t)
		if t == "" {
			continue
		}
		if strings.Contains(t, "/") {
			ip, ipNet, err := net.ParseCIDR(t)
			if err != nil {
				continue
			}
			ip4 := ip.To4()
			if ip4 == nil {
				continue
			}
			nets = append(nets, ipNet)
			cur := make(net.IP, len(ip4))
			copy(cur, ip4.Mask(ipNet.Mask))
			for incIP(cur); ipNet.Contains(cur) && len(out) < maxHosts; incIP(cur) {
				if cur[3] == 255 || cur[3] == 0 {
					continue
				}
				if excludeStr != "" && cur.String() == excludeStr {
					continue
				}
				push(net.JoinHostPort(cur.String(), fmt.Sprintf("%d", defaultPort)))
			}
			continue
		}
		// Bare public IPv4 without mask (like reality.py input) -> auto-expand to /24
		if ip := net.ParseIP(t); ip != nil {
			if ip4 := ip.To4(); ip4 != nil && !ip4.IsLoopback() {
				_, ipNet, err := net.ParseCIDR(fmt.Sprintf("%d.%d.%d.0/24", ip4[0], ip4[1], ip4[2]))
				if err == nil {
					nets = append(nets, ipNet)
					cur := make(net.IP, 4)
					copy(cur, ipNet.IP.To4())
					for incIP(cur); ipNet.Contains(cur) && len(out) < maxHosts; incIP(cur) {
						if cur[3] == 255 || cur[3] == 0 {
							continue
						}
						if excludeStr != "" && cur.String() == excludeStr {
							continue
						}
						push(net.JoinHostPort(cur.String(), fmt.Sprintf("%d", defaultPort)))
					}
					continue
				}
			}
		}
		if _, _, err := net.SplitHostPort(t); err == nil {
			push(t)
		} else {
			push(net.JoinHostPort(t, fmt.Sprintf("%d", defaultPort)))
		}
	}
	return out, nets
}

func incIP(ip net.IP) {
	for j := len(ip) - 1; j >= 0; j-- {
		ip[j]++
		if ip[j] > 0 {
			break
		}
	}
}
