package handler

import (
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"
	"time"

	"go-backend/internal/store/repo"
)

func TestValidateAdminEntrySlug(t *testing.T) {
	if err := validateAdminEntrySlug(""); err != nil {
		t.Fatalf("empty slug should be allowed: %v", err)
	}
	if err := validateAdminEntrySlug("box-8a9k2m"); err != nil {
		t.Fatalf("valid slug rejected: %v", err)
	}
	if err := validateAdminEntrySlug("/box_2026/"); err != nil {
		t.Fatalf("valid slug with slashes rejected: %v", err)
	}
	if err := validateAdminEntrySlug("ab"); err == nil {
		t.Fatal("expected short slug to be rejected")
	}
	if err := validateAdminEntrySlug("status"); err == nil {
		t.Fatal("expected reserved slug 'status' to be rejected")
	}
	if err := validateAdminEntrySlug("dashboard"); err == nil {
		t.Fatal("expected reserved slug 'dashboard' to be rejected")
	}
}

func TestValidateAdminEntryHeader(t *testing.T) {
	r, err := repo.Open(filepath.Join(t.TempDir(), "entry.db"))
	if err != nil {
		t.Fatalf("open repo: %v", err)
	}
	defer r.Close()
	h := New(r, "test-secret")

	// Disabled by default -> passes without header.
	req := httptest.NewRequest(http.MethodPost, "/api/v1/user/login", nil)
	if !h.validateAdminEntry(req) {
		t.Fatal("expected empty admin_entry_path to allow login")
	}

	if err := r.UpsertConfig(adminEntryPathConfigKey, "secret-box-99", time.Now().UnixMilli()); err != nil {
		t.Fatalf("upsert config: %v", err)
	}

	if h.validateAdminEntry(req) {
		t.Fatal("expected missing X-Admin-Entry header to be denied")
	}

	badReq := httptest.NewRequest(http.MethodPost, "/api/v1/user/login", nil)
	badReq.Header.Set("X-Admin-Entry", "wrong-path")
	if h.validateAdminEntry(badReq) {
		t.Fatal("expected wrong X-Admin-Entry header to be denied")
	}

	goodReq := httptest.NewRequest(http.MethodPost, "/api/v1/user/login", nil)
	goodReq.Header.Set("X-Admin-Entry", "/secret-box-99/")
	if !h.validateAdminEntry(goodReq) {
		t.Fatal("expected matching X-Admin-Entry header to be allowed")
	}
}

func TestParsePercentThreshold(t *testing.T) {
	if got := parsePercentThreshold("", 90); got != 90 {
		t.Fatalf("empty -> %v, want 90", got)
	}
	if got := parsePercentThreshold("0", 90); got != 0 {
		t.Fatalf("0 -> %v, want 0", got)
	}
	if got := parsePercentThreshold("85", 90); got != 85 {
		t.Fatalf("85 -> %v, want 85", got)
	}
	if got := parsePercentThreshold("120", 90); got != 100 {
		t.Fatalf("120 -> %v, want 100", got)
	}
}
