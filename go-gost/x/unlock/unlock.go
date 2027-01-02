package unlock

import (
	"context"
	"io"
	"net/http"
	"regexp"
	"strings"
	"sync"
	"time"
)

// Item describes one streaming or AI service unlock check performed locally on the VPS.
type Item struct {
	Service string `json:"service"` // OpenAI | Claude | Gemini | Netflix | TikTok | YouTube
	Status  string `json:"status"`  // unlocked | partial | blocked | error
	Region  string `json:"region,omitempty"`
	Detail  string `json:"detail,omitempty"`
	Tag     string `json:"tag,omitempty"` // Short tag suggested for node tagging
}

// Report aggregates all unlock checks for a VPS.
type Report struct {
	CheckedAt int64    `json:"checkedAt"`
	Items     []Item   `json:"items"`
	Tags      []string `json:"tags"`
}

const probeUA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"

// Probe concurrently checks AI & streaming service availability from the host VPS.
func Probe(ctx context.Context) *Report {
	client := &http.Client{
		Timeout: 8 * time.Second,
		CheckRedirect: func(req *http.Request, via []*http.Request) error {
			if len(via) >= 5 {
				return http.ErrUseLastResponse
			}
			return nil
		},
	}

	checks := []func(context.Context, *http.Client) Item{
		checkOpenAI,
		checkClaude,
		checkGemini,
		checkNetflix,
		checkTikTok,
		checkYouTube,
	}

	results := make([]Item, len(checks))
	var wg sync.WaitGroup
	for i, fn := range checks {
		wg.Add(1)
		go func(idx int, f func(context.Context, *http.Client) Item) {
			defer wg.Done()
			results[idx] = f(ctx, client)
		}(i, fn)
	}
	wg.Wait()

	var tags []string
	for _, it := range results {
		if it.Tag != "" {
			tags = append(tags, it.Tag)
		}
	}
	return &Report{
		CheckedAt: time.Now().UnixMilli(),
		Items:     results,
		Tags:      tags,
	}
}

func doGet(ctx context.Context, client *http.Client, url string) (int, string, http.Header, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return 0, "", nil, err
	}
	req.Header.Set("User-Agent", probeUA)
	req.Header.Set("Accept-Language", "en-US,en;q=0.9")
	resp, err := client.Do(req)
	if err != nil {
		return 0, "", nil, err
	}
	defer resp.Body.Close()
	body, _ := io.ReadAll(io.LimitReader(resp.Body, 256*1024))
	return resp.StatusCode, string(body), resp.Header, nil
}

func parseCFTraceLoc(body string) string {
	for _, line := range strings.Split(body, "\n") {
		if strings.HasPrefix(line, "loc=") {
			return strings.TrimSpace(strings.TrimPrefix(line, "loc="))
		}
	}
	return ""
}

func checkOpenAI(ctx context.Context, client *http.Client) Item {
	code, body, _, err := doGet(ctx, client, "https://chatgpt.com/cdn-cgi/trace")
	if err != nil {
		return Item{Service: "OpenAI", Status: "error", Detail: err.Error()}
	}
	loc := parseCFTraceLoc(body)
	blockedLocs := map[string]bool{"CN": true, "HK": true, "MO": true, "RU": true, "BY": true, "IR": true, "KP": true}
	if code == 403 || blockedLocs[loc] {
		return Item{Service: "OpenAI", Status: "blocked", Region: loc, Detail: "不支持地区或风控拦截"}
	}
	tag := "OpenAI"
	if loc != "" {
		tag = "OpenAI-" + loc
	}
	return Item{Service: "OpenAI", Status: "unlocked", Region: loc, Detail: "ChatGPT / API 可用", Tag: tag}
}

