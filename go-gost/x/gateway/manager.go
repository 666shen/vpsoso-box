package gateway

import (
	"archive/tar"
	"archive/zip"
	"bytes"
	"compress/gzip"
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
	"sync"
	"time"

	"github.com/go-gost/x/identity"
)

const (
	defaultNginxConfPath = "/etc/nginx/nginx.conf"
	defaultCaddyfilePath = "/etc/caddy/Caddyfile"
	defaultCaddyBinPath  = "/usr/local/bin/caddy"
	defaultCaddyUnitPath = "/etc/systemd/system/caddy.service"
	// Caddy v2.10.2 is built with Go 1.24+, enabling TLS 1.3 X25519MLKEM768
	// post-quantum key exchange natively for Xray v26.9.8+ REALITY fallbacks.
	caddyVersionTag = "v2.10.2"
)

// Manager controls the native Nginx + Caddy 443 Gateway on the host.
type Manager struct {
	mu             sync.Mutex
	baseDir        string
	nginxConfPath  string
	caddyfilePath  string
	lastErr        string
	lastReq        *ApplyRequest
	validateNginx  func(confPath string) error
	validateCaddy  func(confPath string) error
	reloadServices func()
}

var (
	defaultMgr     *Manager
	defaultMgrOnce sync.Once
)

// Default returns the singleton native Gateway Manager.
func Default() *Manager {
	defaultMgrOnce.Do(func() {
		dir := filepath.Join(identity.DataDir(), "gateway")
		defaultMgr = NewManager(dir, defaultNginxConfPath, defaultCaddyfilePath)
	})
	return defaultMgr
}

func NewManager(baseDir, nginxConfPath, caddyfilePath string) *Manager {
	m := &Manager{
		baseDir:       baseDir,
		nginxConfPath: nginxConfPath,
		caddyfilePath: caddyfilePath,
	}
	m.loadState()
	return m
}

func (m *Manager) statePath() string { return filepath.Join(m.baseDir, "state.json") }

func (m *Manager) loadState() {
	b, err := os.ReadFile(m.statePath())
	if err != nil {
		return
	}
	var req ApplyRequest
	if err := json.Unmarshal(b, &req); err == nil {
		m.lastReq = &req
	}
}

func (m *Manager) saveState(req ApplyRequest) {
	_ = os.MkdirAll(m.baseDir, 0o700)
	req.DecoyArchives = nil
	if b, err := json.MarshalIndent(req, "", "  "); err == nil {
		_ = os.WriteFile(m.statePath(), b, 0o600)
	}
}

// Install installs native Nginx (with stream module) and native Caddy single
// binary + systemd service. No Docker daemon is required.
func (m *Manager) Install(ctx context.Context) (*StatusReport, error) {
	m.mu.Lock()
	defer m.mu.Unlock()

	if !nginxHasStreamPreread() {
		if err := installNativeNginx(ctx); err != nil {
			m.lastErr = err.Error()
			return nil, fmt.Errorf("安装原生 Nginx (含 stream 模块) 失败: %w", err)
		}
	}

	if _, err := findCaddyBin(); err != nil {
		if err := installNativeCaddy(ctx); err != nil {
			m.lastErr = err.Error()
			return nil, fmt.Errorf("安装原生 Caddy 失败: %w", err)
		}
	}

	if err := ensureCaddyService(); err != nil {
		m.lastErr = err.Error()
		return nil, fmt.Errorf("配置 Caddy systemd 服务失败: %w", err)
	}

	// Ensure default decoy site exists
	_ = ensureDecoySite("/var/www/vpsoso-decoy", "")

	m.lastErr = ""
	return m.statusLocked(false), nil
}

