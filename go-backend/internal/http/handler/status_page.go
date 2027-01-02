package handler

import (
	"context"
	"encoding/json"
	"log"
	"math"
	"net/http"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"go-backend/internal/http/response"
	"go-backend/internal/store/model"
	"go-backend/internal/store/repo"
	"go-backend/internal/ws"
)

// The public status page: anyone may see which servers are up, how
// available they have been, their load and traffic. The payload never
// contains addresses, ports, users, protocols or prices, and it is served
// only while the admin has turned the page on.

const (
	statusPageEnabledKey     = "status_page_enabled"
	statusPageTitleKey       = "status_page_title"
	statusPageHiddenNodesKey = "status_page_hidden_nodes"
	statusPageShowExpiryKey  = "status_page_show_expiry"
	statusPageShowTrafficKey = "status_page_show_traffic"
	// Off by default: the system, architecture, virtualization and CPU model.
	statusPageShowHostKey = "status_page_show_host"
	// Off by default: each server's price and renewal cycle.
	statusPageShowPriceKey = "status_page_show_price"
	// How servers are grouped: "auto" (default: by the admin's groups when
	// any server has one, else by region), "group" or "region".
	statusPageGroupModeKey = "status_page_group_mode"
	// Default card columns on desktop: "4" (default) | "auto" | "2" | "3" | "5" | "6".
	statusPageColumnsKey = "status_page_columns"
	// Custom drag-and-drop card order on the status page (comma-separated node IDs).
	statusPageNodeOrderKey = "status_page_node_order"
	// Optional public announcement banner shown on top of the status page.
	statusPageNoticeKey = "status_page_notice"
	// Optional total monthly-value / asset summary bar on the status page.
	statusPageShowAssetsKey = "status_page_show_assets"

	// uptimeBucketSeconds is the size of a node_uptime bucket; a sample is
	// taken every minute, so a full bucket holds 10 samples.
	uptimeBucketSeconds = 600
	statusPageDays      = 30
	// A node's live figures older than this are not shown.
	statusLiveMaxAge  = 3 * time.Minute
	statusCacheMaxAge = 2 * time.Second
	// In-memory 2s live ring buffer (5 min = 150 points) for instant detail charts.
	statusLiveRingMax = 150
	// Latency shown per node: this many reference points, this many rounds.
	statusPingPoints  = 3
	statusPingSamples = 20
	statusPingWindow  = time.Hour
)

var statusPageConfigKeys = []string{
	"app_name",
	statusPageEnabledKey,
	statusPageTitleKey,
	statusPageHiddenNodesKey,
	statusPageShowExpiryKey,
	statusPageShowTrafficKey,
	statusPageShowHostKey,
	statusPageShowPriceKey,
	statusPageGroupModeKey,
	statusPageColumnsKey,
	statusPageNodeOrderKey,
	statusPageNoticeKey,
	statusPageShowAssetsKey,
}

// statusLiveStore keeps the latest system info each node reported, plus a
// 5-minute 2s ring buffer for live detail charts and a rolling 24h peak speed.
type statusLiveStore struct {
	mu    sync.RWMutex
	nodes map[int64]statusLiveSample
	rings map[int64][]statusLiveSample
	peaks map[int64]statusSpeedPeak
}

type statusSpeedPeak struct {
	up   int64
	upAt time.Time
	dn   int64
	dnAt time.Time
}

type statusLiveSample struct {
	at      time.Time
	cpu     float64
	mem     float64
	disk    float64
	load    [3]float64
	up      int64
	down    int64
	uptime  uint64
	tcp     int64
	udp     int64
	hasInfo bool
	// Capacity; zero when the agent predates reporting it.
	cores               int
	memUsed, memTotal   uint64
	diskUsed, diskTotal uint64
	swapUsed, swapTotal uint64
	procs               int64
}

func newStatusLiveStore() *statusLiveStore {
	return &statusLiveStore{
		nodes: map[int64]statusLiveSample{},
		rings: map[int64][]statusLiveSample{},
		peaks: map[int64]statusSpeedPeak{},
	}
}