func checkClaude(ctx context.Context, client *http.Client) Item {
	code, body, _, err := doGet(ctx, client, "https://claude.ai/cdn-cgi/trace")
	if err != nil {
		return Item{Service: "Claude", Status: "error", Detail: err.Error()}
	}
	loc := parseCFTraceLoc(body)
	blockedLocs := map[string]bool{"CN": true, "HK": true, "MO": true, "RU": true, "BY": true, "IR": true, "KP": true}
	if code == 403 || blockedLocs[loc] {
		return Item{Service: "Claude", Status: "blocked", Region: loc, Detail: "不支持地区或风控拦截"}
	}
	return Item{Service: "Claude", Status: "unlocked", Region: loc, Detail: "Claude 可用", Tag: "Claude"}
}

func checkGemini(ctx context.Context, client *http.Client) Item {
	code, body, _, err := doGet(ctx, client, "https://gemini.google.com/")
	if err != nil {
		return Item{Service: "Gemini", Status: "error", Detail: err.Error()}
	}
	if code == 200 && !strings.Contains(body, "Gemini isn’t currently supported in your country") &&
		!strings.Contains(body, "not currently supported in your country") {
		return Item{Service: "Gemini", Status: "unlocked", Detail: "Gemini 网页可用", Tag: "Gemini"}
	}
	return Item{Service: "Gemini", Status: "blocked", Detail: "当前地区不支持"}
}

func checkNetflix(ctx context.Context, client *http.Client) Item {
	// Title 80018499 is a Netflix Original; 70143836 (Breaking Bad) tests full non-original unlock
	codeFull, _, _, err := doGet(ctx, client, "https://www.netflix.com/title/70143836")
	if err != nil {
		return Item{Service: "Netflix", Status: "error", Detail: err.Error()}
	}
	if codeFull == 200 {
		return Item{Service: "Netflix", Status: "unlocked", Detail: "完整解锁（含非自制剧）", Tag: "NF-Full"}
	}
	codeOrig, _, _, err2 := doGet(ctx, client, "https://www.netflix.com/title/80018499")
	if err2 == nil && codeOrig == 200 {
		return Item{Service: "Netflix", Status: "partial", Detail: "仅解锁自制剧", Tag: "NF-Orig"}
	}
	return Item{Service: "Netflix", Status: "blocked", Detail: "未解锁"}
}

var tiktokRegionRe = regexp.MustCompile(`"region"\s*:\s*"([A-Z]{2})"`)

func checkTikTok(ctx context.Context, client *http.Client) Item {
	code, body, _, err := doGet(ctx, client, "https://www.tiktok.com/")
	if err != nil {
		return Item{Service: "TikTok", Status: "error", Detail: err.Error()}
	}
	if code == 403 || code == 451 {
		return Item{Service: "TikTok", Status: "blocked", Detail: "IP 被拦截"}
	}
	if m := tiktokRegionRe.FindStringSubmatch(body); len(m) == 2 {
		reg := m[1]
		if reg == "CN" || reg == "HK" {
			return Item{Service: "TikTok", Status: "blocked", Region: reg, Detail: "不可用地区"}
		}
		return Item{Service: "TikTok", Status: "unlocked", Region: reg, Detail: "TikTok 地区: " + reg, Tag: "TK-" + reg}
	}
	if code == 200 {
		return Item{Service: "TikTok", Status: "unlocked", Detail: "TikTok 可访问", Tag: "TikTok"}
	}
	return Item{Service: "TikTok", Status: "blocked", Detail: "不可用"}
}

var ytCountryRe = regexp.MustCompile(`"countryCode"\s*:\s*"([A-Z]{2})"`)

func checkYouTube(ctx context.Context, client *http.Client) Item {
	code, body, _, err := doGet(ctx, client, "https://www.youtube.com/premium")
	if err != nil {
		return Item{Service: "YouTube", Status: "error", Detail: err.Error()}
	}
	reg := ""
	if m := ytCountryRe.FindStringSubmatch(body); len(m) == 2 {
		reg = m[1]
	}
	if code == 200 && !strings.Contains(body, "YouTube Premium is not available in your country") {
		tag := "YT"
		if reg != "" {
			tag = "YT-" + reg
		}
		return Item{Service: "YouTube", Status: "unlocked", Region: reg, Detail: "YouTube Premium 可用", Tag: tag}
	}
	return Item{Service: "YouTube", Status: "partial", Region: reg, Detail: "Premium 受限"}
}
