package handler

import (
	"fmt"
	"net"
	"net/http"
	"strings"
	"sync"
	"time"

	"go-backend/internal/http/response"
	"go-backend/internal/store/model"
)

const (
	subAuditMaxEntriesPerSub = 100
	subAuditLeakIPThreshold  = 8
)

type subAuditEntry struct {
	At        int64  `json:"at"`
	SubID     int64  `json:"subId"`
	SubName   string `json:"subName"`
	ClientIP  string `json:"clientIp"`
	UserAgent string `json:"userAgent"`
	Format    string `json:"format"`
}

type subAuditStore struct {
	mu      sync.Mutex
	entries map[int64][]subAuditEntry
}

func newSubAuditStore() *subAuditStore {
	return &subAuditStore{entries: make(map[int64][]subAuditEntry)}
}

func extractClientIP(r *http.Request) string {
	for _, hdr := range []string{"CF-Connecting-IP", "X-Real-IP", "X-Forwarded-For"} {
		if v := strings.TrimSpace(r.Header.Get(hdr)); v != "" {
			if first, _, ok := strings.Cut(v, ","); ok {
				v = strings.TrimSpace(first)
			}
			if v != "" {
				return v
			}
		}
	}
	if host, _, err := net.SplitHostPort(strings.TrimSpace(r.RemoteAddr)); err == nil && host != "" {
		return host
	}
	return strings.TrimSpace(r.RemoteAddr)
}

func (s *subAuditStore) record(entry subAuditEntry) int {
	if s == nil || entry.SubID <= 0 {
		return 0
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	list := append(s.entries[entry.SubID], entry)
	if len(list) > subAuditMaxEntriesPerSub {
		list = list[len(list)-subAuditMaxEntriesPerSub:]
	}
	s.entries[entry.SubID] = list

	cutoff := entry.At - int64((24*time.Hour)/time.Millisecond)
	unique := make(map[string]struct{})
	for _, e := range list {
		if e.At >= cutoff && e.ClientIP != "" {
			unique[e.ClientIP] = struct{}{}
		}
	}
	return len(unique)
}

func (s *subAuditStore) list(subID int64) ([]subAuditEntry, int) {
	if s == nil {
		return []subAuditEntry{}, 0
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	nowMs := time.Now().UnixMilli()
	cutoff := nowMs - int64((24*time.Hour)/time.Millisecond)
	unique := make(map[string]struct{})

	if subID > 0 {
		src := s.entries[subID]
		out := make([]subAuditEntry, 0, len(src))
		for i := len(src) - 1; i >= 0; i-- {
			out = append(out, src[i])
			if src[i].At >= cutoff && src[i].ClientIP != "" {
				unique[src[i].ClientIP] = struct{}{}
			}
		}
		return out, len(unique)
	}

	var all []subAuditEntry
	for _, list := range s.entries {
		for i := len(list) - 1; i >= 0; i-- {
			all = append(all, list[i])
			if list[i].At >= cutoff && list[i].ClientIP != "" {
				unique[list[i].ClientIP] = struct{}{}
			}
		}
	}
	return all, len(unique)
}

func (h *Handler) recordSubPull(sub *model.Subscription, r *http.Request, format string) {
	if h == nil || h.subAudit == nil || sub == nil {
		return
	}
	now := time.Now()
	ip := extractClientIP(r)
	ua := strings.TrimSpace(r.UserAgent())
	if len(ua) > 160 {
		ua = ua[:160]
	}
	unique24h := h.subAudit.record(subAuditEntry{
		At:        now.UnixMilli(),
		SubID:     sub.ID,
		SubName:   sub.Name,
		ClientIP:  ip,
		UserAgent: ua,
		Format:    format,
	})
	if unique24h >= subAuditLeakIPThreshold && h.notifier != nil {
		key := fmt.Sprintf("sub_leak:%d:%s", sub.ID, now.Format("2006-01-02"))
		if h.notifier.alertOnce(key) {
			h.notify(notifyEventInboundDown, "订阅链接疑似泄露告警",
				fmt.Sprintf("订阅：%s\n近 24 小时已被 %d 个不同 IP 拉取（最新来源：%s / %s）\n建议前往「订阅」页查看审计日志并重置订阅链接。",
					sub.Name, unique24h, ip, firstNonEmpty(ua, "未知客户端")))
		}
	}
}

func (h *Handler) subscriptionAudit(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		response.WriteJSON(w, response.ErrDefault("请求失败"))
		return
	}
	var req struct {
		ID int64 `json:"id"`
	}
	_ = decodeJSON(r.Body, &req)
	entries, unique24h := h.subAudit.list(req.ID)
	response.WriteJSON(w, response.OK(map[string]interface{}{
		"entries":       entries,
		"uniqueIp24h":   unique24h,
		"leakThreshold": subAuditLeakIPThreshold,
	}))
}