func (s *statusLiveStore) set(nodeID int64, v statusLiveSample) {
	if s == nil {
		return
	}
	now := time.Now()
	v.at = now
	v.hasInfo = true
	s.mu.Lock()
	s.nodes[nodeID] = v
	ring := append(s.rings[nodeID], v)
	if len(ring) > statusLiveRingMax {
		ring = ring[len(ring)-statusLiveRingMax:]
	}
	s.rings[nodeID] = ring
	pk := s.peaks[nodeID]
	if pk.upAt.IsZero() || now.Sub(pk.upAt) > 24*time.Hour || v.up >= pk.up {
		pk.up, pk.upAt = v.up, now
	}
	if pk.dnAt.IsZero() || now.Sub(pk.dnAt) > 24*time.Hour || v.down >= pk.dn {
		pk.dn, pk.dnAt = v.down, now
	}
	s.peaks[nodeID] = pk
	s.mu.Unlock()
}

func (s *statusLiveStore) get(nodeID int64) (statusLiveSample, bool) {
	if s == nil {
		return statusLiveSample{}, false
	}
	s.mu.RLock()
	v, ok := s.nodes[nodeID]
	s.mu.RUnlock()
	if !ok || time.Since(v.at) > statusLiveMaxAge {
		return statusLiveSample{}, false
	}
	return v, true
}

func (s *statusLiveStore) ring(nodeID int64) []statusLiveSample {
	if s == nil {
		return nil
	}
	s.mu.RLock()
	src := s.rings[nodeID]
	out := make([]statusLiveSample, len(src))
	copy(out, src)
	s.mu.RUnlock()
	return out
}

func (s *statusLiveStore) peak24h(nodeID int64) (up, dn int64, ok bool) {
	if s == nil {
		return 0, 0, false
	}
	s.mu.RLock()
	pk, exists := s.peaks[nodeID]
	s.mu.RUnlock()
	if !exists || (pk.upAt.IsZero() && pk.dnAt.IsZero()) {
		return 0, 0, false
	}
	return pk.up, pk.dn, true
}

// statusPageCache holds the encoded response everyone gets for a few
// seconds. The page is public, so a flood of requests must cost no more than
// serving a static file: the response is encoded once, and the lock lets one
// request rebuild it while the others wait for that result instead of all
// querying the database.
type statusPageCache struct {
	mu   sync.Mutex
	at   time.Time
	body statusBody
}

// ---------------------------------------------------------------- sampling

func (h *Handler) runNodeUptimeLoop(ctx context.Context) {
	defer h.jobsWG.Done()

	ticker := time.NewTicker(time.Minute)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case now := <-ticker.C:
			h.sampleNodeUptime(now)
		}
	}
}

// sampleNodeUptime records which nodes are online now and drops buckets
// older than the page shows.
func (h *Handler) sampleNodeUptime(now time.Time) {
	nodes, err := h.repo.ListStatusPageNodes()
	if err != nil {
		return
	}
	online := make(map[int64]bool, len(nodes))
	for _, n := range nodes {
		online[n.ID] = n.Status == 1 || (h.wsServer != nil && h.wsServer.IsNodeOnline(n.ID))
	}
	bucket := now.Unix() / uptimeBucketSeconds
	_ = h.repo.RecordNodeUptime(bucket, online)
	if now.Minute()%30 == 0 {
		_ = h.repo.PruneNodeUptime(bucket - (statusPageDays+1)*24*3600/uptimeBucketSeconds)
	}
}

// ---------------------------------------------------------------- payload

type statusPageAvailability struct {
	H24  *float64   `json:"h24"`
	D30  *float64   `json:"d30"`
	Days []*float64 `json:"days"`
	// Down is the minutes down per day (a sample a minute), null = no data.
	Down []*int64 `json:"down"`
}