func installNativeNginx(ctx context.Context) error {
	if _, err := exec.LookPath("apt-get"); err == nil {
		cmd := exec.CommandContext(ctx, "sh", "-c", "DEBIAN_FRONTEND=noninteractive apt-get update -y && DEBIAN_FRONTEND=noninteractive apt-get install -y nginx-full || DEBIAN_FRONTEND=noninteractive apt-get install -y nginx libnginx-mod-stream")
		if out, err := cmd.CombinedOutput(); err != nil {
			return fmt.Errorf("%v: %s", err, strings.TrimSpace(string(out)))
		}
		return nil
	}
	if _, err := exec.LookPath("dnf"); err == nil {
		cmd := exec.CommandContext(ctx, "sh", "-c", "dnf install -y nginx nginx-mod-stream || dnf install -y nginx")
		if out, err := cmd.CombinedOutput(); err != nil {
			return fmt.Errorf("%v: %s", err, strings.TrimSpace(string(out)))
		}
		return nil
	}
	if _, err := exec.LookPath("yum"); err == nil {
		cmd := exec.CommandContext(ctx, "sh", "-c", "yum install -y nginx nginx-mod-stream || yum install -y nginx")
		if out, err := cmd.CombinedOutput(); err != nil {
			return fmt.Errorf("%v: %s", err, strings.TrimSpace(string(out)))
		}
		return nil
	}
	if _, err := exec.LookPath("apk"); err == nil {
		cmd := exec.CommandContext(ctx, "apk", "add", "--no-cache", "nginx", "nginx-mod-stream")
		if out, err := cmd.CombinedOutput(); err != nil {
			return fmt.Errorf("%v: %s", err, strings.TrimSpace(string(out)))
		}
		return nil
	}
	return fmt.Errorf("未识别系统包管理器，请手动安装支持 stream_ssl_preread 的 nginx")
}

func findNginxBin() (string, error) {
	if p, err := exec.LookPath("nginx"); err == nil {
		return p, nil
	}
	for _, candidate := range []string{"/usr/sbin/nginx", "/sbin/nginx", "/usr/bin/nginx"} {
		if _, err := os.Stat(candidate); err == nil {
			return candidate, nil
		}
	}
	return "", fmt.Errorf("nginx not found")
}

func findCaddyBin() (string, error) {
	if p, err := exec.LookPath("caddy"); err == nil {
		return p, nil
	}
	if _, err := os.Stat(defaultCaddyBinPath); err == nil {
		return defaultCaddyBinPath, nil
	}
	return "", fmt.Errorf("caddy not found")
}

func installNativeCaddy(ctx context.Context) error {
	return installNativeCaddyVersion(ctx, caddyVersionTag, false)
}

var caddyTagPattern = regexp.MustCompile(`^v\d+\.\d+\.\d+([-.][A-Za-z0-9.]+)?$`)

// installNativeCaddyVersion downloads a specific Caddy release to a staged
// binary, optionally validates the live Caddyfile with the new binary first,
// backs up the previous binary, and atomically swaps it into place.
func installNativeCaddyVersion(ctx context.Context, tag string, validateLiveConfig bool) error {
	tag = strings.TrimSpace(tag)
	if tag == "" || strings.EqualFold(tag, "latest") {
		tag = caddyVersionTag
	}
	if !strings.HasPrefix(tag, "v") {
		tag = "v" + tag
	}
	if !caddyTagPattern.MatchString(tag) {
		return fmt.Errorf("无效的 Caddy 版本号: %s", tag)
	}
	var arch string
	switch runtime.GOARCH {
	case "amd64":
		arch = "amd64"
	case "arm64":
		arch = "arm64"
	default:
		return fmt.Errorf("Caddy 不支持当前架构: %s", runtime.GOARCH)
	}
	ver := strings.TrimPrefix(tag, "v")
	url := fmt.Sprintf("https://github.com/caddyserver/caddy/releases/download/%s/caddy_%s_linux_%s.tar.gz", tag, ver, arch)

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return err
	}
	client := &http.Client{Timeout: 3 * time.Minute}
	resp, err := client.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("下载 Caddy %s 失败: HTTP %d", tag, resp.StatusCode)
	}

	gz, err := gzip.NewReader(resp.Body)
	if err != nil {
		return err
	}
	defer gz.Close()

	tr := tar.NewReader(gz)
	tmpBin := defaultCaddyBinPath + ".tmp"
	extracted := false
	for {
		hdr, err := tr.Next()
		if err == io.EOF {
			break
		}
		if err != nil {
			return err
		}
		if filepath.Base(hdr.Name) == "caddy" && hdr.Typeflag == tar.TypeReg {
			if err := os.MkdirAll(filepath.Dir(defaultCaddyBinPath), 0o755); err != nil {
				return err
			}
			f, err := os.OpenFile(tmpBin, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o755)
			if err != nil {
				return err
			}
			_, copyErr := io.Copy(f, tr)
			_ = f.Close()
			if copyErr != nil {
				_ = os.Remove(tmpBin)
				return copyErr
			}
			extracted = true
			break
		}
	}
	if !extracted {
		return fmt.Errorf("Caddy 压缩包内未找到可执行文件")
	}

	// Preflight: verify the new binary runs and accepts the existing live Caddyfile BEFORE replacing!
	if out, err := exec.CommandContext(ctx, tmpBin, "version").CombinedOutput(); err != nil {
		_ = os.Remove(tmpBin)
		return fmt.Errorf("新版本 Caddy 二进制无法运行: %s", strings.TrimSpace(string(out)))
	}
	if validateLiveConfig {
		if _, err := os.Stat(defaultCaddyfilePath); err == nil {
			if out, err := exec.CommandContext(ctx, tmpBin, "validate", "--config", defaultCaddyfilePath, "--adapter", "caddyfile").CombinedOutput(); err != nil {
				_ = os.Remove(tmpBin)
				return fmt.Errorf("新版本 Caddy %s 配置预检未通过（未影响线上业务）: %s", tag, strings.TrimSpace(string(out)))
			}
		}
	}

	// Backup current binary so we can roll back automatically if service reload/restart fails.
	if oldBytes, err := os.ReadFile(defaultCaddyBinPath); err == nil && len(oldBytes) > 0 {
		_ = os.WriteFile(defaultCaddyBinPath+".bak", oldBytes, 0o755)
	}
	if err := os.Rename(tmpBin, defaultCaddyBinPath); err != nil {
		_ = os.Remove(tmpBin)
		return err
	}
	return nil
}

