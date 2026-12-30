package handler

import (
	"archive/zip"
	"bytes"
	"crypto/rand"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"mime"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"time"

	"go-backend/internal/http/response"
	"go-backend/internal/store/model"
)

const (
	decoyMaxUploadBytes   = 5 << 20  // 5 MiB upload cap (clean for WebSocket sync & static HTML/JS/CSS)
	decoyMaxUnpackedBytes = 15 << 20 // 15 MiB extracted limit
	decoyMaxFiles         = 200
)

var (
	decoyIDPattern     = regexp.MustCompile(`^custom_[a-zA-Z0-9_-]{3,48}$`)
	decoyBlockedExts   = map[string]bool{".php": true, ".phtml": true, ".sh": true, ".bash": true, ".exe": true, ".dll": true, ".so": true, ".cgi": true, ".pl": true, ".py": true, ".bat": true, ".cmd": true, ".ps1": true, ".jsp": true, ".asp": true, ".aspx": true}
	reHTMLAssetRef     = regexp.MustCompile(`(?i)(href|src)=["']([^"']+)["']`)
	reHTMLStylesheetEl = regexp.MustCompile(`(?i)<link\b[^>]*rel=["']stylesheet["'][^>]*href=["']([^"']+)["'][^>]*/?>`)
	reHTMLScriptEl     = regexp.MustCompile(`(?i)<script\b[^>]*src=["']([^"']+)["'][^>]*>\s*</script>`)
)

type decoyTemplateMeta struct {
	ID          string `json:"id"`
	Name        string `json:"name"`
	Description string `json:"description"`
	Builtin     bool   `json:"builtin"`
	SizeBytes   int64  `json:"sizeBytes"`
	FileCount   int    `json:"fileCount"`
	UsedByCount int    `json:"usedByCount"`
	CreatedTime int64  `json:"createdTime"`
	UpdatedTime int64  `json:"updatedTime"`
}

func (h *Handler) SetDecoyTemplatesDir(dir string) {
	h.decoyTemplatesDir = strings.TrimSpace(dir)
}

func (h *Handler) decoyDir() string {
	if strings.TrimSpace(h.decoyTemplatesDir) != "" {
		return h.decoyTemplatesDir
	}
	return "/app/data/decoy-templates"
}

func builtinDecoyTemplates() []decoyTemplateMeta {
	return []decoyTemplateMeta{
		{
			ID:          "ai_hub",
			Name:        "OpenWeights AI 开源模型镜像站",
			Description: "内置模板 · 模拟大流量开源大模型权重下载页，附带 HuggingFace 302 下载跳转",
			Builtin:     true,
			SizeBytes:   int64(len(builtinDecoyHTML("ai_hub"))),
			FileCount:   1,
		},
		{
			ID:          "cloud_status",
			Name:        "EdgeNet 云监控状态页",
			Description: "内置模板 · 模拟全球边缘节点监控与运行状态页",
			Builtin:     true,
			SizeBytes:   int64(len(builtinDecoyHTML("cloud_status"))),
			FileCount:   1,
		},
		{
			ID:          "minimal",
			Name:        "极简静态学术镜像页",
			Description: "内置模板 · 极轻量静态科研文档说明页",
			Builtin:     true,
			SizeBytes:   int64(len(builtinDecoyHTML("minimal"))),
			FileCount:   1,
		},
	}
}