type statusPageNode struct {
	ID           int64                   `json:"id"`
	Name         string                  `json:"name"`
	Online       bool                    `json:"online"`
	Availability *statusPageAvailability `json:"availability"`
	CPU          *float64                `json:"cpu,omitempty"`
	Mem          *float64                `json:"mem,omitempty"`
	Disk         *float64                `json:"disk,omitempty"`
	Load         *[3]float64             `json:"load,omitempty"`
	SpeedUp      *int64                  `json:"speedUp,omitempty"`
	SpeedDown    *int64                  `json:"speedDown,omitempty"`
	PeakUp24h    *int64                  `json:"peakUp24h,omitempty"`
	PeakDown24h  *int64                  `json:"peakDown24h,omitempty"`
	HasIPv4      bool                    `json:"hasIpv4,omitempty"`
	HasIPv6      bool                    `json:"hasIpv6,omitempty"`
	Uptime       *uint64                 `json:"uptime,omitempty"`
	TCP          *int64                  `json:"tcp,omitempty"`
	UDP          *int64                  `json:"udp,omitempty"`
	// Capacity, from agents that report it: logical CPUs and bytes.
	Cores     int    `json:"cores,omitempty"`
	MemUsed   uint64 `json:"memUsed,omitempty"`
	MemTotal  uint64 `json:"memTotal,omitempty"`
	DiskUsed  uint64 `json:"diskUsed,omitempty"`
	DiskTotal uint64 `json:"diskTotal,omitempty"`
	// From agents of 3.9.0 on.
	Swap      *float64 `json:"swap,omitempty"`
	SwapUsed  uint64   `json:"swapUsed,omitempty"`
	SwapTotal uint64   `json:"swapTotal,omitempty"`
	Procs     *int64   `json:"procs,omitempty"`
	// Only while the admin shows system information; never the kernel.
	OS             string `json:"os,omitempty"`
	Arch           string `json:"arch,omitempty"`
	Virtualization string `json:"virtualization,omitempty"`
	CPUName        string `json:"cpuName,omitempty"`
	// MonthUp / MonthDown are the bytes since the 1st of this month.
	MonthUp   *int64 `json:"monthUp,omitempty"`
	MonthDown *int64 `json:"monthDown,omitempty"`
	Expiry    string `json:"expiry,omitempty"`
	// Region is the node's country, ISO 3166-1 alpha-2 (HK, JP, US …): set by
	// the admin, else detected from its address. Never the address itself.
	Region string `json:"region,omitempty"`
	// Ping is the latency to the node's reference points over the last
	// hour: names the admin gave them only, never their addresses or errors.
	Ping []statusPagePing `json:"ping,omitempty"`
	// Group is the admin's group for the server ("" = none); Note its
	// public note.
	Group string `json:"group,omitempty"`
	Note  string `json:"note,omitempty"`
	// Price per Cycle ("month", "quarter", "year", "<n>m", "<n>y") in
	// Currency, only while the admin shows prices.
	Price    *float64 `json:"price,omitempty"`
	Currency string   `json:"currency,omitempty"`
	Cycle    string   `json:"cycle,omitempty"`
	// Quota is the monthly traffic allowance in bytes and QuotaUsed what
	// counts against it this period, while traffic is shown and a quota is
	// set; PeriodStart (ms) is when the period began.
	Quota       int64 `json:"quota,omitempty"`
	QuotaUsed   int64 `json:"quotaUsed,omitempty"`
	PeriodStart int64 `json:"periodStart,omitempty"`
}

type statusPagePing struct {
	Name string `json:"name"`
	// Ms is the latest round's latency, null when it failed.
	Ms *int64 `json:"ms"`
	// Loss is the average loss over the hour, percent.
	Loss float64 `json:"loss"`
	// Volatility is the normalized P99-P50 jitter index (Komari formula).
	Volatility float64 `json:"volatility,omitempty"`
	// Samples are the hour's rounds, oldest first: latency in ms, -1 failed.
	Samples []int64 `json:"samples"`
	// Route is the line the point's return route takes (CN2 GIA, 9929, ...),
	// from the daily trace; RouteV6 the IPv6 one on a dual-stack node when
	// it differs. Line names only, never the hops.
	Route   string `json:"route,omitempty"`
	RouteV6 string `json:"routeV6,omitempty"`
}

