package handler

import (
	"net/http"

	"go-backend/internal/http/response"
)

// tunnelSwitchEvents returns recent automatic best-exit failover switch events.
func (h *Handler) tunnelSwitchEvents(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost && r.Method != http.MethodGet {
		response.WriteJSON(w, response.ErrDefault("请求失败"))
		return
	}
	var req struct {
		TunnelID int64 `json:"tunnelId"`
	}
	if r.Method == http.MethodPost {
		_ = decodeJSON(r.Body, &req)
	}
	response.WriteJSON(w, response.OK(h.bestExit.listSwitchEvents(req.TunnelID)))
}