func builtinDecoyHTML(id string) string {
	switch id {
	case "cloud_status":
		return `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1.0"><title>EdgeNet Status — All Systems Operational</title><style>body{font-family:system-ui,-apple-system,sans-serif;background:#f8fafc;color:#0f172a;margin:0;padding:48px 20px}.wrap{max-width:720px;margin:0 auto}.banner{background:#10b981;color:#fff;padding:16px 20px;border-radius:10px;font-weight:600;margin-bottom:24px}.row{background:#fff;border:1px solid #e2e8f0;padding:14px 18px;border-radius:8px;margin-bottom:10px;display:flex;justify-content:space-between}.ok{color:#059669;font-weight:500}</style></head><body><div class="wrap"><h1>EdgeNet Global Telemetry</h1><div class="banner">All Systems Operational — 99.98% 30-day uptime</div><div class="row"><span>North America Edge POP</span><span class="ok">Operational</span></div><div class="row"><span>Asia-Pacific Transit Backbone</span><span class="ok">Operational</span></div><div class="row"><span>Europe Anycast Ingress</span><span class="ok">Operational</span></div><div class="row"><span>DNS &amp; TLS Certificate Authority</span><span class="ok">Operational</span></div></div></body></html>`
	case "minimal":
		return `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"><title>Research Mirror</title></head><body style="font-family:sans-serif;max-width:640px;margin:60px auto;color:#222"><h1>Static Archive Mirror</h1><p>This node serves read-only scientific datasets over HTTPS (HTTP/2 &amp; TLS 1.3).</p></body></html>`
	default:
		return `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1.0"><title>OpenWeights Mirror — Edge Research CDN</title><style>body{font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;background:#0b1120;color:#e2e8f0;margin:0;padding:48px 20px}.wrap{max-width:780px;margin:0 auto}h1{font-size:28px;margin-bottom:8px;color:#f8fafc}p.sub{color:#94a3b8;margin-top:0;margin-bottom:32px}.card{background:#111827;border:1px solid #1e293b;border-radius:12px;padding:18px 22px;margin-bottom:14px;display:flex;justify-content:space-between;align-items:center}.name{font-weight:600;color:#f1f5f9}.meta{font-size:13px;color:#64748b;margin-top:4px}a.btn{background:#2563eb;color:#fff;text-decoration:none;padding:8px 16px;border-radius:8px;font-size:13px;font-weight:500}footer{margin-top:40px;font-size:12px;color:#475569;text-align:center}</style></head><body><div class="wrap"><h1>OpenWeights Edge Mirror</h1><p class="sub">High-throughput HTTPS mirror for open-weight machine learning checkpoints.</p><div class="card"><div><div class="name">Meta-Llama-3.1-70B-Instruct (GGUF Q8_0)</div><div class="meta">Format: GGUF · SHA256 verified · Redirected via CDN</div></div><a class="btn" href="#">Download</a></div><div class="card"><div><div class="name">Meta-Llama-3.1-8B-Instruct (Safetensors)</div><div class="meta">Format: Safetensors · FP16 · Edge Accelerated</div></div><a class="btn" href="#">Download</a></div><footer>Status: Operational · TLS 1.3 + HTTP/2 Enabled</footer></div></body></html>`
	}
}

func (h *Handler) listCustomDecoyTemplates() []decoyTemplateMeta {
	root := h.decoyDir()
	entries, err := os.ReadDir(root)
	if err != nil {
		return nil
	}
	var out []decoyTemplateMeta
	for _, ent := range entries {
		if !ent.IsDir() || !decoyIDPattern.MatchString(ent.Name()) {
			continue
		}
		metaBytes, err := os.ReadFile(filepath.Join(root, ent.Name(), "meta.json"))
		if err != nil {
			continue
		}
		var m decoyTemplateMeta
		if json.Unmarshal(metaBytes, &m) == nil && m.ID == ent.Name() {
			m.Builtin = false
			out = append(out, m)
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i].UpdatedTime > out[j].UpdatedTime })
	return out
}

// customDecoyArchiveBase64 loads the normalized zip archive for a custom decoy
// template so it can be pushed to an Agent via GatewayApply.
func (h *Handler) customDecoyArchiveBase64(templateID string) (string, bool) {
	if !decoyIDPattern.MatchString(templateID) {
		return "", false
	}
	zipPath := filepath.Join(h.decoyDir(), templateID, "site.zip")
	raw, err := os.ReadFile(zipPath)
	if err != nil || len(raw) == 0 {
		return "", false
	}
	return base64.StdEncoding.EncodeToString(raw), true
}

func (h *Handler) gatewayDecoyList(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost && r.Method != http.MethodGet {
		response.WriteJSON(w, response.ErrDefault("请求失败"))
		return
	}
	usage := make(map[string]int)
	if routes, err := h.repo.ListGatewayRoutes(0); err == nil {
		for _, rt := range routes {
			if rt.Mode != "reality_self" {
				continue
			}
			tpl := strings.TrimSpace(rt.DecoyTemplate)
			if tpl == "" {
				tpl = "ai_hub"
			}
			usage[tpl]++
		}
	}
	customs := h.listCustomDecoyTemplates()
	builtins := builtinDecoyTemplates()
	list := make([]decoyTemplateMeta, 0, len(customs)+len(builtins))
	for _, m := range customs {
		m.UsedByCount = usage[m.ID]
		list = append(list, m)
	}
	for _, m := range builtins {
		m.UsedByCount = usage[m.ID]
		list = append(list, m)
	}
	response.WriteJSON(w, response.OK(list))
}

