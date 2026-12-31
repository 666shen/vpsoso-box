package handler

import (
	"crypto/subtle"
	"fmt"
	"net/http"
	"regexp"
	"strings"
)

const adminEntryPathConfigKey = "admin_entry_path"

var adminEntrySlugRe = regexp.MustCompile(`^[a-zA-Z0-9_-]{3,48}$`)

var reservedAdminEntrySlugs = map[string]bool{
	"api":             true,
	"assets":          true,
	"status":          true,
	"flow":            true,
	"dashboard":       true,
	"node":            true,
	"gateway":         true,
	"inbound":         true,
	"relay":           true,
	"chain":           true,
	"forward":         true,
	"tunnel":          true,
	"subscription":    true,
	"probe":           true,
	"config":          true,
	"profile":         true,
	"monitor":         true,
	"change-password": true,
	"github-callback": true,
	"panel-sharing":   true,
	"system-info":     true,
}

func normalizeAdminEntryPath(raw string) string {
	s := strings.TrimSpace(raw)
	s = strings.Trim(s, "/")
	return s
}

func validateAdminEntrySlug(raw string) error {
	s := normalizeAdminEntryPath(raw)
	if s == "" {
		return nil // empty disables the custom entry path
	}
	if !adminEntrySlugRe.MatchString(s) {
		return fmt.Errorf("安全入口路径仅支持 3–48 位字母、数字、短横线或下划线")
	}
	if reservedAdminEntrySlugs[strings.ToLower(s)] {
		return fmt.Errorf("安全入口路径不能使用系统保留路径「%s」", s)
	}
	return nil
}

func (h *Handler) adminEntryPath() string {
	if h == nil || h.repo == nil {
		return ""
	}
	cfg, err := h.repo.GetConfigByName(adminEntryPathConfigKey)
	if err != nil || cfg == nil {
		return ""
	}
	return normalizeAdminEntryPath(cfg.Value)
}

// validateAdminEntry checks the X-Admin-Entry request header against the saved
// custom security entry path. When no custom path is set, all requests pass.
func (h *Handler) validateAdminEntry(r *http.Request) bool {
	want := h.adminEntryPath()
	if want == "" {
		return true
	}
	got := normalizeAdminEntryPath(r.Header.Get("X-Admin-Entry"))
	if len(got) != len(want) {
		return false
	}
	return subtle.ConstantTimeCompare([]byte(got), []byte(want)) == 1
}