// upgradeNativeNginx upgrades system Nginx safely without overwriting
// /etc/nginx/nginx.conf, runs `nginx -t`, and performs a zero-downtime reload.
func upgradeNativeNginx(ctx context.Context, channel string) error {
	confBackup, hadConf := readFileBytes(defaultNginxConfPath)
	restoreConf := func() {
		if hadConf {
			_ = os.WriteFile(defaultNginxConfPath, confBackup, 0o644)
		}
	}
	var cmd *exec.Cmd
	if _, err := exec.LookPath("apt-get"); err == nil {
		if channel == "official" {
			// Add official nginx.org stable repository for Debian/Ubuntu (non-interactive, keep local confs)
			script := `set -e
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq curl gnupg2 ca-certificates lsb-release
OS_ID=$(. /etc/os-release && echo "$ID")
CODENAME=$(. /etc/os-release && echo "$VERSION_CODENAME")
if [ "$OS_ID" = "debian" ] || [ "$OS_ID" = "ubuntu" ]; then
  curl -fsSL https://nginx.org/keys/nginx_signing.key | gpg --dearmor --yes -o /usr/share/keyrings/nginx-archive-keyring.gpg
  echo "deb [signed-by=/usr/share/keyrings/nginx-archive-keyring.gpg] http://nginx.org/packages/${OS_ID} ${CODENAME} nginx" > /etc/apt/sources.list.d/nginx-official.list
  printf "Package: *\nPin: origin nginx.org\nPin: release o=nginx\nPin-Priority: 900\n" > /etc/apt/preferences.d/99nginx
  apt-get update -qq
  apt-get install -y -o Dpkg::Options::="--force-confold" nginx
else
  apt-get install -y --only-upgrade -o Dpkg::Options::="--force-confold" nginx libnginx-mod-stream || apt-get install -y -o Dpkg::Options::="--force-confold" nginx
fi`
			cmd = exec.CommandContext(ctx, "bash", "-c", script)
		} else {
			script := `set -e
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y --only-upgrade -o Dpkg::Options::="--force-confold" nginx libnginx-mod-stream 2>/dev/null || apt-get install -y --only-upgrade -o Dpkg::Options::="--force-confold" nginx`
			cmd = exec.CommandContext(ctx, "bash", "-c", script)
		}
	} else if _, err := exec.LookPath("dnf"); err == nil {
		cmd = exec.CommandContext(ctx, "dnf", "upgrade", "-y", "nginx")
	} else if _, err := exec.LookPath("yum"); err == nil {
		cmd = exec.CommandContext(ctx, "yum", "update", "-y", "nginx")
	} else if _, err := exec.LookPath("apk"); err == nil {
		cmd = exec.CommandContext(ctx, "apk", "upgrade", "nginx", "nginx-mod-stream")
	} else {
		return fmt.Errorf("未检测到支持的包管理器 (apt/dnf/yum/apk)")
	}
	if out, err := cmd.CombinedOutput(); err != nil {
		restoreConf()
		return fmt.Errorf("升级 Nginx 失败: %s", strings.TrimSpace(string(out)))
	}
	restoreConf()
	nginxBin, err := findNginxBin()
	if err != nil {
		return err
	}
	if out, err := exec.CommandContext(ctx, nginxBin, "-t").CombinedOutput(); err != nil {
		return fmt.Errorf("Nginx 升级后配置预检失败: %s", strings.TrimSpace(string(out)))
	}
	// Graceful reload (USR2/HUP via systemd reload or nginx -s reload) keeps active TCP connections alive!
	if _, err := os.Stat("/run/systemd/system"); err == nil {
		if err := reloadOrStartService("nginx"); err != nil {
			return fmt.Errorf("平滑重载 Nginx 失败: %v", err)
		}
	} else if out, err := exec.CommandContext(ctx, nginxBin, "-s", "reload").CombinedOutput(); err != nil {
		return fmt.Errorf("平滑重载 Nginx 失败: %s", strings.TrimSpace(string(out)))
	}
	return nil
}