type statusPageTotals struct {
	Nodes     int   `json:"nodes"`
	Online    int   `json:"online"`
	SpeedUp   int64 `json:"speedUp"`
	SpeedDown int64 `json:"speedDown"`
	MonthUp   int64 `json:"monthUp"`
	MonthDown int64 `json:"monthDown"`
	// D30 is the average 30-day availability of the nodes with data.
	D30 *float64 `json:"d30"`
}

type statusPagePayload struct {
	Title       string   `json:"title"`
	Timezone    string   `json:"timezone"`
	GeneratedAt int64    `json:"generatedAt"`
	Days        []string `json:"days"`
	ShowTraffic bool     `json:"showTraffic"`
	// GroupBy is how the page groups servers: "group" (the admin's groups)
	// or "region".
	GroupBy string `json:"groupBy"`
	// Columns is the admin's default desktop card columns ("auto" | "2".."6").
	Columns    string           `json:"columns,omitempty"`
	Notice     string           `json:"notice,omitempty"`
	ShowAssets bool             `json:"showAssets,omitempty"`
	Nodes      []statusPageNode `json:"nodes"`
	Totals     statusPageTotals `json:"totals"`
}

// publicStatus serves the status page's data, without a login.
func (h *Handler) publicStatus(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		w.Header().Set("Allow", "GET, HEAD")
		response.WriteJSON(w, response.ErrDefault("请求失败"))
		return
	}
	body, err := h.statusPageBody(time.Now())
	if err != nil {
		response.WriteJSON(w, response.Err(-2, "状态数据暂时不可用"))
		return
	}
	writeStatusBody(w, r, body, int(statusCacheMaxAge/time.Second))
}

// statusPageResponse returns the encoded (uncompressed) response.
func (h *Handler) statusPageResponse(now time.Time) ([]byte, error) {
	b, err := h.statusPageBody(now)
	return b.raw, err
}

// statusPageBody returns the encoded response, rebuilt (and compressed) at
// most once per statusCacheMaxAge however many requests arrive. While the
// page is off the response says so and holds no data.
func (h *Handler) statusPageBody(now time.Time) (statusBody, error) {
	c := h.statusCache
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.body.raw != nil && now.Sub(c.at) >= 0 && now.Sub(c.at) < statusCacheMaxAge {
		return c.body, nil
	}
	cfg, err := h.repo.GetConfigsByNames(statusPageConfigKeys)
	if err != nil {
		return statusBody{}, err
	}
	var payload response.R
	if strings.TrimSpace(cfg[statusPageEnabledKey]) != "true" {
		payload = response.Err(404, "状态页未开启")
	} else {
		page, err := h.buildStatusPage(cfg, now)
		if err != nil {
			return statusBody{}, err
		}
		payload = response.OK(page)
	}
	raw, err := json.Marshal(payload)
	if err != nil {
		return statusBody{}, err
	}
	c.body, c.at = newStatusBody(raw), now
	return c.body, nil
}

