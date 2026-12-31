package repo

import (
	"errors"
	"go-backend/internal/store/model"
	"path/filepath"
	"testing"
)

func TestNodeTrafficBatchAcknowledgementIsIdempotent(t *testing.T) {
	r, err := Open(filepath.Join(t.TempDir(), "batch.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer r.Close()
	initial := []*model.NodeMetric{{NodeID: 7, Timestamp: 1000, NetInBytes: 100, Uptime: 10}}
	batch := []*model.NodeMetric{{NodeID: 7, Timestamp: 2000, NetInBytes: 200, Uptime: 11}}
	if err := r.SaveNodeMetricBatch("stream", 1, initial); err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 3; i++ {
		if err := r.SaveNodeMetricBatch("stream", 2, batch); err != nil {
			t.Fatal(err)
		}
	}
	totals, err := r.NodeTrafficSince(0)
	if err != nil {
		t.Fatal(err)
	}
	if totals[7][0] != 100 {
		t.Fatalf("duplicate commit: %v", totals)
	}
	var count int64
	if err := r.DB().Model(&model.NodeMetric{}).Count(&count).Error; err != nil {
		t.Fatal(err)
	}
	if count != 2 {
		t.Fatalf("duplicate raw metrics: %d", count)
	}
	batch[0].NetInBytes++
	if err := r.SaveNodeMetricBatch("stream", 2, batch); !errors.Is(err, ErrTrafficSequence) {
		t.Fatalf("reused identity accepted: %v", err)
	}
	if err := r.SaveNodeMetricBatch("stream", 4, batch); !errors.Is(err, ErrTrafficSequence) {
		t.Fatalf("sequence gap accepted: %v", err)
	}
}

func TestNodeTrafficUpgradeUsesLastSavedRawSample(t *testing.T) {
	r, err := Open(filepath.Join(t.TempDir(), "upgrade.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer r.Close()
	old := []*model.NodeMetric{{NodeID: 1, Timestamp: 1000, Uptime: 10, NetInBytes: 1000}}
	if err := r.InsertNodeMetricBatch(old); err != nil {
		t.Fatal(err)
	}
	next := []*model.NodeMetric{{NodeID: 1, Timestamp: 2000, Uptime: 11, NetInBytes: 1200}}
	if err := r.SaveNodeMetricBatch("after-upgrade", 1, next); err != nil {
		t.Fatal(err)
	}
	totals, err := r.NodeTrafficSince(0)
	if err != nil {
		t.Fatal(err)
	}
	if totals[1][0] != 200 {
		t.Fatalf("upgrade lost the saved baseline: %v", totals)
	}
}

// A counter that drops while the node stays up (a container's interface
// went away) adds nothing; a reboot counts what was sent since boot.
func TestNodeTrafficCounterDropsAndReboots(t *testing.T) {
	r, err := Open(filepath.Join(t.TempDir(), "drops.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer r.Close()
	const day = int64(86400)
	up := 239 * day // seconds the node has been up at the first sample
	t0 := int64(1_800_000_000_000)
	sample := func(sec, uptime, in, out int64) *model.NodeMetric {
		return &model.NodeMetric{NodeID: 3, Timestamp: t0 + sec*1000, Uptime: uptime, NetInBytes: in, NetOutBytes: out}
	}
	const tb = int64(1) << 40
	steps := [][]*model.NodeMetric{
		{sample(0, up, 10*tb, 20*tb)},
		// +1000 / +2000 bytes.
		{sample(60, up+60, 10*tb+1000, 20*tb+2000)},
		// A veth with 1 TB went away: the sum drops, the node is still up.
		{sample(120, up+120, 9*tb+1500, 19*tb+2500)},
		// +500 / +500 after the drop.
		{sample(180, up+180, 9*tb+2000, 19*tb+3000)},
		// Rebooted, then offline a day: uptime is larger than before the
		// first sample would allow, but the boot time moved.
		{sample(180+2*day, day, 7000, 8000)},
	}
	for i, batch := range steps {
		if err := r.SaveNodeMetricBatch("drops", int64(i+1), batch); err != nil {
			t.Fatal(err)
		}
	}
	totals, err := r.NodeTrafficSince(0)
	if err != nil {
		t.Fatal(err)
	}
	if got, want := totals[3], [2]int64{1000 + 500 + 7000, 2000 + 500 + 8000}; got != want {
		t.Fatalf("traffic %v, want %v (a dropped interface must not add its total again)", got, want)
	}
}

// Guards against the 1003 GB monthly-traffic spike bug: when a long-running
// server (uptime = 23 days) switches primary NIC or had a zero-uptime baseline,
// trafficDelta MUST NOT add the entire 23-day lifetime counter into the bucket.
func TestNodeTrafficSpikeGuardOnZeroUptimeOrNICSwitch(t *testing.T) {
	r, err := Open(filepath.Join(t.TempDir(), "spike.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer r.Close()
	const gb = int64(1) << 30
	t0 := int64(1_800_000_000_000)

	// Step 1: baseline with missing uptime (0) and 500 GB counter
	if err := r.SaveNodeMetricBatch("spike", 1, []*model.NodeMetric{
		{NodeID: 9, Timestamp: t0, Uptime: 0, NetInBytes: 500 * gb, NetOutBytes: 500 * gb},
	}); err != nil {
		t.Fatal(err)
	}
	// Step 2: 30 seconds later, agent switches to primary NIC (counter slightly drops to 495 GB)
	// with real uptime = 23 days. Must add 0, NOT 495 GB!
	if err := r.SaveNodeMetricBatch("spike", 2, []*model.NodeMetric{
		{NodeID: 9, Timestamp: t0 + 30_000, Uptime: 23 * 86400, NetInBytes: 495 * gb, NetOutBytes: 490 * gb},
	}); err != nil {
		t.Fatal(err)
	}
	// Step 3: 30 seconds later, +1000 / +2000 normal bytes
	if err := r.SaveNodeMetricBatch("spike", 3, []*model.NodeMetric{
		{NodeID: 9, Timestamp: t0 + 60_000, Uptime: 23*86400 + 30, NetInBytes: 495*gb + 1000, NetOutBytes: 490*gb + 2000},
	}); err != nil {
		t.Fatal(err)
	}

	totals, err := r.NodeTrafficSince(0)
	if err != nil {
		t.Fatal(err)
	}
	if got, want := totals[9], [2]int64{1000, 2000}; got != want {
		t.Fatalf("spike guard failed: got %v, want %v", got, want)
	}
}
