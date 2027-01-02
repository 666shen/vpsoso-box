package kernel

import (
	"bytes"
	"context"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"sort"
	"strings"
	"time"
)

// isELFBinary checks the 4-byte ELF magic so test harness shell scripts are not
// passed to "-test"/"check" subcommands that they do not implement.
func isELFBinary(path string) bool {
	f, err := os.Open(path)
	if err != nil {
		return false
	}
	defer f.Close()
	var hdr [4]byte
	if _, err := f.Read(hdr[:]); err != nil {
		return false
	}
	return bytes.Equal(hdr[:], []byte{0x7f, 'E', 'L', 'F'})
}

// preflightValidateKernel validates the rendered config on a temporary file
// using `xray run -test -c` or `sing-box check -c` BEFORE touching live files
// or interrupting the running kernel process.
func preflightValidateKernel(kernelType, binPath string, files []File, fix func(name, content string) string) error {
	if kernelType != "xray" && kernelType != "singbox" {
		return nil
	}
	if !isELFBinary(binPath) {
		return nil
	}
	tmpDir, err := os.MkdirTemp("", "vpsoso-kernel-preflight-*")
	if err != nil {
		return nil // fail open if /tmp is unavailable
	}
	defer os.RemoveAll(tmpDir)

	mainCfg := ""
	for _, f := range files {
		content := f.Content
		if fix != nil {
			content = fix(f.Name, content)
		}
		dst := filepath.Join(tmpDir, f.Name)
		if err := os.WriteFile(dst, []byte(content), 0o600); err != nil {
			return nil
		}
		if mainCfg == "" || f.Name == "config.json" {
			mainCfg = dst
		}
	}
	if mainCfg == "" {
		return nil
	}

	ctx, cancel := context.WithTimeout(context.Background(), 6*time.Second)
	defer cancel()

	var cmd *exec.Cmd
	if kernelType == "xray" {
		cmd = exec.CommandContext(ctx, binPath, "run", "-test", "-c", mainCfg)
	} else {
		cmd = exec.CommandContext(ctx, binPath, "check", "-c", mainCfg)
	}
	out, err := cmd.CombinedOutput()
	if err != nil {
		if ctx.Err() == context.DeadlineExceeded {
			return nil // do not block apply on slow VM startup
		}
		detail := strings.TrimSpace(string(out))
		if len(detail) > 400 {
			detail = detail[len(detail)-400:]
		}
		return fmt.Errorf("内核配置预检未通过（未中断线上服务）: %s", detail)
	}
	return nil
}

// saveConfigSnapshot retains the last 3 previous config snapshots in runDir/snapshots
// for troubleshooting and manual rollback.
func saveConfigSnapshot(runDir string, prev map[string][]byte) {
	if len(prev) == 0 {
		return
	}
	data := prev["config.json"]
	if len(data) == 0 {
		for _, v := range prev {
			if len(v) > 0 {
				data = v
				break
			}
		}
	}
	if len(data) == 0 {
		return
	}
	snapDir := filepath.Join(runDir, "snapshots")
	if err := os.MkdirAll(snapDir, 0o700); err != nil {
		return
	}
	name := fmt.Sprintf("config-%d.json", time.Now().UnixMilli())
	_ = os.WriteFile(filepath.Join(snapDir, name), data, 0o600)

	entries, err := os.ReadDir(snapDir)
	if err != nil || len(entries) <= 3 {
		return
	}
	names := make([]string, 0, len(entries))
	for _, e := range entries {
		if !e.IsDir() {
			names = append(names, e.Name())
		}
	}
	sort.Strings(names)
	for i := 0; i < len(names)-3; i++ {
		_ = os.Remove(filepath.Join(snapDir, names[i]))
	}
}