func (h *Handler) gatewayDecoyUpload(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		response.WriteJSON(w, response.ErrDefault("请求失败"))
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, decoyMaxUploadBytes+(512<<10))
	if err := r.ParseMultipartForm(decoyMaxUploadBytes + (256 << 10)); err != nil {
		response.WriteJSON(w, response.ErrDefault("上传文件超过 5MB 上限或表单解析失败"))
		return
	}
	file, header, err := r.FormFile("file")
	if err != nil {
		response.WriteJSON(w, response.ErrDefault("请选择要上传的 .html 或 .zip 文件"))
		return
	}
	defer file.Close()

	raw, err := io.ReadAll(io.LimitReader(file, decoyMaxUploadBytes+1))
	if err != nil {
		response.WriteJSON(w, response.ErrDefault("读取上传文件失败"))
		return
	}
	if len(raw) == 0 {
		response.WriteJSON(w, response.ErrDefault("上传的文件为空"))
		return
	}
	if len(raw) > decoyMaxUploadBytes {
		response.WriteJSON(w, response.ErrDefault("伪装站文件不能超过 5MB（静态 HTML/CSS/JS/图片完全够用）"))
		return
	}

	name := strings.TrimSpace(r.FormValue("name"))
	desc := strings.TrimSpace(r.FormValue("description"))
	reqID := strings.TrimSpace(r.FormValue("id"))
	ext := strings.ToLower(filepath.Ext(header.Filename))
	if name == "" {
		base := strings.TrimSuffix(filepath.Base(header.Filename), filepath.Ext(header.Filename))
		name = strings.TrimSpace(base)
		if name == "" {
			name = "自定义伪装站"
		}
	}
	if len([]rune(name)) > 40 {
		name = string([]rune(name)[:40])
	}
	if len([]rune(desc)) > 160 {
		desc = string([]rune(desc)[:160])
	}

	files := make(map[string][]byte)
	switch ext {
	case ".html", ".htm":
		files["index.html"] = raw
	case ".zip":
		parsed, perr := parseSafeStaticZip(raw)
		if perr != nil {
			response.WriteJSON(w, response.ErrDefault(perr.Error()))
			return
		}
		files = parsed
	default:
		response.WriteJSON(w, response.ErrDefault("仅支持上传单个 .html 文件或包含 index.html 的静态站点 .zip 压缩包"))
		return
	}

	if _, hasIndex := files["index.html"]; !hasIndex {
		response.WriteJSON(w, response.ErrDefault("压缩包根目录必须包含 index.html"))
		return
	}

	normZip, totalBytes, err := packDecoyZip(files)
	if err != nil {
		response.WriteJSON(w, response.Err(-2, "打包伪装站失败: "+err.Error()))
		return
	}

	id := reqID
	now := time.Now().UnixMilli()
	createdAt := now
	if id != "" {
		if !decoyIDPattern.MatchString(id) {
			response.WriteJSON(w, response.ErrDefault("无效模板 ID"))
			return
		}
		if prevBytes, err := os.ReadFile(filepath.Join(h.decoyDir(), id, "meta.json")); err == nil {
			var prev decoyTemplateMeta
			if json.Unmarshal(prevBytes, &prev) == nil && prev.CreatedTime > 0 {
				createdAt = prev.CreatedTime
			}
		}
	} else {
		var rnd [4]byte
		_, _ = rand.Read(rnd[:])
		id = "custom_" + hex.EncodeToString(rnd[:])
	}

	tplDir := filepath.Join(h.decoyDir(), id)
	if err := os.MkdirAll(tplDir, 0o755); err != nil {
		response.WriteJSON(w, response.Err(-2, "创建伪装站目录失败: "+err.Error()))
		return
	}
	if err := os.WriteFile(filepath.Join(tplDir, "site.zip"), normZip, 0o644); err != nil {
		response.WriteJSON(w, response.Err(-2, "保存伪装站包失败: "+err.Error()))
		return
	}

	meta := decoyTemplateMeta{
		ID:          id,
		Name:        name,
		Description: desc,
		Builtin:     false,
		SizeBytes:   totalBytes,
		FileCount:   len(files),
		CreatedTime: createdAt,
		UpdatedTime: now,
	}
	metaBytes, _ := json.MarshalIndent(meta, "", "  ")
	if err := os.WriteFile(filepath.Join(tplDir, "meta.json"), metaBytes, 0o644); err != nil {
		response.WriteJSON(w, response.Err(-2, "保存伪装站元信息失败: "+err.Error()))
		return
	}

	// If this was an update of an existing template in use on nodes, re-sync those nodes'
	// 443 gateways asynchronously so slow/offline servers never block the upload HTTP response.
	var targetNodeIDs []int64
	if reqID != "" {
		if routes, err := h.repo.ListGatewayRoutes(0); err == nil {
			seenNodes := make(map[int64]bool)
			for _, rt := range routes {
				if rt.Mode == "reality_self" && rt.Enabled == 1 && rt.DecoyTemplate == id && !seenNodes[rt.NodeID] {
					seenNodes[rt.NodeID] = true
					targetNodeIDs = append(targetNodeIDs, rt.NodeID)
				}
			}
		}
	}
	if len(targetNodeIDs) > 0 {
		ids := append([]int64(nil), targetNodeIDs...)
		go func() {
			sem := make(chan struct{}, 4)
			for _, nid := range ids {
				sem <- struct{}{}
				go func(nodeID int64) {
					defer func() { <-sem }()
					_, _ = h.applyNodeGateway(nodeID)
				}(nid)
			}
		}()
	}
	msg := "上传成功"
	if len(targetNodeIDs) > 0 {
		msg = fmt.Sprintf("已更新模板，正在后台同步至 %d 台服务器的 443 网关", len(targetNodeIDs))
	}
	response.WriteJSON(w, response.R{Code: 0, Msg: msg, TS: now, Data: meta})
}

