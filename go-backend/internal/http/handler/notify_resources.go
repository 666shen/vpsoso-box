package handler

import (
	"fmt"
	"strconv"
	"strings"
	"sync"
	"time"

	"go-backend/internal/store/model"
	"go-backend/internal/ws"
)

const (
	notifyEventResourceHigh = "resource_high"

	notifyConfigCPUPct     = "notify_cpu_pct"
	notifyConfigMemPct     = "notify_mem_pct"
	notifyConfigTrafficPct = "notify_traffic_pct"

	defaultCPUAlertPct     = 90.0
	defaultMemAlertPct     = 90.0
	defaultTrafficAlertPct = 90.0

	resourceCheckMinInterval = 30 * time.Second
	resourceAlertStreak      = 3
	resourceAlertCooldown    = 30 * time.Minute
)

type resourceAlertState struct {
	mu          sync.Mutex
	lastChecked map[int64]time.Time
	streak      map[string]int
	alerted     map[string]bool
	lastAlertAt map[string]time.Time
}

func newResourceAlertState() *resourceAlertState {
	return &resourceAlertState{
		lastChecked: make(map[int64]time.Time),
		streak:      make(map[string]int),
		alerted:     make(map[string]bool),
		lastAlertAt: make(map[string]time.Time),
	}
}

func parsePercentThreshold(raw string, fallback float64) float64 {
	s := strings.TrimSpace(raw)
	if s == "" {
		return fallback
	}
	v, err := strconv.ParseFloat(s, 64)
	if err != nil {
		return fallback
	}
	if v <= 0 {
		return 0 // explicitly disabled
	}
	if v > 100 {
		return 100
	}
	return v
}

func (h *Handler) resourceThresholds() (cpuPct, memPct, trafficPct float64) {
	cfg, err := h.repo.GetConfigsByNames([]string{notifyConfigCPUPct, notifyConfigMemPct, notifyConfigTrafficPct})
	if err != nil {
		return defaultCPUAlertPct, defaultMemAlertPct, defaultTrafficAlertPct
	}
	return parsePercentThreshold(cfg[notifyConfigCPUPct], defaultCPUAlertPct),
		parsePercentThreshold(cfg[notifyConfigMemPct], defaultMemAlertPct),
		parsePercentThreshold(cfg[notifyConfigTrafficPct], defaultTrafficAlertPct)
}

// checkNodeResources evaluates CPU, memory, and monthly traffic thresholds for
// a node at most once per resourceCheckMinInterval, firing sustained alerts
// with cooldown and recovery notices.
func (h *Handler) checkNodeResources(nodeID int64, info ws.SystemInfo) {
	if h == nil || h.notifier == nil || h.resourceAlerts == nil {
		return
	}
	now := time.Now()
	st := h.resourceAlerts
	st.mu.Lock()
	if prev, ok := st.lastChecked[nodeID]; ok && now.Sub(prev) < resourceCheckMinInterval {
		st.mu.Unlock()
		return
	}
	st.lastChecked[nodeID] = now
	st.mu.Unlock()

	settings, app, enabled := h.notifyConfigForNode(nodeID, notifyEventResourceHigh)
	if !enabled {
		return
	}

	cpuLimit, memLimit, trafficLimitPct := h.resourceThresholds()
	nodeName := h.nodeLabel(nodeID)

	evalUsage := func(kind, label string, current, limit float64) {
		if limit <= 0 {
			return
		}
		key := fmt.Sprintf("%d:%s", nodeID, kind)
		st.mu.Lock()
		defer st.mu.Unlock()
		if current >= limit {
			st.streak[key]++
			if st.streak[key] >= resourceAlertStreak {
				lastAt := st.lastAlertAt[key]
				if !st.alerted[key] || now.Sub(lastAt) >= resourceAlertCooldown {
					st.alerted[key] = true
					st.lastAlertAt[key] = now
					go h.sendNotify(settings, app, notifyEventResourceHigh,
						fmt.Sprintf("服务器%s告警", label),
						fmt.Sprintf("服务器：%s\n当前 %s：%.1f%%（已超过阈值 %.0f%%）", nodeName, label, current, limit))
				}
			}
			return
		}
		delete(st.streak, key)
		// Hysteresis of 10% prevents flapping recovery spam around the threshold.
		if st.alerted[key] && current <= limit-10 {
			delete(st.alerted, key)
			delete(st.lastAlertAt, key)
			go h.sendNotify(settings, app, notifyEventResourceHigh,
				fmt.Sprintf("服务器%s恢复正常", label),
				fmt.Sprintf("服务器：%s\n当前 %s：%.1f%%（阈值 %.0f%%）", nodeName, label, current, limit))
		}
	}

	evalUsage("cpu", "CPU 负载", info.CPUUsage, cpuLimit)
	evalUsage("mem", "内存占用", info.MemoryUsage, memLimit)

	if trafficLimitPct > 0 {
		node, err := h.repo.GetNodeByID(nodeID)
		if err == nil && node != nil && node.TrafficQuotaGB > 0 {
			totals, terr := h.periodTraffic([]model.Node{*node}, now)
			if terr == nil {
				tot := totals[nodeID]
				usedBytes := model.TrafficUsed(node.TrafficCalc, tot.Up, tot.Down)
				limitBytes := float64(node.TrafficQuotaGB) * 1024 * 1024 * 1024
				if limitBytes > 0 {
					usedPct := float64(usedBytes) * 100 / limitBytes
					if usedPct >= trafficLimitPct {
						monthKey := fmt.Sprintf("nodeflow:%d:%s", nodeID, now.Format("2006-01"))
						if h.notifier.alertOnce(monthKey) {
							go h.sendNotify(settings, app, notifyEventResourceHigh,
								"服务器月流量配额告警",
								fmt.Sprintf("服务器：%s\n本月已用 %s / %d GB（%.1f%%，阈值 %.0f%%）",
									nodeName, formatBytes(usedBytes), node.TrafficQuotaGB, usedPct, trafficLimitPct))
						}
					}
				}
			}
		}
	}
}