func ensureCaddyService() error {
	if _, err := os.Stat("/run/systemd/system"); err != nil {
		return nil // non-systemd container environment
	}
	bin, err := findCaddyBin()
	if err != nil {
		return err
	}
	_ = os.MkdirAll("/etc/caddy", 0o755)
	_ = os.MkdirAll("/var/lib/caddy", 0o755)
	if _, err := os.Stat(defaultCaddyfilePath); os.IsNotExist(err) {
		_ = os.WriteFile(defaultCaddyfilePath, []byte("{\n    http_port 81\n    https_port 444\n}\n"), 0o644)
	}
	unit := fmt.Sprintf(`[Unit]
Description=VPSOSO Box Native Caddy Server
After=network-online.target
Wants=network-online.target

[Service]
Type=notify
User=root
Environment=XDG_DATA_HOME=/var/lib/caddy
Environment=XDG_CONFIG_HOME=/var/lib/caddy
ExecStart=%s run --environ --config %s
ExecReload=%s reload --config %s --force
TimeoutStopSec=5s
LimitNOFILE=1048576
Restart=on-failure
RestartSec=3

[Install]
WantedBy=multi-user.target
`, bin, defaultCaddyfilePath, bin, defaultCaddyfilePath)

	if err := os.WriteFile(defaultCaddyUnitPath, []byte(unit), 0o644); err != nil {
		return err
	}
	_ = exec.Command("systemctl", "daemon-reload").Run()
	_ = exec.Command("systemctl", "enable", "caddy").Run()
	return nil
}

func ensureDecoySite(dir, templateName string) error {
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return err
	}
	idx := filepath.Join(dir, "index.html")
	if templateName != "" {
		return os.WriteFile(idx, []byte(DecoyHTMLForTemplate(templateName)), 0o644)
	}
	if _, err := os.Stat(idx); os.IsNotExist(err) {
		return os.WriteFile(idx, []byte(DefaultDecoyHTML), 0o644)
	}
	return nil
}

func syncDecoyTemplates(baseDir string, archives map[string]string) error {
	// Built-in templates always materialized in deterministic roots.
	if err := ensureDecoySite(baseDir, "ai_hub"); err != nil {
		return err
	}
	if err := ensureDecoySite(filepath.Join(baseDir, "video_stream"), "video_stream"); err != nil {
		return err
	}
	if err := ensureDecoySite(filepath.Join(baseDir, "tech_blog"), "tech_blog"); err != nil {
		return err
	}
	for tplID, b64 := range archives {
		tplID = strings.TrimSpace(tplID)
		if !decoyTemplateIDPattern.MatchString(tplID) || tplID == "ai_hub" || tplID == "video_stream" || tplID == "tech_blog" || tplID == "cloud_status" || tplID == "minimal" {
			continue
		}
		rawZip, err := base64.StdEncoding.DecodeString(b64)
		if err != nil {
			return fmt.Errorf("伪装站模板 %s 解码失败: %w", tplID, err)
		}
		if err := extractDecoyZip(filepath.Join(baseDir, tplID), rawZip); err != nil {
			return fmt.Errorf("写入伪装站模板 %s 失败: %w", tplID, err)
		}
	}
	return nil
}