func (h *Handler) buildStatusPage(cfg map[string]string, now time.Time) (*statusPagePayload, error) {
	loc := time.Local
	title := strings.TrimSpace(cfg[statusPageTitleKey])
	if title == "" {
		title = strings.TrimSpace(cfg["app_name"])
	}
	showTraffic := strings.TrimSpace(cfg[statusPageShowTrafficKey]) != "false"
	showExpiry := strings.TrimSpace(cfg[statusPageShowExpiryKey]) == "true"
	showHost := strings.TrimSpace(cfg[statusPageShowHostKey]) == "true"
	showPrice := strings.TrimSpace(cfg[statusPageShowPriceKey]) == "true"
	hidden := parseStatusHiddenNodes(cfg[statusPageHiddenNodesKey])

	out := &statusPagePayload{
		Title:       title,
		Timezone:    statusZoneLabel(now.In(loc)),
		GeneratedAt: now.UnixMilli(),
		ShowTraffic: showTraffic,
		Columns:     normalizeStatusColumns(cfg[statusPageColumnsKey]),
		Notice:      strings.TrimSpace(cfg[statusPageNoticeKey]),
		ShowAssets:  strings.TrimSpace(cfg[statusPageShowAssetsKey]) == "true",
		Nodes:       []statusPageNode{},
	}
	local := now.In(loc)
	for i := statusPageDays - 1; i >= 0; i-- {
		out.Days = append(out.Days, local.AddDate(0, 0, -i).Format("2006-01-02"))
	}

	nodes, err := h.repo.ListStatusPageNodes()
	if err != nil {
		return nil, err
	}
	shown := make([]model.Node, 0, len(nodes))
	for _, n := range nodes {
		if !hidden[n.ID] {
			shown = append(shown, n)
		}
	}
	if orderSpec := strings.TrimSpace(cfg[statusPageNodeOrderKey]); orderSpec != "" {
		orderRank := make(map[int64]int)
		for idx, part := range strings.Split(orderSpec, ",") {
			if id, perr := strconv.ParseInt(strings.TrimSpace(part), 10, 64); perr == nil && id > 0 {
				if _, exists := orderRank[id]; !exists {
					orderRank[id] = idx
				}
			}
		}
		if len(orderRank) > 0 {
			sort.SliceStable(shown, func(i, j int) bool {
				ri, oki := orderRank[shown[i].ID]
				rj, okj := orderRank[shown[j].ID]
				if oki && okj {
					return ri < rj
				}
				return oki && !okj
			})
		}
	}

	uptime, err := h.repo.NodeUptimeSince(now.Unix()/uptimeBucketSeconds - int64(statusPageDays*24*3600/uptimeBucketSeconds))
	if err != nil {
		return nil, err
	}
	avail := computeStatusAvailability(uptime, out.Days, now, loc)

	// Each server's traffic since its own reset day, corrected by the admin.
	var month map[int64]nodeTraffic
	if showTraffic {
		if month, err = h.periodTraffic(shown, local); err != nil {
			return nil, err
		}
	}
	out.GroupBy = statusGroupBy(cfg[statusPageGroupModeKey], shown)

	samples, err := h.repo.ListLatencySamplesSince(now.Add(-statusPingWindow).UnixMilli())
	if err != nil {
		return nil, err
	}
	byNode := map[int64][]model.NodeLatencySample{}
	for _, row := range samples {
		byNode[row.NodeID] = append(byNode[row.NodeID], row)
	}

	var d30Sum float64
	var d30N int
	for i, n := range shown {
		// The position, not the database id: nothing on the page needs it.
		isOnline := n.Status == 1 || (h.wsServer != nil && h.wsServer.IsNodeOnline(n.ID))
		v := statusPageNode{ID: int64(i + 1), Name: n.Name, Online: isOnline, Availability: avail[n.ID]}
		if v.Availability == nil {
			v.Availability = emptyStatusAvailability(len(out.Days))
		}
		if v.Online {
			out.Totals.Online++
			if s, ok := h.statusLive.get(n.ID); ok {
				cpu, mem, disk, load := s.cpu, s.mem, s.disk, s.load
				v.CPU, v.Mem, v.Disk, v.Load = &cpu, &mem, &disk, &load
				up, down, upt, tcp, udp := s.up, s.down, s.uptime, s.tcp, s.udp
				v.Uptime, v.TCP, v.UDP = &upt, &tcp, &udp
				v.Cores = s.cores
				if s.memTotal > 0 {
					v.MemUsed, v.MemTotal = s.memUsed, s.memTotal
				}
				if s.diskTotal > 0 {
					v.DiskUsed, v.DiskTotal = s.diskUsed, s.diskTotal
				}
				if s.swapTotal > 0 {
					swap := swapUsage(s.swapUsed, s.swapTotal)
					v.Swap, v.SwapUsed, v.SwapTotal = &swap, s.swapUsed, s.swapTotal
				}
				if s.procs > 0 {
					procs := s.procs
					v.Procs = &procs
				}
				if showTraffic {
					v.SpeedUp, v.SpeedDown = &up, &down
					out.Totals.SpeedUp += up
					out.Totals.SpeedDown += down
					if pUp, pDn, ok := h.statusLive.peak24h(n.ID); ok {
						v.PeakUp24h, v.PeakDown24h = &pUp, &pDn
					}
				}
			}
		}
		v.HasIPv4 = strings.TrimSpace(n.ServerIPV4.String) != "" || (strings.TrimSpace(n.ServerIP) != "" && !strings.Contains(n.ServerIP, ":"))
		v.HasIPv6 = strings.TrimSpace(n.ServerIPV6.String) != "" || strings.Contains(n.ServerIP, ":")
		if showTraffic {
			t := month[n.ID]
			up, down := t.Up, t.Down
			v.MonthUp, v.MonthDown = &up, &down
			out.Totals.MonthUp += up
			out.Totals.MonthDown += down
			if n.TrafficQuotaGB > 0 {
				v.Quota = n.TrafficQuotaGB << 30
				v.QuotaUsed = model.TrafficUsed(n.TrafficCalc, up, down)
				v.PeriodStart = t.Start.UnixMilli()
			}
		}
		v.Group, v.Note = n.GroupName, n.PublicNote
		if showPrice && n.Price > 0 {
			price := n.Price
			v.Price, v.Currency, v.Cycle = &price, firstNonEmpty(n.Currency, "CNY"), n.RenewalCycle.String
		}
		if v.Availability.D30 != nil {
			d30Sum += *v.Availability.D30
			d30N++
		}
		v.Ping = statusPingRows(byNode[n.ID], h.statusPinnedPoints(n.ID))
		if r, ok := h.nodeRoutes.get(n.ID); ok {
			statusPingRoutes(v.Ping, r)
		}
		if showHost {
			v.OS, v.Arch, v.Virtualization, v.CPUName = n.HostOS, n.HostArch, n.HostVirtualization, n.HostCPUName
		}
		if showExpiry && n.ExpiryTime.Valid && n.ExpiryTime.Int64 > 0 {
			v.Expiry = time.UnixMilli(n.ExpiryTime.Int64).In(loc).Format("2006-01-02")
		}
		v.Region = n.EffectiveRegion()
		out.Nodes = append(out.Nodes, v)
	}
	out.Totals.Nodes = len(out.Nodes)
	if d30N > 0 {
		avg := d30Sum / float64(d30N)
		out.Totals.D30 = &avg
	}
	return out, nil
}