func (h *Handler) exportDecoyTemplatesBackup() []model.DecoyTemplateBackup {
	metas := h.listCustomDecoyTemplates()
	if len(metas) == 0 {
		return nil
	}
	out := make([]model.DecoyTemplateBackup, 0, len(metas))
	for _, m := range metas {
		b64, ok := h.customDecoyArchiveBase64(m.ID)
		if !ok || b64 == "" {
			continue
		}
		out = append(out, model.DecoyTemplateBackup{
			ID:            m.ID,
			Name:          m.Name,
			Description:   m.Description,
			ArchiveBase64: b64,
			SizeBytes:     m.SizeBytes,
			FileCount:     m.FileCount,
			CreatedTime:   m.CreatedTime,
			UpdatedTime:   m.UpdatedTime,
		})
	}
	return out
}

func (h *Handler) restoreDecoyTemplatesBackup(items []model.DecoyTemplateBackup) {
	if len(items) == 0 {
		return
	}
	for _, item := range items {
		id := strings.TrimSpace(item.ID)
		if !decoyIDPattern.MatchString(id) || strings.TrimSpace(item.ArchiveBase64) == "" {
			continue
		}
		rawZip, err := base64.StdEncoding.DecodeString(item.ArchiveBase64)
		if err != nil || len(rawZip) == 0 || len(rawZip) > decoyMaxUploadBytes {
			continue
		}
		files, err := parseSafeStaticZip(rawZip)
		if err != nil {
			continue
		}
		normZip, totalBytes, err := packDecoyZip(files)
		if err != nil {
			continue
		}
		tplDir := filepath.Join(h.decoyDir(), id)
		if err := os.MkdirAll(tplDir, 0o755); err != nil {
			continue
		}
		if err := os.WriteFile(filepath.Join(tplDir, "site.zip"), normZip, 0o644); err != nil {
			continue
		}
		name := strings.TrimSpace(item.Name)
		if name == "" {
			name = id
		}
		now := time.Now().UnixMilli()
		created := item.CreatedTime
		if created <= 0 {
			created = now
		}
		updated := item.UpdatedTime
		if updated <= 0 {
			updated = now
		}
		meta := decoyTemplateMeta{
			ID:          id,
			Name:        name,
			Description: strings.TrimSpace(item.Description),
			Builtin:     false,
			SizeBytes:   totalBytes,
			FileCount:   len(files),
			CreatedTime: created,
			UpdatedTime: updated,
		}
		if metaBytes, err := json.MarshalIndent(meta, "", "  "); err == nil {
			_ = os.WriteFile(filepath.Join(tplDir, "meta.json"), metaBytes, 0o644)
		}
	}
}

