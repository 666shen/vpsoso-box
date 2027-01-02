package handler

import (
	"fmt"
	"net/http"

	"go-backend/internal/http/response"
	"go-backend/internal/kernel"
)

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
