package handler

import (
	"crypto/rand"
	"encoding/binary"
	"fmt"
	"net/http"
	"strings"
	"time"

	"go-backend/internal/http/response"
	"go-backend/internal/kernel"
	"go-backend/internal/store/model"
)

// pickFreePort selects a random high port in [12000, 58000] that does not
// conflict with any existing inbound or 443 gateway port on nodeID.
func (h *Handler) pickFreePort(nodeID int64, in kernel.Inbound) int {
	for attempt := 0; attempt < 40; attempt++ {
		var b [2]byte
		_, _ = rand.Read(b[:])
		port := 12000 + int(binary.BigEndian.Uint16(b[:]))%46000
		candidate := in
		candidate.Port = port
		if msg, err := h.inboundPortConflict(nodeID, candidate, 0, true); err == nil && msg == "" {
			return port
		}
	}
	return 24443
}

// inboundClone clones an existing built inbound template onto 1..N target
// servers, regenerating fresh credentials/Reality keys and assigning a
// conflict-free port on each target server.
func (h *Handler) inboundClone(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		response.WriteJSON(w, response.ErrDefault("请求失败"))
		return
	}
	var req struct {
		ID            int64   `json:"id"`
		TargetNodeIDs []int64 `json:"targetNodeIds"`
	}
	if err := decodeJSON(r.Body, &req); err != nil || req.ID <= 0 || len(req.TargetNodeIDs) == 0 {
		response.WriteJSON(w, response.ErrDefault("请选择源节点和至少一台目标服务器"))
		return
	}
	srcRow, err := h.repo.GetNodeInbound(req.ID)
	if err != nil || srcRow == nil {
		response.WriteJSON(w, response.ErrDefault("源节点服务不存在"))
		return
	}
	if isExternalInbound(srcRow) {
		response.WriteJSON(w, response.ErrDefault("外部导入节点无法克隆到服务器"))
		return
	}
	srcKernel, err := h.repo.GetNodeKernel(srcRow.KernelID)
	if err != nil || srcKernel == nil {
		response.WriteJSON(w, response.ErrDefault("源节点所属内核不存在"))
		return
	}
	srcIn, err := inboundFromModel(*srcRow)
	if err != nil {
		response.WriteJSON(w, response.ErrDefault("解析源节点配置失败: "+err.Error()))
		return
	}

	type cloneResult struct {
		NodeID   int64  `json:"nodeId"`
		NodeName string `json:"nodeName"`
		OK       bool   `json:"ok"`
		Inbound  int64  `json:"inboundId,omitempty"`
		Port     int    `json:"port,omitempty"`
		Message  string `json:"message,omitempty"`
	}
	results := make([]cloneResult, 0, len(req.TargetNodeIDs))
	now := time.Now().UnixMilli()

	for _, nodeID := range req.TargetNodeIDs {
		node, nerr := h.repo.GetNodeByID(nodeID)
		if nerr != nil || node == nil {
			results = append(results, cloneResult{NodeID: nodeID, OK: false, Message: "服务器不存在"})
			continue
		}
		// Find matching kernel on target node
		targetKernel, kerr := h.repo.GetNodeKernelByType(nodeID, srcKernel.KernelType)
		if kerr != nil || targetKernel == nil {
			results = append(results, cloneResult{
				NodeID:   nodeID,
				NodeName: node.Name,
				OK:       false,
				Message:  fmt.Sprintf("目标服务器尚未安装 %s 内核，请先安装内核", srcKernel.KernelType),
			})
			continue
		}

		cloned := srcIn
		cloned.ID = 0
		cloned.Listen = "::"
		cloned.Via = nil
		cloned.Split = nil
		realityMode := srcRow.RealityMode

		// Sanitize server-bound settings: a source node tied to Server A's 443
		// gateway / domain / local Caddy (127.0.0.1:444) or local cert files
		// must become a clean standalone high-port node on Server B!
		if cloned.Security.Type == kernel.SecurityReality {
			if srcRow.Reuse443 == 1 || realityMode == "self" || strings.HasPrefix(cloned.Security.RealityDest, "127.") {
				realityMode = "manual"
				cloned.Security.SNI = "yahoo.com"
				cloned.Security.RealityDest = "yahoo.com:443"
			}
		} else if cloned.Security.Type == kernel.SecurityTLS && cloned.Security.CertMode != "self" {
			cloned.Security.CertMode = "self"
			cloned.Security.CertFile = ""
			cloned.Security.KeyFile = ""
			cloned.Security.CertPEM = ""
			cloned.Security.KeyPEM = ""
			if strings.TrimSpace(cloned.Security.SNI) == "" {
				cloned.Security.SNI = "yahoo.com"
			}
		}

		cloned.Port = h.pickFreePort(nodeID, cloned)
		if err := kernel.Regenerate(targetKernel.KernelType, &cloned); err != nil {
			results = append(results, cloneResult{NodeID: nodeID, NodeName: node.Name, OK: false, Message: "生成密钥失败: " + err.Error()})
			continue
		}
		if err := kernel.Normalize(targetKernel.KernelType, &cloned); err != nil {
			results = append(results, cloneResult{NodeID: nodeID, NodeName: node.Name, OK: false, Message: "配置校验失败: " + err.Error()})
			continue
		}

		// Ensure cloned inbound has an unmistakable unique name on the target node
		baseName := fmt.Sprintf("%s-%s", node.Name, strings.ToUpper(cloned.Protocol))
		if cloned.Security.Type == kernel.SecurityReality {
			baseName = fmt.Sprintf("%s-Reality", node.Name)
		}
		cloneName := baseName
		if existingRows, lerr := h.repo.ListNodeInboundsByNode(nodeID); lerr == nil {
			for _, er := range existingRows {
				if strings.EqualFold(strings.TrimSpace(er.Name), cloneName) {
					cloneName = fmt.Sprintf("%s-%d", baseName, cloned.Port)
					break
				}
			}
		}

		row := model.NodeInbound{
			NodeID:             nodeID,
			KernelID:           targetKernel.ID,
			Name:               cloneName,
			Protocol:           cloned.Protocol,
			Listen:             cloned.Listen,
			Port:               cloned.Port,
			OutboundIPStrategy: cloned.OutboundIPStrategy,
			RealityMode:        realityMode,
			Reuse443:           0,
			Enabled:            1,
			Remark:             srcRow.Remark,
			CreatedTime:        now,
			UpdatedTime:        now,
		}
		if err := applyInboundToModel(cloned, &row); err != nil {
			results = append(results, cloneResult{NodeID: nodeID, NodeName: node.Name, OK: false, Message: err.Error()})
			continue
		}
		if err := h.repo.SaveNodeInbound(&row); err != nil {
			results = append(results, cloneResult{NodeID: nodeID, NodeName: node.Name, OK: false, Message: "保存失败: " + err.Error()})
			continue
		}
		if err := h.applyKernel(targetKernel.ID, false); err != nil {
			results = append(results, cloneResult{
				NodeID:   nodeID,
				NodeName: node.Name,
				OK:       true,
				Inbound:  row.ID,
				Port:     row.Port,
				Message:  "已创建，但下发失败: " + err.Error(),
			})
			continue
		}
		results = append(results, cloneResult{
			NodeID:   nodeID,
			NodeName: node.Name,
			OK:       true,
			Inbound:  row.ID,
			Port:     row.Port,
			Message:  fmt.Sprintf("已克隆并下发（端口 %d）", row.Port),
		})
	}
	response.WriteJSON(w, response.OK(map[string]interface{}{"results": results}))
}