func (h *Handler) gatewayDecoyDelete(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		response.WriteJSON(w, response.ErrDefault("请求失败"))
		return
	}
	var req struct {
		ID string `json:"id"`
	}
	if err := decodeJSON(r.Body, &req); err != nil || !decoyIDPattern.MatchString(strings.TrimSpace(req.ID)) {
		response.WriteJSON(w, response.ErrDefault("仅支持删除自定义伪装站模板"))
		return
	}
	id := strings.TrimSpace(req.ID)
	if routes, err := h.repo.ListGatewayRoutes(0); err == nil {
		var inUse []string
		for _, rt := range routes {
			if rt.Mode == "reality_self" && rt.DecoyTemplate == id {
				inUse = append(inUse, rt.Domain)
			}
		}
		if len(inUse) > 0 {
			response.WriteJSON(w, response.ErrDefault(fmt.Sprintf("模板正在被域名 %s 使用，请先在 443 网关切换到其他模板后再删除", strings.Join(inUse, "、"))))
			return
		}
	}
	if err := os.RemoveAll(filepath.Join(h.decoyDir(), id)); err != nil {
		response.WriteJSON(w, response.Err(-2, err.Error()))
		return
	}
	response.WriteJSON(w, response.OK(map[string]bool{"deleted": true}))
}

func (h *Handler) gatewayDecoyPreview(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		response.WriteJSON(w, response.ErrDefault("请求失败"))
		return
	}
	var req struct {
		ID string `json:"id"`
	}
	if err := decodeJSON(r.Body, &req); err != nil || strings.TrimSpace(req.ID) == "" {
		response.WriteJSON(w, response.ErrDefault("参数错误"))
		return
	}
	id := strings.TrimSpace(req.ID)
	for _, b := range builtinDecoyTemplates() {
		if b.ID == id {
			response.WriteJSON(w, response.OK(map[string]interface{}{
				"id":      b.ID,
				"name":    b.Name,
				"builtin": true,
				"html":    builtinDecoyHTML(b.ID),
				"files":   []string{"index.html"},
			}))
			return
		}
	}
	if !decoyIDPattern.MatchString(id) {
		response.WriteJSON(w, response.ErrDefault("未找到指定模板"))
		return
	}
	zipPath := filepath.Join(h.decoyDir(), id, "site.zip")
	rawZip, err := os.ReadFile(zipPath)
	if err != nil {
		response.WriteJSON(w, response.ErrDefault("模板文件不存在"))
		return
	}
	files, err := parseSafeStaticZip(rawZip)
	if err != nil {
		response.WriteJSON(w, response.ErrDefault("解析模板失败: "+err.Error()))
		return
	}
	name := id
	if mb, err := os.ReadFile(filepath.Join(h.decoyDir(), id, "meta.json")); err == nil {
		var m decoyTemplateMeta
		if json.Unmarshal(mb, &m) == nil && m.Name != "" {
			name = m.Name
		}
	}
	fileNames := make([]string, 0, len(files))
	for k := range files {
		fileNames = append(fileNames, k)
	}
	sort.Strings(fileNames)
	html := buildPreviewHTML(files)
	response.WriteJSON(w, response.OK(map[string]interface{}{
		"id":      id,
		"name":    name,
		"builtin": false,
		"html":    html,
		"files":   fileNames,
	}))
}

func parseSafeStaticZip(raw []byte) (map[string][]byte, error) {
	zr, err := zip.NewReader(bytes.NewReader(raw), int64(len(raw)))
	if err != nil {
		return nil, fmt.Errorf("无效的 ZIP 压缩包")
	}
	entries := make(map[string][]byte)
	var totalBytes int64
	for _, f := range zr.File {
		if f.FileInfo().IsDir() {
			continue
		}
		name := filepath.ToSlash(filepath.Clean(strings.TrimPrefix(f.Name, "/")))
		if name == "." || name == "" || strings.HasPrefix(name, "..") || strings.Contains(name, "/../") {
			return nil, fmt.Errorf("压缩包包含非法路径: %s", f.Name)
		}
		if strings.HasPrefix(name, "__MACOSX/") || filepath.Base(name) == ".DS_Store" || strings.HasPrefix(filepath.Base(name), "._") {
			continue
		}
		ext := strings.ToLower(filepath.Ext(name))
		if decoyBlockedExts[ext] {
			return nil, fmt.Errorf("为保障安全，伪装站仅允许纯静态资源，禁止包含 %s 文件", ext)
		}
		if len(entries) >= decoyMaxFiles {
			return nil, fmt.Errorf("压缩包内文件数超过上限 (%d)", decoyMaxFiles)
		}
		rc, err := f.Open()
		if err != nil {
			return nil, err
		}
		b, err := io.ReadAll(io.LimitReader(rc, decoyMaxUnpackedBytes-totalBytes+1))
		_ = rc.Close()
		if err != nil {
			return nil, err
		}
		totalBytes += int64(len(b))
		if totalBytes > decoyMaxUnpackedBytes {
			return nil, fmt.Errorf("解压后总大小超过 15MB 上限")
		}
		entries[name] = b
	}
	if len(entries) == 0 {
		return nil, fmt.Errorf("压缩包内没有可用静态文件")
	}
	// Strip single top-level wrapper folder (e.g., "my-site/index.html" -> "index.html")
	if _, ok := entries["index.html"]; !ok {
		prefix := ""
		singleFolder := true
		for k := range entries {
			slash := strings.IndexByte(k, '/')
			if slash <= 0 {
				singleFolder = false
				break
			}
			p := k[:slash+1]
			if prefix == "" {
				prefix = p
			} else if prefix != p {
				singleFolder = false
				break
			}
		}
		if singleFolder && prefix != "" {
			stripped := make(map[string][]byte, len(entries))
			for k, v := range entries {
				stripped[strings.TrimPrefix(k, prefix)] = v
			}
			entries = stripped
		}
	}
	return entries, nil
}

