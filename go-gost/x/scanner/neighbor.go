package scanner

import (
	"context"
	"crypto/tls"
	"fmt"
	"net"
	"sort"
	"strings"
	"sync"
	"time"
)

// ScanRequest configures a Reality neighbor TLS 1.3 scan run directly on the target VPS.
type ScanRequest struct {
	// Targets can be CIDRs (e.g. "1.2.3.0/24"), IPs, or host:port strings.
	// If empty, the scanner auto-detects the VPS's own public IPv4 /24 subnet.
	Targets     []string `json:"targets,omitempty"`
	Port        int      `json:"port,omitempty"`        // default 443
	Concurrency int      `json:"concurrency,omitempty"` // default 40
	TimeoutMs   int      `json:"timeoutMs,omitempty"`   // default 2000
	TopN        int      `json:"topN,omitempty"`        // default 15
	MaxHosts    int      `json:"maxHosts,omitempty"`    // default 254, max 512
}

// NeighborResult represents one Reality-eligible TLS 1.3 neighbor domain.
type NeighborResult struct {
	IP         string   `json:"ip"`
	Domain     string   `json:"domain"`
	SANs       []string `json:"sans,omitempty"`
	Issuer     string   `json:"issuer"`
	TLSVersion string   `json:"tlsVersion"`
	ALPN       string   `json:"alpn"`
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

// Scan concurrently probes targets for Reality-compatible TLS 1.3 + X25519 + H2 neighbors.
func Scan(ctx context.Context, req ScanRequest) (*ScanResponse, error) {
	if req.Port <= 0 {
		req.Port = 443
	}
	if req.Concurrency <= 0 || req.Concurrency > 100 {
		req.Concurrency = 40
	}
	if req.TimeoutMs <= 0 || req.TimeoutMs > 10000 {
		req.TimeoutMs = 2000
	}
	if req.TopN <= 0 || req.TopN > 50 {
		req.TopN = 15
	}
	if req.MaxHosts <= 0 || req.MaxHosts > 1024 {
		req.MaxHosts = 254
	}

	localIP, _ := detectLocalPublicIP()
	subnetLabel := ""
	targets := req.Targets
	if len(targets) == 0 {
		if localIP == nil {
			return nil, fmt.Errorf("无法自动探测本机公网网段，请手动输入网段或候选域名")
		}
		cidr := fmt.Sprintf("%d.%d.%d.0/24", localIP[0], localIP[1], localIP[2])
		subnetLabel = cidr
		targets = []string{cidr}
	} else {
		subnetLabel = strings.Join(targets, ", ")
	}

	addrs := expandTargets(targets, req.Port, req.MaxHosts, localIP)
	if len(addrs) == 0 {
		return &ScanResponse{Subnet: subnetLabel, Neighbors: []NeighborResult{}}, nil
	}

	timeout := time.Duration(req.TimeoutMs) * time.Millisecond
	sem := make(chan struct{}, req.Concurrency)
	var (
		wg      sync.WaitGroup
		mu      sync.Mutex
		byDom   = make(map[string]NeighborResult)
		matched int
	)

	for _, addr := range addrs {
		if ctx.Err() != nil {
			break
		}
		wg.Add(1)
		sem <- struct{}{}
		go func(targetAddr string) {
			defer wg.Done()
			defer func() { <-sem }()

			res, ok := probeTLS13(ctx, targetAddr, timeout)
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
	if len(list) > req.TopN {
		list = list[:req.TopN]
	}

	return &ScanResponse{
		Subnet:    subnetLabel,
		Scanned:   len(addrs),
		Matched:   matched,
		Neighbors: list,
	}, nil
}

func probeTLS13(ctx context.Context, addr string, timeout time.Duration) (NeighborResult, bool) {
	host, _, err := net.SplitHostPort(addr)
	if err != nil {
		return NeighborResult{}, false
	}

	dialer := &net.Dialer{Timeout: timeout}
	start := time.Now()
	rawConn, err := dialer.DialContext(ctx, "tcp", addr)
	if err != nil {
		return NeighborResult{}, false
	}
	defer rawConn.Close()
	_ = rawConn.SetDeadline(time.Now().Add(timeout))

	tlsCfg := &tls.Config{
		InsecureSkipVerify: true, // We inspect peer cert validity and SANs explicitly below
		MinVersion:         tls.VersionTLS13,
		CurvePreferences:   []tls.CurveID{tls.X25519},
		NextProtos:         []string{"h2", "http/1.1"},
	}
	if net.ParseIP(host) == nil {
		tlsCfg.ServerName = host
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

	leaf := state.PeerCertificates[0]
	now := time.Now()
	if now.Before(leaf.NotBefore) || now.After(leaf.NotAfter) {
		return NeighborResult{}, false
	}

	primary, sans := pickCleanDomains(leaf.DNSNames, leaf.Subject.CommonName)
	if primary == "" {
		return NeighborResult{}, false
	}

	// Filter out fake/stolen certificates served by other Reality proxy servers
	// in the same VPS subnet (e.g. a neighbor VPS forwarding handshakes to
	// icloud.com / cloudflare.com / python.org). For public IPv4 targets, verify
	// that the domain's DNS actually resolves to the scanned IP or same /16.
	if scannedIP := net.ParseIP(host).To4(); scannedIP != nil && !scannedIP.IsLoopback() && !scannedIP.IsPrivate() {
		if !verifyDomainBelongsToSubnet(ctx, primary, scannedIP) {
			return NeighborResult{}, false
		}
	}

	issuer := leaf.Issuer.CommonName
	if issuer == "" && len(leaf.Issuer.Organization) > 0 {
		issuer = leaf.Issuer.Organization[0]
	}

	score := 60
	alpn := state.NegotiatedProtocol
	if alpn == "h2" {
		score += 30
	}
	if latency < 20 {
		score += 10
	} else if latency < 60 {
		score += 5
	}

	return NeighborResult{
		IP:         host,
		Domain:     primary,
		SANs:       sans,
		Issuer:     issuer,
		TLSVersion: "TLS 1.3",
		ALPN:       alpn,
		LatencyMs:  latency,
		Score:      score,
	}, true
}

func isJunkNeighborDomain(d string) bool {
	badSuffixes := []string{
		".local", ".internal", ".localhost", ".arpa",
		".duckdns.org", ".no-ip.org", ".no-ip.biz", ".ddns.net",
		".freeddns.org", ".dynv6.net", ".hopto.org", ".zapto.org",
	}
	for _, s := range badSuffixes {
		if strings.HasSuffix(d, s) {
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

func verifyDomainBelongsToSubnet(ctx context.Context, domain string, scannedIP net.IP) bool {
	dnsCtx, cancel := context.WithTimeout(ctx, 1500*time.Millisecond)
	defer cancel()
	addrs, err := net.DefaultResolver.LookupIPAddr(dnsCtx, domain)
	if err != nil || len(addrs) == 0 {
		return false
	}
	for _, a := range addrs {
		ip4 := a.IP.To4()
		if ip4 == nil {
			continue
		}
		// Exact IP match or same /16 datacenter block
		if ip4[0] == scannedIP[0] && ip4[1] == scannedIP[1] {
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
		if d == "" || strings.HasPrefix(d, "*.") || !strings.Contains(d, ".") || strings.Contains(d, " ") {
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
	if len(clean) > 5 {
		clean = clean[:5]
	}
	return clean[0], clean
}

func detectLocalPublicIP() (net.IP, error) {
	// Fast non-sending UDP dial to discover the default outbound IPv4 address
	conn, err := net.DialTimeout("udp4", "1.1.1.1:53", 500*time.Millisecond)
	if err != nil {
		return nil, err
	}
	defer conn.Close()
	localAddr, ok := conn.LocalAddr().(*net.UDPAddr)
	if !ok || localAddr.IP == nil {
		return nil, fmt.Errorf("no outbound ipv4")
	}
	ip4 := localAddr.IP.To4()
	if ip4 == nil {
		return nil, fmt.Errorf("not ipv4")
	}
	return ip4, nil
}

func expandTargets(targets []string, defaultPort, maxHosts int, excludeIP net.IP) []string {
	var out []string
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
		if _, _, err := net.SplitHostPort(t); err == nil {
			push(t)
		} else {
			push(net.JoinHostPort(t, fmt.Sprintf("%d", defaultPort)))
		}
	}
	return out
}

func incIP(ip net.IP) {
	for j := len(ip) - 1; j >= 0; j-- {
		ip[j]++
		if ip[j] > 0 {
			break
		}
	}
}
