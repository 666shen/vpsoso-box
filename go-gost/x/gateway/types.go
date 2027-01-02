package gateway

// Route describes one domain entry managed by the native 443 Gateway
// (Nginx L4 SNI multiplexer on TCP:443 + Caddy HTTPS terminator on 127.0.0.1:444).
type Route struct {
	Domain        string `json:"domain"`
	Mode          string `json:"mode"` // "reality_self" | "reality_neighbor" | "caddy_proxy"
	BackendPort   int    `json:"backendPort"`
	ProxyPort     int    `json:"proxyPort,omitempty"` // When Mode=="reality_self" and ProxyPort>0, Caddy reverse-proxies 127.0.0.1:ProxyPort (real business site as Reality decoy!)
	UseCFHeaders  bool   `json:"useCfHeaders,omitempty"`
	DecoyTemplate string `json:"decoyTemplate,omitempty"` // "ai_hub" | "video_stream" | "tech_blog" | "custom_*"
	Remark        string `json:"remark,omitempty"`
	ExtraSnippet  string `json:"extraSnippet,omitempty"` // Optional raw Caddyfile directives for real business sites
}

const (
	ModeRealitySelf     = "reality_self"
	ModeRealityNeighbor = "reality_neighbor"
	ModeCaddyProxy      = "caddy_proxy"
)

// ApplyRequest is pushed by the Master over WebSocket ("GatewayApply") to
// atomically render, validate, and reload native Nginx + Caddy on the node.
type ApplyRequest struct {
	ACMEEmail     string            `json:"acmeEmail,omitempty"`
	HTTPPort      int               `json:"httpPort,omitempty"`      // Caddy ACME HTTP port (default 81)
	HTTPSPort     int               `json:"httpsPort,omitempty"`     // Caddy HTTPS port (default 444)
	BlackholePort int               `json:"blackholePort,omitempty"` // Unknown SNI blackhole (default 59999)
	DecoyDir      string            `json:"decoyDir,omitempty"`      // Static decoy root (default /var/www/vpsoso-decoy)
	ProxyProtocol bool              `json:"proxyProtocol,omitempty"` // Forward real client IP via PROXY protocol on Nginx -> Caddy
	Routes        []Route           `json:"routes"`
	DecoyArchives map[string]string `json:"decoyArchives,omitempty"` // templateID -> base64-encoded zip of static site
	DryRun        bool              `json:"dryRun,omitempty"`        // Validate rendered configs in staged temp files without touching live files or reloading
}

// ControlRequest controls native nginx / caddy services on the node.
type ControlRequest struct {
	Service string `json:"service"`           // "nginx" | "caddy" | "all"
	Action  string `json:"action"`            // "start" | "stop" | "restart" | "reload" | "upgrade_caddy" | "upgrade_nginx"
	Version string `json:"version,omitempty"` // optional target Caddy version (e.g. "v2.10.2")
	Channel string `json:"channel,omitempty"` // optional Nginx upgrade channel ("distro" | "official")
}

// StatusReport reports native 443 Gateway health and configuration state.
type StatusReport struct {
	NginxInstalled   bool       `json:"nginxInstalled"`
	NginxRunning     bool       `json:"nginxRunning"`
	NginxVersion     string     `json:"nginxVersion"`
	HasStreamPreread bool       `json:"hasStreamPreread"`
	CaddyInstalled   bool       `json:"caddyInstalled"`
	CaddyRunning     bool       `json:"caddyRunning"`
	CaddyVersion     string     `json:"caddyVersion"`
	DecoyReady       bool       `json:"decoyReady"`
	RouteCount       int        `json:"routeCount"`
	LastError        string     `json:"lastError,omitempty"`
	NginxConfig      string     `json:"nginxConfig,omitempty"`
	CaddyConfig      string     `json:"caddyConfig,omitempty"`
	Logs             string     `json:"logs,omitempty"`
	Certs            []CertInfo `json:"certs,omitempty"`
}
