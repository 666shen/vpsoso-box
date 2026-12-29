package handler

import (
	"net/http"
	"strings"
	"time"

	"go-backend/internal/http/response"
)

const unlockProbeTimeout = 25 * time.Second

// nodeUnlockProbe asks a VPS agent to probe OpenAI / Claude / Gemini / Netflix /
// TikTok / YouTube availability locally, and optionally writes the discovered
// unlock tags onto every inbound belonging to that node.
func (h *Handler) nodeUnlockProbe(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		response.WriteJSON(w, response.ErrDefault("请求失败"))
		return
	}
	var req struct {
		NodeID    int64 `json:"nodeId"`
		ApplyTags bool  `json:"applyTags"`
	}
	if err := decodeJSON(r.Body, &req); err != nil || req.NodeID <= 0 {
		response.WriteJSON(w, response.ErrDefault("请选择有效的服务器"))
		return
	}
	if _, err := h.kernelNodeEligible(req.NodeID); err != nil {
		response.WriteJSON(w, response.ErrDefault(err.Error()))
		return
	}

	res, err := h.wsServer.SendCommand(req.NodeID, "NodeUnlockProbe", map[string]interface{}{}, unlockProbeTimeout)
	if err != nil {
		response.WriteJSON(w, response.ErrDefault("解锁检测失败: "+err.Error()))
		return
	}

	taggedCount := 0
	if req.ApplyTags && res.Data != nil {
		var tags []string
		if rawTags, ok := res.Data["tags"].([]interface{}); ok {
			for _, item := range rawTags {
				if s, ok := item.(string); ok && strings.TrimSpace(s) != "" {
					tags = append(tags, strings.TrimSpace(s))
				}
			}
		}
		if len(tags) > 0 {
			if rows, err := h.repo.ListNodeInbounds(); err == nil {
				for _, row := range rows {
					if row.NodeID != req.NodeID {
						continue
					}
					merged := mergeUniqueTags(splitTags(row.Tags), tags)
					row.Tags = strings.Join(merged, ",")
					row.UpdatedTime = time.Now().UnixMilli()
					if err := h.repo.SaveNodeInbound(&row); err == nil {
						taggedCount++
					}
				}
			}
		}
	}

	response.WriteJSON(w, response.OK(map[string]interface{}{
		"nodeId":      req.NodeID,
		"report":      res.Data,
		"taggedCount": taggedCount,
	}))
}

func mergeUniqueTags(existing, added []string) []string {
	// Replace old auto-generated unlock tags while preserving user's custom tags
	unlockPrefixes := []string{"OpenAI", "Claude", "Gemini", "NF-", "TK-", "TikTok", "YT"}
	isUnlockTag := func(t string) bool {
		for _, p := range unlockPrefixes {
			if t == p || strings.HasPrefix(t, p) {
				return true
			}
		}
		return false
	}

	seen := make(map[string]bool)
	var out []string
	for _, t := range existing {
		t = strings.TrimSpace(t)
		if t == "" || isUnlockTag(t) || seen[t] {
			continue
		}
		seen[t] = true
		out = append(out, t)
	}
	for _, t := range added {
		t = strings.TrimSpace(t)
		if t == "" || seen[t] {
			continue
		}
		seen[t] = true
		out = append(out, t)
	}
	return out
}