func extractDecoyZip(targetDir string, rawZip []byte) error {
	zr, err := zip.NewReader(bytes.NewReader(rawZip), int64(len(rawZip)))
	if err != nil {
		return err
	}
	tmpDir := targetDir + ".tmp"
	_ = os.RemoveAll(tmpDir)
	if err := os.MkdirAll(tmpDir, 0o755); err != nil {
		return err
	}
	const maxFiles = 200
	const maxTotalBytes = 25 << 20
	var totalBytes int64
	fileCount := 0
	cleanTmp := filepath.Clean(tmpDir) + string(os.PathSeparator)

	for _, f := range zr.File {
		name := filepath.Clean(strings.TrimPrefix(f.Name, "/"))
		if name == "." || name == "" || strings.HasPrefix(name, "..") || filepath.IsAbs(name) {
			continue
		}
		dest := filepath.Join(tmpDir, name)
		if !strings.HasPrefix(filepath.Clean(dest)+string(os.PathSeparator), cleanTmp) && filepath.Clean(dest) != filepath.Clean(tmpDir) {
			_ = os.RemoveAll(tmpDir)
			return fmt.Errorf("非法压缩包路径: %s", f.Name)
		}
		if f.FileInfo().IsDir() {
			_ = os.MkdirAll(dest, 0o755)
			continue
		}
		fileCount++
		if fileCount > maxFiles {
			_ = os.RemoveAll(tmpDir)
			return fmt.Errorf("伪装站文件数量超过上限 (%d)", maxFiles)
		}
		if err := os.MkdirAll(filepath.Dir(dest), 0o755); err != nil {
			_ = os.RemoveAll(tmpDir)
			return err
		}
		rc, err := f.Open()
		if err != nil {
			_ = os.RemoveAll(tmpDir)
			return err
		}
		out, err := os.OpenFile(dest, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o644)
		if err != nil {
			_ = rc.Close()
			_ = os.RemoveAll(tmpDir)
			return err
		}
		n, copyErr := io.Copy(out, io.LimitReader(rc, maxTotalBytes-totalBytes+1))
		_ = rc.Close()
		_ = out.Close()
		if copyErr != nil {
			_ = os.RemoveAll(tmpDir)
			return copyErr
		}
		totalBytes += n
		if totalBytes > maxTotalBytes {
			_ = os.RemoveAll(tmpDir)
			return fmt.Errorf("伪装站解压体积超过上限 (25MB)")
		}
	}
	backupDir := targetDir + ".old"
	_ = os.RemoveAll(backupDir)
	hadOld := false
	if _, err := os.Stat(targetDir); err == nil {
		if err := os.Rename(targetDir, backupDir); err == nil {
			hadOld = true
		}
	}
	if err := os.Rename(tmpDir, targetDir); err != nil {
		if hadOld {
			_ = os.Rename(backupDir, targetDir)
		}
		_ = os.RemoveAll(tmpDir)
		return err
	}
	_ = os.RemoveAll(backupDir)
	return nil
}

