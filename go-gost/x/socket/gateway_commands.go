package socket

import (
	"context"
	"encoding/json"
	"fmt"
	"time"

	"github.com/go-gost/x/gateway"
	"github.com/go-gost/x/scanner"
	"github.com/go-gost/x/unlock"
)

// handleGatewayCommand dispatches native 443 Gateway (Nginx + Caddy) and
// Reality Neighbor Scanner commands from the VPSOSO Box Master.
func handleGatewayCommand(cmdType string, data interface{}) (interface{}, error) {
	raw, err := json.Marshal(data)
	if err != nil {
		return nil, fmt.Errorf("序列化网关命令失败: %v", err)
	}
	m := gateway.Default()
	switch cmdType {
	case "GatewayStatus":
		var req struct {
			IncludeLogs bool `json:"includeLogs"`
		}
		_ = json.Unmarshal(raw, &req)
		return m.Status(req.IncludeLogs), nil

	case "GatewayInstall":
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Minute)
		defer cancel()
		return m.Install(ctx)

	case "GatewayApply":
		var req gateway.ApplyRequest
		if err := json.Unmarshal(raw, &req); err != nil {
			return nil, fmt.Errorf("解析 443 网关配置失败: %v", err)
		}
		return m.Apply(req)

	case "GatewayControl":
		var req gateway.ControlRequest
		if err := json.Unmarshal(raw, &req); err != nil {
			return nil, fmt.Errorf("解析网关控制指令失败: %v", err)
		}
		return m.Control(req)

	case "GatewayListCerts":
		return map[string]interface{}{"certs": gateway.ListCaddyCerts()}, nil

	case "RealityScanNeighbors":
		var req scanner.ScanRequest
		_ = json.Unmarshal(raw, &req)
		ctx, cancel := context.WithTimeout(context.Background(), 85*time.Second)
		defer cancel()
		return scanner.Scan(ctx, req)

	case "NodeUnlockProbe":
		ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
		defer cancel()
		return unlock.Probe(ctx), nil
	}
	return nil, fmt.Errorf("未知网关命令类型: %s", cmdType)
}