// kernelPreview renders the exact configuration files that would be pushed to
// the specified kernel without touching the live server.
func (h *Handler) kernelPreview(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		response.WriteJSON(w, response.ErrDefault("请求失败"))
		return
	}
	id := idFromBody(r, w)
	if id <= 0 {
		return
	}
	k, err := h.repo.GetNodeKernel(id)
	if err != nil || k == nil {
		response.WriteJSON(w, response.ErrDefault("内核不存在"))
		return
	}
	rows, err := h.repo.ListNodeInboundsByKernel(k.ID)
	if err != nil {
		response.WriteJSON(w, response.Err(-2, err.Error()))
		return
	}
	enabled := make([]kernel.Inbound, 0, len(rows))
	for _, row := range rows {
		if row.Enabled != 1 {
			continue
		}
		in, ierr := inboundFromModel(row)
		if ierr != nil {
			response.WriteJSON(w, response.ErrDefault(fmt.Sprintf("入站 %s 配置异常: %v", row.Name, ierr)))
			return
		}
		if via, verr := h.inboundVia(row); verr == nil {
			in.Via = via
		}
		if split, serr := h.inboundSplit(row); serr == nil {
			in.Split = split
		}
		enabled = append(enabled, in)
	}
	rendered, err := kernel.RenderWith(k.KernelType, enabled, kernelCaps(k.Version))
	if err != nil {
		response.WriteJSON(w, response.ErrDefault("渲染配置失败: "+err.Error()))
		return
	}
	response.WriteJSON(w, response.OK(map[string]interface{}{
		"kernelId":   k.ID,
		"kernelType": k.KernelType,
		"version":    k.Version,
		"files":      rendered.Files,
	}))
}
