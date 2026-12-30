package model

// NodeGateway stores per-node native 443 Gateway settings (Nginx L4 SNI + Caddy HTTPS).
type NodeGateway struct {
	ID            int64  `gorm:"primaryKey;autoIncrement"`
	NodeID        int64  `gorm:"column:node_id;not null;uniqueIndex"`
	ACMEEmail     string `gorm:"column:acme_email;type:varchar(150);not null;default:''"`
	HTTPPort      int    `gorm:"column:http_port;not null;default:81"`
	HTTPSPort     int    `gorm:"column:https_port;not null;default:444"`
	BlackholePort int    `gorm:"column:blackhole_port;not null;default:59999"`
	Status        string `gorm:"type:varchar(30);not null;default:'uninstalled'"`
	NginxVersion  string `gorm:"column:nginx_version;type:varchar(100);not null;default:''"`
	CaddyVersion  string `gorm:"column:caddy_version;type:varchar(100);not null;default:''"`
	LastError     string `gorm:"column:last_error;type:text;not null;default:''"`
	UpdatedTime   int64  `gorm:"column:updated_time;not null"`
}

func (NodeGateway) TableName() string { return "node_gateway" }

// GatewayRoute represents one SNI domain entry routed by a node's native 443 Gateway.
// Mode:
//   - "reality_self":     Own domain Reality (Nginx -> loopback backend; Caddy :444 -> static decoy)
//   - "reality_neighbor": Neighbor domain Reality (Nginx -> loopback backend; no Caddy block)
//   - "caddy_proxy":      Generic HTTPS reverse proxy (Nginx -> Caddy :444 -> loopback backend)
type GatewayRoute struct {
	ID            int64  `gorm:"primaryKey;autoIncrement"`
	NodeID        int64  `gorm:"column:node_id;not null;index;index:idx_gateway_route_node_domain"`
	InboundID     int64  `gorm:"column:inbound_id;not null;default:0;index"`
	Domain        string `gorm:"type:varchar(255);not null;index:idx_gateway_route_node_domain"`
	Mode          string `gorm:"type:varchar(30);not null"`
	BackendPort   int    `gorm:"column:backend_port;not null"`
	ProxyPort     int    `gorm:"column:proxy_port;not null;default:0"` // When Mode=="reality_self" && ProxyPort>0, Caddy :444 reverse-proxies 127.0.0.1:ProxyPort (real business site as Reality decoy!)
	UseCFHeaders  int    `gorm:"column:use_cf_headers;not null;default:0"`
	DecoyTemplate string `gorm:"column:decoy_template;type:varchar(40);not null;default:'ai_hub'"`
	Remark        string `gorm:"type:varchar(255);not null;default:''"`
	Enabled       int    `gorm:"not null;default:1"`
	CreatedTime   int64  `gorm:"column:created_time;not null"`
	UpdatedTime   int64  `gorm:"column:updated_time;not null"`
}

func (GatewayRoute) TableName() string { return "gateway_route" }

const (
	GatewayModeRealitySelf     = "reality_self"
	GatewayModeRealityNeighbor = "reality_neighbor"
	GatewayModeCaddyProxy      = "caddy_proxy"
)
