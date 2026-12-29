package repo

import (
	"database/sql"
	"errors"
	"net"
	"strconv"
	"strings"

	"gorm.io/gorm"

	"go-backend/internal/store/model"
)

func (r *Repository) ListForwards() ([]map[string]interface{}, error) {
	if r == nil || r.db == nil {
		return nil, errors.New("repository not initialized")
	}

	type fwdRow struct {
		ID                   int64
		UserID               int64
		UserName             string
		Name                 string
		TunnelID             int64
		TunnelName           string
		TrafficRatio         float64
		RemoteAddr           string
		Strategy             string
		InFlow               int64
		OutFlow              int64
		CreatedTime          int64
		Status               int
		Inx                  int
		SpeedID              sql.NullInt64
		MaxConn              int
		IPMaxConn            int
		IPSpeedID            sql.NullInt64
		IPSpeedLimitName     string
		ProxyProtocol        int
		ProxyProtocolReceive int
		ProxyProtocolSend    int
	}

	var rows []fwdRow
	err := r.db.Model(&model.Forward{}).
		Select("forward.id, forward.user_id, forward.user_name, forward.name, forward.tunnel_id, COALESCE(tunnel.name, '') AS tunnel_name, COALESCE(tunnel.traffic_ratio, 1.0) AS traffic_ratio, forward.remote_addr, COALESCE(forward.strategy, 'fifo') AS strategy, forward.in_flow, forward.out_flow, forward.created_time, forward.status, forward.inx, forward.speed_id, forward.max_conn, forward.ip_max_conn, forward.ip_speed_id, COALESCE(ip_speed_limit.name, '') AS ip_speed_limit_name, forward.proxy_protocol, forward.proxy_protocol_receive, forward.proxy_protocol_send").
		Joins("LEFT JOIN tunnel ON tunnel.id = forward.tunnel_id").
		Joins("LEFT JOIN speed_limit AS ip_speed_limit ON ip_speed_limit.id = forward.ip_speed_id").
		Order("forward.inx ASC, forward.id ASC").
		Find(&rows).Error
	if err != nil {
		return nil, err
	}

	forwardIDs := make([]int64, 0, len(rows))
	for _, row := range rows {
		forwardIDs = append(forwardIDs, row.ID)
	}
	ingressByForward, err := resolveForwardIngressBatch(r.db, forwardIDs)
	if err != nil {
		return nil, err
	}

	items := make([]map[string]interface{}, 0, len(rows))
	for _, row := range rows {
		proxyProtocolReceive, proxyProtocolSend := normalizeForwardProxyProtocol(row.ProxyProtocol, row.ProxyProtocolReceive, row.ProxyProtocolSend)
		ing := ingressByForward[row.ID]
		inIP, inPort := ing.inIP, ing.inPort
		item := map[string]interface{}{
			"id": row.ID, "userId": row.UserID, "userName": row.UserName,
			"name": row.Name, "tunnelId": row.TunnelID, "tunnelName": row.TunnelName,
			"tunnelTrafficRatio": row.TrafficRatio,
			"inIp":               nullableForwardIngress(inIP), "inPort": nullableInt64(inPort),
			"remoteAddr": row.RemoteAddr, "strategy": row.Strategy,
			"inFlow": row.InFlow, "outFlow": row.OutFlow,
			"createdTime": row.CreatedTime, "status": row.Status, "inx": int64(row.Inx),
			"maxConn":              row.MaxConn,
			"ipMaxConn":            row.IPMaxConn,
			"proxyProtocol":        row.ProxyProtocol,
			"proxyProtocolReceive": proxyProtocolReceive,
			"proxyProtocolSend":    proxyProtocolSend,
		}
		if row.SpeedID.Valid {
			item["speedId"] = row.SpeedID.Int64
		}
		if row.IPSpeedID.Valid {
			item["ipSpeedId"] = row.IPSpeedID.Int64
		}
		if strings.TrimSpace(row.IPSpeedLimitName) != "" {
			item["ipSpeedLimitName"] = row.IPSpeedLimitName
		}
		items = append(items, item)
	}
	return items, nil
}