func packDecoyZip(files map[string][]byte) ([]byte, int64, error) {
	var buf bytes.Buffer
	zw := zip.NewWriter(&buf)
	names := make([]string, 0, len(files))
	for k := range files {
		names = append(names, k)
	}
	sort.Strings(names)
	var total int64
	for _, name := range names {
		w, err := zw.Create(name)
		if err != nil {
			_ = zw.Close()
			return nil, 0, err
		}
		data := files[name]
		if _, err := w.Write(data); err != nil {
			_ = zw.Close()
			return nil, 0, err
		}
		total += int64(len(data))
	}
	if err := zw.Close(); err != nil {
		return nil, 0, err
	}
	return buf.Bytes(), total, nil
}

// buildPreviewHTML inlines local relative CSS, JS, and small images into index.html
// so multi-file ZIP decoys render cleanly inside an authenticated iframe srcDoc.
func buildPreviewHTML(files map[string][]byte) string {
	html := string(files["index.html"])
	normalizeRef := func(ref string) string {
		ref = strings.TrimSpace(ref)
		if strings.HasPrefix(ref, "http://") || strings.HasPrefix(ref, "https://") || strings.HasPrefix(ref, "//") || strings.HasPrefix(ref, "data:") || strings.HasPrefix(ref, "#") {
			return ""
		}
		if i := strings.IndexAny(ref, "?#"); i >= 0 {
			ref = ref[:i]
		}
		ref = strings.TrimPrefix(ref, "./")
		ref = strings.TrimPrefix(ref, "/")
		return filepath.ToSlash(filepath.Clean(ref))
	}
	html = reHTMLStylesheetEl.ReplaceAllStringFunc(html, func(m string) string {
		sub := reHTMLStylesheetEl.FindStringSubmatch(m)
		if len(sub) < 2 {
			return m
		}
		if key := normalizeRef(sub[1]); key != "" {
			if css, ok := files[key]; ok {
				return "<style>\n" + string(css) + "\n</style>"
			}
		}
		return m
	})
	html = reHTMLScriptEl.ReplaceAllStringFunc(html, func(m string) string {
		sub := reHTMLScriptEl.FindStringSubmatch(m)
		if len(sub) < 2 {
			return m
		}
		if key := normalizeRef(sub[1]); key != "" {
			if js, ok := files[key]; ok {
				return "<script>\n" + string(js) + "\n</script>"
			}
		}
		return m
	})
	html = reHTMLAssetRef.ReplaceAllStringFunc(html, func(m string) string {
		sub := reHTMLAssetRef.FindStringSubmatch(m)
		if len(sub) < 3 {
			return m
		}
		attr, ref := sub[1], sub[2]
		key := normalizeRef(ref)
		if key == "" {
			return m
		}
		data, ok := files[key]
		if !ok || len(data) > (512<<10) {
			return m
		}
		ct := mime.TypeByExtension(filepath.Ext(key))
		if ct == "" || strings.HasPrefix(ct, "text/html") {
			return m
		}
		return fmt.Sprintf(`%s="data:%s;base64,%s"`, attr, ct, base64.StdEncoding.EncodeToString(data))
	})
	return html
}
