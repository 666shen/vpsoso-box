package kernel

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"
)

// certWatchInterval controls how often the agent checks whether Caddy renewed
// any on-disk TLS certificate referenced by a running sing-box / Xray kernel.
// Can be shortened in unit tests.
var certWatchInterval = 10 * time.Minute

// certStableAge ensures a newly written cert/key file is settled on disk
// before triggering a kernel hot-reload (avoids catching half-written files).
var certStableAge = 2 * time.Second

type certFileStamp struct {
	modTime int64
	size    int64
}

// extractCertPathsFromConfig walks a JSON config (Xray or sing-box) and
// returns unique non-empty file paths from TLS certificate fields:
//   - sing-box: "certificate_path", "key_path"
//   - Xray:     "certificateFile", "keyFile"
func extractCertPathsFromConfig(content string) []string {
	content = strings.TrimSpace(content)
	if content == "" {
		return nil
	}
	var root interface{}
	if err := json.Unmarshal([]byte(content), &root); err != nil {
		return nil
	}
	seen := make(map[string]struct{})
	var out []string
	var walk func(v interface{})
	walk = func(v interface{}) {
		switch node := v.(type) {
		case map[string]interface{}:
			for k, val := range node {
				switch k {
				case "certificate_path", "key_path", "certificateFile", "keyFile":
					if s, ok := val.(string); ok {
						s = strings.TrimSpace(s)
						if s != "" && filepath.IsAbs(s) {
							if _, dup := seen[s]; !dup {
								seen[s] = struct{}{}
								out = append(out, s)
							}
						}
					}
				default:
					walk(val)
				}
			}
		case []interface{}:
			for _, item := range node {
				walk(item)
			}
		}
	}
	walk(root)
	return out
}

// startCertWatcher spawns a lightweight background goroutine that detects
// Caddy auto-renewed TLS certificates (~day 60) and hot-reloads ONLY the
// affected kernel instance so TLS/QUIC nodes run unattended for years.
func (m *Manager) startCertWatcher() {
	go func() {
		stamps := make(map[string]certFileStamp)
		// Initial baseline snapshot (does not trigger reloads).
		m.checkCertChanges(stamps, false)

		ticker := time.NewTicker(certWatchInterval)
		defer ticker.Stop()
		for range ticker.C {
			m.checkCertChanges(stamps, true)
		}
	}()
}

// checkCertChanges inspects every enabled kernel's referenced TLS cert/key
// files. When triggerReload is true and any file's (ModTime, Size) changed
// (and is non-empty + settled), it hot-reloads that kernel and returns the
// reloaded kernel types.
func (m *Manager) checkCertChanges(stamps map[string]certFileStamp, triggerReload bool) []string {
	type kernelTarget struct {
		kernelType string
		paths      []string
	}

	m.mu.Lock()
	targets := make([]kernelTarget, 0, len(m.instances))
	for kt, inst := range m.instances {
		if !inst.req.Enabled {
			continue
		}
		var paths []string
		seen := make(map[string]struct{})
		for _, f := range inst.req.Files {
			for _, p := range extractCertPathsFromConfig(f.Content) {
				if _, dup := seen[p]; !dup {
					seen[p] = struct{}{}
					paths = append(paths, p)
				}
			}
		}
		if len(paths) > 0 {
			targets = append(targets, kernelTarget{kernelType: kt, paths: paths})
		}
	}
	m.mu.Unlock()

	now := time.Now()
	var reloaded []string
	for _, t := range targets {
		changedPath := ""
		allReady := true
		for _, p := range t.paths {
			info, err := os.Stat(p)
			if err != nil || info.IsDir() || info.Size() == 0 {
				allReady = false
				continue
			}
			key := t.kernelType + "\x00" + p
			cur := certFileStamp{modTime: info.ModTime().UnixNano(), size: info.Size()}
			prev, seen := stamps[key]
			if !seen {
				stamps[key] = cur
				continue
			}
			if cur != prev {
				if certStableAge > 0 && now.Sub(info.ModTime()) < certStableAge {
					// File was just modified; wait until the next tick to avoid half-written cert/key pairs.
					allReady = false
					continue
				}
				changedPath = p
			}
		}
		if changedPath == "" || !allReady || !triggerReload {
			continue
		}
		// Update recorded stamps for this kernel before reloading so a failed reload won't spin-loop.
		for _, p := range t.paths {
			if info, err := os.Stat(p); err == nil && !info.IsDir() && info.Size() > 0 {
				stamps[t.kernelType+"\x00"+p] = certFileStamp{modTime: info.ModTime().UnixNano(), size: info.Size()}
			}
		}

		// Reload the affected kernel safely via Control("restart").
		if _, err := m.Control(t.kernelType, "restart"); err != nil {
			m.mu.Lock()
			if inst := m.instances[t.kernelType]; inst != nil && inst.logs != nil {
				inst.logs.add(fmt.Sprintf("[vpsoso] 检测到证书 %s 已续签，但热重载 %s 失败: %v", filepath.Base(changedPath), t.kernelType, err))
			}
			m.mu.Unlock()
			continue
		}
		m.mu.Lock()
		if inst := m.instances[t.kernelType]; inst != nil && inst.logs != nil {
			inst.logs.add(fmt.Sprintf("[vpsoso] 检测到 Caddy 证书 %s 已自动续签，已自动热重载 %s 加载最新证书", filepath.Base(changedPath), t.kernelType))
		}
		m.mu.Unlock()
		reloaded = append(reloaded, t.kernelType)
	}
	return reloaded
}