// statusGroupBy resolves the grouping mode: "auto" groups by the admin's
// groups when any shown server has one, else by region.
func statusGroupBy(mode string, nodes []model.Node) string {
	switch strings.TrimSpace(mode) {
	case "group", "region":
		return strings.TrimSpace(mode)
	}
	for _, n := range nodes {
		if n.GroupName != "" {
			return "group"
		}
	}
	return "region"
}

// statusZoneLabel names the panel's time zone for visitors: the IANA name
// when the process has one (TZ=Asia/Shanghai), else the UTC offset.
func statusZoneLabel(t time.Time) string {
	if name := t.Location().String(); name != "" && name != "Local" {
		return name
	}
	return "UTC" + t.Format("-07:00")
}

func parseStatusHiddenNodes(raw string) map[int64]bool {
	out := map[int64]bool{}
	for _, part := range strings.Split(raw, ",") {
		if id, err := strconv.ParseInt(strings.TrimSpace(part), 10, 64); err == nil && id > 0 {
			out[id] = true
		}
	}
	return out
}

func emptyStatusAvailability(days int) *statusPageAvailability {
	return &statusPageAvailability{Days: make([]*float64, days), Down: make([]*int64, days)}
}

// computeStatusAvailability turns uptime buckets into 24-hour, 30-day and
// per-day availability per node; days are local dates, oldest first.
func computeStatusAvailability(rows []model.NodeUptime, days []string, now time.Time, loc *time.Location) map[int64]*statusPageAvailability {
	type acc struct{ n, up int64 }
	add := func(m map[int64]*acc, id int64, n, up int) {
		a := m[id]
		if a == nil {
			a = &acc{}
			m[id] = a
		}
		a.n += int64(n)
		a.up += int64(up)
	}
	dayIndex := make(map[string]int, len(days))
	for i, d := range days {
		dayIndex[d] = i
	}
	cut24 := now.Unix()/uptimeBucketSeconds - 24*3600/uptimeBucketSeconds
	h24 := map[int64]*acc{}
	d30 := map[int64]*acc{}
	perDay := map[int64][]acc{}
	for _, row := range rows {
		if row.Samples <= 0 {
			continue
		}
		i, ok := dayIndex[time.Unix(row.Bucket*uptimeBucketSeconds, 0).In(loc).Format("2006-01-02")]
		if !ok {
			continue
		}
		add(d30, row.NodeID, row.Samples, row.Up)
		if row.Bucket > cut24 {
			add(h24, row.NodeID, row.Samples, row.Up)
		}
		if perDay[row.NodeID] == nil {
			perDay[row.NodeID] = make([]acc, len(days))
		}
		perDay[row.NodeID][i].n += int64(row.Samples)
		perDay[row.NodeID][i].up += int64(row.Up)
	}
	pct := func(a *acc) *float64 {
		if a == nil || a.n == 0 {
			return nil
		}
		v := float64(a.up) * 100 / float64(a.n)
		return &v
	}
	out := make(map[int64]*statusPageAvailability, len(d30))
	for id := range d30 {
		av := emptyStatusAvailability(len(days))
		av.H24 = pct(h24[id])
		av.D30 = pct(d30[id])
		for i := range days {
			a := perDay[id][i]
			if a.n == 0 {
				continue
			}
			av.Days[i] = pct(&a)
			down := a.n - a.up
			av.Down[i] = &down
		}
		out[id] = av
	}
	return out
}