// ─── Helper Functions ────────────────────────────────────────────────

type forwardIngressInfo struct {
	inIP   string
	inPort sql.NullInt64
}

type forwardPortIngressRow struct {
	ForwardID int64
	Port      sql.NullInt64
	ServerIP  sql.NullString
	InIP      sql.NullString
}

func buildForwardIngress(fpRows []forwardPortIngressRow) forwardIngressInfo {
	ports := make([]int64, 0, len(fpRows))
	entries := make([]string, 0, len(fpRows))
	seenPorts := make(map[int64]struct{}, len(fpRows))
	seenPairs := make(map[string]struct{}, len(fpRows))

	for _, row := range fpRows {
		if !row.Port.Valid {
			continue
		}
		if _, ok := seenPorts[row.Port.Int64]; !ok {
			seenPorts[row.Port.Int64] = struct{}{}
			ports = append(ports, row.Port.Int64)
		}

		var ip string
		if row.InIP.Valid && strings.TrimSpace(row.InIP.String) != "" {
			ip = strings.TrimSpace(row.InIP.String)
		} else if row.ServerIP.Valid && strings.TrimSpace(row.ServerIP.String) != "" {
			ip = strings.TrimSpace(row.ServerIP.String)
		}

		if ip != "" {
			pair := formatForwardIngressAddress(ip, row.Port.Int64)
			if _, ok := seenPairs[pair]; !ok {
				seenPairs[pair] = struct{}{}
				entries = append(entries, pair)
			}
		}
	}

	if len(ports) == 0 {
		return forwardIngressInfo{}
	}

	return forwardIngressInfo{
		inIP:   strings.Join(entries, ","),
		inPort: sql.NullInt64{Int64: ports[0], Valid: true},
	}
}

func resolveForwardIngressBatch(db *gorm.DB, forwardIDs []int64) (map[int64]forwardIngressInfo, error) {
	out := make(map[int64]forwardIngressInfo, len(forwardIDs))
	if len(forwardIDs) == 0 {
		return out, nil
	}
	var fpRows []forwardPortIngressRow
	err := db.Model(&model.ForwardPort{}).
		Select("forward_port.forward_id, forward_port.port, node.server_ip, forward_port.in_ip").
		Joins("LEFT JOIN node ON node.id = forward_port.node_id").
		Where("forward_port.forward_id IN ?", forwardIDs).
		Order("forward_port.id ASC").
		Find(&fpRows).Error
	if err != nil {
		return nil, err
	}
	grouped := make(map[int64][]forwardPortIngressRow, len(forwardIDs))
	for _, r := range fpRows {
		grouped[r.ForwardID] = append(grouped[r.ForwardID], r)
	}
	for id, rows := range grouped {
		out[id] = buildForwardIngress(rows)
	}
	return out, nil
}

func resolveForwardIngress(db *gorm.DB, forwardID int64, _ int64) (string, sql.NullInt64, error) {
	var fpRows []forwardPortIngressRow
	err := db.Model(&model.ForwardPort{}).
		Select("forward_port.forward_id, forward_port.port, node.server_ip, forward_port.in_ip").
		Joins("LEFT JOIN node ON node.id = forward_port.node_id").
		Where("forward_port.forward_id = ?", forwardID).
		Order("forward_port.id ASC").
		Find(&fpRows).Error
	if err != nil {
		return "", sql.NullInt64{}, err
	}
	info := buildForwardIngress(fpRows)
	return info.inIP, info.inPort, nil
}

func formatForwardIngressAddress(host string, port int64) string {
	host = strings.TrimSpace(host)
	if host == "" || port <= 0 {
		return ""
	}
	if strings.HasPrefix(host, "[") && strings.HasSuffix(host, "]") {
		host = strings.TrimPrefix(strings.TrimSuffix(host, "]"), "[")
	}
	return net.JoinHostPort(host, strconv.FormatInt(port, 10))
}

func nullableForwardIngress(v string) interface{} {
	v = strings.TrimSpace(v)
	if v == "" {
		return nil
	}
	return v
}