// Apply validates rendered nginx.conf and Caddyfile in staged temp files
// (non-destructive Dry-Run) BEFORE touching live files, then atomically swaps
// and hot-reloads native nginx + caddy with full rollback on reload failure.
func (m *Manager) Apply(req ApplyRequest) (*StatusReport, error) {
	m.mu.Lock()
	defer m.mu.Unlock()

	req = normalizeRequest(req)
	nginxCfg, err := RenderNginxConfig(req)
	if err != nil {
		m.lastErr = err.Error()
		return nil, err
	}
	caddyCfg, err := RenderCaddyfile(req)
	if err != nil {
		m.lastErr = err.Error()
		return nil, err
	}

	if !req.DryRun {
		if err := syncDecoyTemplates(req.DecoyDir, req.DecoyArchives); err != nil {
			m.lastErr = err.Error()
			return nil, fmt.Errorf("初始化伪装站目录失败: %w", err)
		}
	}

	if err := os.MkdirAll(filepath.Dir(m.nginxConfPath), 0o755); err != nil {
		return nil, err
	}
	if err := os.MkdirAll(filepath.Dir(m.caddyfilePath), 0o755); err != nil {
		return nil, err
	}

	// Stage 1 (Non-destructive Dry-Run): write to staged temp files and run
	// nginx -t + caddy validate BEFORE modifying live production configs.
	stagedNginx := m.nginxConfPath + ".dryrun"
	stagedCaddy := m.caddyfilePath + ".dryrun"
	defer func() {
		_ = os.Remove(stagedNginx)
		_ = os.Remove(stagedCaddy)
	}()

	if err := os.WriteFile(stagedNginx, []byte(nginxCfg), 0o644); err != nil {
		return nil, fmt.Errorf("写入暂存 nginx.conf 失败: %w", err)
	}
	if err := os.WriteFile(stagedCaddy, []byte(caddyCfg), 0o644); err != nil {
		return nil, fmt.Errorf("写入暂存 Caddyfile 失败: %w", err)
	}

	// Validate nginx -t against staged config
	if m.validateNginx != nil {
		if err := m.validateNginx(stagedNginx); err != nil {
			msg := fmt.Sprintf("nginx -t 预检失败（未改动线上配置）: %v", err)
			m.lastErr = msg
			return nil, fmt.Errorf("%s", msg)
		}
	} else if nginxBin, err := findNginxBin(); err == nil {
		cmd := exec.Command(nginxBin, "-t", "-c", stagedNginx)
		if out, err := cmd.CombinedOutput(); err != nil {
			msg := fmt.Sprintf("nginx -t 预检失败（未改动线上配置）: %s", strings.TrimSpace(string(out)))
			m.lastErr = msg
			return nil, fmt.Errorf("%s", msg)
		}
	}

	// Validate caddy validate against staged config
	if m.validateCaddy != nil {
		if err := m.validateCaddy(stagedCaddy); err != nil {
			msg := fmt.Sprintf("caddy validate 预检失败（未改动线上配置）: %v", err)
			m.lastErr = msg
			return nil, fmt.Errorf("%s", msg)
		}
	} else if caddyBin, err := findCaddyBin(); err == nil {
		cmd := exec.Command(caddyBin, "validate", "--config", stagedCaddy, "--adapter", "caddyfile")
		if out, err := cmd.CombinedOutput(); err != nil {
			msg := fmt.Sprintf("caddy validate 预检失败（未改动线上配置）: %s", strings.TrimSpace(string(out)))
			m.lastErr = msg
			return nil, fmt.Errorf("%s", msg)
		}
	}

	if req.DryRun {
		st := m.statusLocked(false)
		st.NginxConfig = nginxCfg
		st.CaddyConfig = caddyCfg
		return st, nil
	}

	// Stage 2 (Atomic swap + automatic rollback on reload failure):
	oldNginx, hadNginx := readFileBytes(m.nginxConfPath)
	oldCaddy, hadCaddy := readFileBytes(m.caddyfilePath)

	rollback := func() {
		if hadNginx {
			_ = os.WriteFile(m.nginxConfPath, oldNginx, 0o644)
		} else {
			_ = os.Remove(m.nginxConfPath)
		}
		if hadCaddy {
			_ = os.WriteFile(m.caddyfilePath, oldCaddy, 0o644)
		} else {
			_ = os.Remove(m.caddyfilePath)
		}
	}

	if err := os.Rename(stagedNginx, m.nginxConfPath); err != nil {
		return nil, fmt.Errorf("原子替换 nginx.conf 失败: %w", err)
	}
	if err := os.Rename(stagedCaddy, m.caddyfilePath); err != nil {
		rollback()
		return nil, fmt.Errorf("原子替换 Caddyfile 失败: %w", err)
	}

	// Reload or start services and propagate errors (rolling back on failure)
	if m.reloadServices != nil {
		m.reloadServices()
	} else if _, err := os.Stat("/run/systemd/system"); err == nil {
		if err := reloadOrStartService("nginx"); err != nil {
			rollback()
			_ = reloadOrStartService("nginx")
			msg := fmt.Sprintf("重载/启动 Nginx 失败，已自动回滚: %v", err)
			m.lastErr = msg
			return nil, fmt.Errorf("%s", msg)
		}
		if err := reloadOrStartService("caddy"); err != nil {
			rollback()
			_ = reloadOrStartService("nginx")
			_ = reloadOrStartService("caddy")
			msg := fmt.Sprintf("重载/启动 Caddy 失败，已自动回滚: %v", err)
			m.lastErr = msg
			return nil, fmt.Errorf("%s", msg)
		}
	} else if _, err := exec.LookPath("rc-service"); err == nil {
		if err := reloadOrStartOpenRC("nginx"); err != nil {
			rollback()
			_ = reloadOrStartOpenRC("nginx")
			msg := fmt.Sprintf("重载/启动 Nginx (OpenRC) 失败，已自动回滚: %v", err)
			m.lastErr = msg
			return nil, fmt.Errorf("%s", msg)
		}
		if err := reloadOrStartOpenRC("caddy"); err != nil {
			rollback()
			_ = reloadOrStartOpenRC("nginx")
			_ = reloadOrStartOpenRC("caddy")
			msg := fmt.Sprintf("重载/启动 Caddy (OpenRC) 失败，已自动回滚: %v", err)
			m.lastErr = msg
			return nil, fmt.Errorf("%s", msg)
		}
	}

	reqCopy := req
	m.lastReq = &reqCopy
	m.lastErr = ""
	m.saveState(req)
	return m.statusLocked(false), nil
}