// statusPinnedPoints names the reference points the node pins in its latest
// round, in their order; nil when none are pinned.
func (h *Handler) statusPinnedPoints(nodeID int64) []string {
	if h.nodeLatency == nil {
		return nil
	}
	p, ok := h.nodeLatency.get(nodeID)
	if !ok {
		return nil
	}
	var names []string
	for _, pt := range p.Points {
		if pt.Pinned && pt.Name != "" {
			names = append(names, pt.Name)
		}
	}
	return names
}

// statusPingRows summarizes a node's latency samples (oldest first) for the
// page: the pinned points, else the points in name order, at most
// statusPingPoints of them.
func statusPingRows(rows []model.NodeLatencySample, pinned []string) []statusPagePing {
	if len(rows) == 0 {
		return nil
	}
	byPoint := map[string][]model.NodeLatencySample{}
	for _, row := range rows {
		byPoint[row.Point] = append(byPoint[row.Point], row)
	}
	var names []string
	for _, name := range pinned {
		if len(byPoint[name]) > 0 {
			names = append(names, name)
		}
	}
	if len(names) == 0 {
		for name := range byPoint {
			names = append(names, name)
		}
		sort.Strings(names)
	}
	if len(names) > statusPingPoints {
		names = names[:statusPingPoints]
	}
	out := make([]statusPagePing, 0, len(names))
	for _, name := range names {
		full := byPoint[name]
		// Compute loss and volatility over the FULL 1-hour window so the overview
		// card matches the detail page's 1h summary 100%; cap sparkline points only.
		var loss float64
		validMs := make([]float64, 0, len(full))
		for _, s := range full {
			if s.OK == 1 {
				validMs = append(validMs, float64(s.LatencyMs))
			}
			loss += s.LossPct
		}
		spark := full
		if len(spark) > statusPingSamples {
			spark = spark[len(spark)-statusPingSamples:]
		}
		row := statusPagePing{Name: name, Samples: make([]int64, 0, len(spark))}
		for _, s := range spark {
			ms := int64(-1)
			if s.OK == 1 {
				ms = s.LatencyMs
			}
			row.Samples = append(row.Samples, ms)
		}
		row.Loss = round2(loss / float64(len(full)))
		if len(validMs) >= 2 {
			_, _, _, _, p50, p99, vol := summarizeLatencySlice(validMs)
			_, _ = p50, p99
			row.Volatility = vol
		}
		if last := full[len(full)-1]; last.OK == 1 {
			ms := last.LatencyMs
			row.Ms = &ms
		}
		out = append(out, row)
	}
	return out
}

func normalizeStatusColumns(raw string) string {
	switch strings.TrimSpace(raw) {
	case "auto", "2", "3", "4", "5", "6":
		return strings.TrimSpace(raw)
	default:
		return "4"
	}
}

// summarizeLatencySlice computes min, max, avg, latest, p50, p99, and
// Komari-compatible normalized volatility = (p99 - p50) / max(min(p50, 50), 10).
func summarizeLatencySlice(vals []float64) (minV, maxV, avgV, latestV, p50, p99, volatility float64) {
	if len(vals) == 0 {
		return 0, 0, 0, 0, 0, 0, 0
	}
	latestV = vals[len(vals)-1]
	sorted := make([]float64, len(vals))
	copy(sorted, vals)
	sort.Float64s(sorted)
	minV = sorted[0]
	maxV = sorted[len(sorted)-1]
	var sum float64
	for _, v := range sorted {
		sum += v
	}
	avgV = sum / float64(len(sorted))
	quantile := func(q float64) float64 {
		if len(sorted) == 1 {
			return sorted[0]
		}
		idx := q * float64(len(sorted)-1)
		lo := int(math.Floor(idx))
		hi := int(math.Ceil(idx))
		if lo == hi {
			return sorted[lo]
		}
		return sorted[lo] + (sorted[hi]-sorted[lo])*(idx-float64(lo))
	}
	p50 = quantile(0.50)
	p99 = quantile(0.99)
	if p50 >= 0 && p99 >= p50 {
		base := p50
		if base > 50 {
			base = 50
		}
		if base < 10 {
			base = 10
		}
		volatility = math.Round(((p99-p50)/base)*100) / 100
	}
	return minV, maxV, avgV, latestV, p50, p99, volatility
}

// statusPingRoutes adds each point's return route line, by point name.
func statusPingRoutes(rows []statusPagePing, r nodeRoute) {
	byName := make(map[string]routePoint, len(r.Points))
	for _, rp := range r.Points {
		byName[rp.Name] = rp
	}
	for i := range rows {
		rp, ok := byName[rows[i].Name]
		if !ok || rp.Error != "" {
			continue
		}
		rows[i].Route = rp.Route
		if rp.IPv6 != nil && rp.IPv6.Error == "" && rp.IPv6.Route != rp.Route {
			rows[i].RouteV6 = rp.IPv6.Route
		}
	}
}

// swapUsage is the share of swap in use, 0 without swap.
func swapUsage(used, total uint64) float64 {
	if total == 0 {
		return 0
	}
	return float64(used) / float64(total) * 100
}

// storeNodeHostFacts keeps what a node's agent says about its machine.
func (h *Handler) storeNodeHostFacts(nodeID int64, f *ws.HostFacts) {
	err := h.repo.SetNodeHostFacts(nodeID, repo.NodeHostFacts{
		OS: truncateRunes(f.OS, 200), Kernel: truncateRunes(f.Kernel, 200), Arch: truncateRunes(f.Arch, 50),
		CPUName: truncateRunes(f.CPUName, 200), Virtualization: truncateRunes(f.Virtualization, 50),
	})
	if err != nil {
		log.Printf("store host facts of node %d: %v", nodeID, err)
	}
}