func reloadOrStartService(svc string) error {
	if exec.Command("systemctl", "is-active", "--quiet", svc).Run() == nil {
		if err := exec.Command("systemctl", "reload", svc).Run(); err == nil {
			return nil
		}
		if out, err := exec.Command("systemctl", "restart", svc).CombinedOutput(); err != nil {
			return fmt.Errorf("%v: %s", err, strings.TrimSpace(string(out)))
		}
		return nil
	}
	_ = exec.Command("systemctl", "enable", svc).Run()
	if out, err := exec.Command("systemctl", "start", svc).CombinedOutput(); err != nil {
		return fmt.Errorf("%v: %s", err, strings.TrimSpace(string(out)))
	}
	return nil
}

func reloadOrStartOpenRC(svc string) error {
	if exec.Command("rc-service", svc, "status").Run() == nil {
		if err := exec.Command("rc-service", svc, "reload").Run(); err == nil {
			return nil
		}
		if out, err := exec.Command("rc-service", svc, "restart").CombinedOutput(); err != nil {
			return fmt.Errorf("%v: %s", err, strings.TrimSpace(string(out)))
		}
		return nil
	}
	_ = exec.Command("rc-update", "add", svc, "default").Run()
	if out, err := exec.Command("rc-service", svc, "start").CombinedOutput(); err != nil {
		return fmt.Errorf("%v: %s", err, strings.TrimSpace(string(out)))
	}
	return nil
}

// Control starts, stops, restarts, reloads, or hot-upgrades nginx / caddy / all.
func (m *Manager) Control(req ControlRequest) (*StatusReport, error) {
	m.mu.Lock()
	defer m.mu.Unlock()

	if req.Action == "upgrade_caddy" {
		ctx, cancel := context.WithTimeout(context.Background(), 4*time.Minute)
		defer cancel()
		if err := installNativeCaddyVersion(ctx, req.Version, true); err != nil {
			m.lastErr = "升级 Caddy 失败: " + err.Error()
			return nil, fmt.Errorf("%s", m.lastErr)
		}
		if err := ensureCaddyService(); err != nil {
			m.lastErr = "更新 Caddy 服务失败: " + err.Error()
			return nil, fmt.Errorf("%s", m.lastErr)
		}
		if _, err := os.Stat("/run/systemd/system"); err == nil {
			if out, err := exec.Command("systemctl", "restart", "caddy").CombinedOutput(); err != nil {
				// Automatic rollback to previous Caddy binary on startup failure!
				if bak, berr := os.ReadFile(defaultCaddyBinPath + ".bak"); berr == nil && len(bak) > 0 {
					_ = os.WriteFile(defaultCaddyBinPath, bak, 0o755)
					_ = exec.Command("systemctl", "restart", "caddy").Run()
				}
				m.lastErr = fmt.Sprintf("重启新版本 Caddy 失败（已自动回滚旧版本）: %s", strings.TrimSpace(string(out)))
				return nil, fmt.Errorf("%s", m.lastErr)
			}
		}
		m.lastErr = ""
		return m.statusLocked(false), nil
	}

	if req.Action == "upgrade_nginx" {
		ctx, cancel := context.WithTimeout(context.Background(), 4*time.Minute)
		defer cancel()
		if err := upgradeNativeNginx(ctx, req.Channel); err != nil {
			m.lastErr = err.Error()
			return nil, err
		}
		m.lastErr = ""
		return m.statusLocked(false), nil
	}

	var svcs []string
	switch req.Service {
	case "nginx":
		svcs = []string{"nginx"}
	case "caddy":
		svcs = []string{"caddy"}
	case "all", "":
		svcs = []string{"nginx", "caddy"}
	default:
		return nil, fmt.Errorf("未知服务: %s", req.Service)
	}

	switch req.Action {
	case "start", "stop", "restart", "reload":
	default:
		return nil, fmt.Errorf("未知操作: %s", req.Action)
	}

	for _, s := range svcs {
		if out, err := exec.Command("systemctl", req.Action, s).CombinedOutput(); err != nil {
			m.lastErr = fmt.Sprintf("%s %s 失败: %s", s, req.Action, strings.TrimSpace(string(out)))
			return nil, fmt.Errorf("%s", m.lastErr)
		}
	}
	m.lastErr = ""
	return m.statusLocked(false), nil
}

// Status returns current native Nginx + Caddy status and optional logs.
func (m *Manager) Status(includeLogs bool) *StatusReport {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.statusLocked(includeLogs)
}

func (m *Manager) statusLocked(includeLogs bool) *StatusReport {
	r := &StatusReport{
		LastError: m.lastErr,
	}
	if m.lastReq != nil {
		r.RouteCount = len(m.lastReq.Routes)
	}
	if nginxBin, err := findNginxBin(); err == nil {
		r.NginxInstalled = true
		if out, err := exec.Command(nginxBin, "-v").CombinedOutput(); err == nil {
			r.NginxVersion = strings.TrimSpace(string(out))
		}
		if out, err := exec.Command(nginxBin, "-V").CombinedOutput(); err == nil {
			s := string(out)
			r.HasStreamPreread = strings.Contains(s, "stream_ssl_preread")
		}
		r.NginxRunning = exec.Command("systemctl", "is-active", "--quiet", "nginx").Run() == nil
	}
	if caddyBin, err := findCaddyBin(); err == nil {
		r.CaddyInstalled = true
		if out, err := exec.Command(caddyBin, "version").Output(); err == nil {
			// Extract clean version token (e.g. "v2.9.1") ignoring any stderr JSON warnings
			fields := strings.Fields(strings.TrimSpace(string(out)))
			if len(fields) > 0 {
				r.CaddyVersion = fields[0]
			}
		}
		r.CaddyRunning = exec.Command("systemctl", "is-active", "--quiet", "caddy").Run() == nil
	}
	if r.CaddyInstalled {
		if _, err := os.Stat("/var/www/vpsoso-decoy/index.html"); err == nil {
			r.DecoyReady = true
		}
	}
	r.Certs = ListCaddyCerts()
	if b, ok := readFileBytes(m.nginxConfPath); ok {
		r.NginxConfig = string(b)
	}
	if b, ok := readFileBytes(m.caddyfilePath); ok {
		r.CaddyConfig = string(b)
	}
	if includeLogs {
		var lb strings.Builder
		if out, err := exec.Command("journalctl", "-u", "caddy", "-n", "25", "--no-pager").CombinedOutput(); err == nil {
			lb.WriteString("=== Caddy Logs ===\n")
			lb.Write(out)
		}
		if out, err := exec.Command("journalctl", "-u", "nginx", "-n", "20", "--no-pager").CombinedOutput(); err == nil {
			lb.WriteString("\n=== Nginx Logs ===\n")
			lb.Write(out)
		}
		r.Logs = lb.String()
	}
	return r
}

func nginxHasStreamPreread() bool {
	nginxBin, err := findNginxBin()
	if err != nil {
		return false
	}
	out, err := exec.Command(nginxBin, "-V").CombinedOutput()
	if err != nil {
		return false
	}
	if !strings.Contains(string(out), "stream_ssl_preread") {
		return false
	}
	// If stream was built as a dynamic module (--with-stream=dynamic), verify the .so exists.
	if strings.Contains(string(out), "--with-stream=dynamic") && detectStreamModuleLine() == "" {
		return false
	}
	return true
}

func readFileBytes(path string) ([]byte, bool) {
	b, err := os.ReadFile(path)
	if err != nil {
		return nil, false
	}
	return b, true
}
