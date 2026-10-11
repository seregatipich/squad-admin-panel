package handlers

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"testing"
	"time"

	"github.com/seregatipich/squad-admin-panel/apps/bridge/internal/rpc"
)

// ageDiskUsageCache moves the cached result's timestamp, and the start of the
// computation that produced it, into the past so a test can step over the TTL
// or the refresh rate limit without sleeping.
func ageDiskUsageCache(by time.Duration) {
	panelDiskCacheMu.Lock()
	panelDiskCacheStored = panelDiskCacheStored.Add(-by)
	panelDiskLastStarted = panelDiskLastStarted.Add(-by)
	panelDiskCacheMu.Unlock()
}

// resetPanelDiskUsageCache empties the package-level report cache so a test
// starts cold. Nothing in production code needs it.
func resetPanelDiskUsageCache() {
	panelDiskCacheMu.Lock()
	panelDiskCacheVal = nil
	panelDiskCacheStored = time.Time{}
	panelDiskInflight = nil
	panelDiskLastStarted = time.Time{}
	panelDiskCacheMu.Unlock()
}

// waitForPanelDiskIdle blocks until no background computation is running, so
// it cannot write the package-level cache after the test that started it.
func waitForPanelDiskIdle(t *testing.T) {
	t.Helper()
	deadline := time.Now().Add(10 * time.Second)
	for {
		panelDiskCacheMu.Lock()
		idle := panelDiskInflight == nil
		panelDiskCacheMu.Unlock()
		if idle {
			return
		}
		if time.Now().After(deadline) {
			t.Fatal("a background panel_disk_usage computation never finished")
		}
		time.Sleep(5 * time.Millisecond)
	}
}

// decodeDiskUsage returns the report carried by a successful response.
func decodeDiskUsage(t *testing.T, resp rpc.Response) panelDiskUsageResult {
	t.Helper()
	if !resp.OK {
		t.Fatalf("panel_disk_usage: %+v", resp.Error)
	}
	var got panelDiskUsageResult
	if err := json.Unmarshal(resp.Result, &got); err != nil {
		t.Fatalf("decode: %v", err)
	}
	return got
}

func stubDiskDispatcher(t *testing.T, du func(ctx context.Context, path string) (int64, error)) *Dispatcher {
	t.Helper()
	resetPanelDiskUsageCache()
	t.Cleanup(func() {
		waitForPanelDiskIdle(t)
		resetPanelDiskUsageCache()
	})
	return &Dispatcher{
		panelRoot: t.TempDir(),
		duFn:      du,
		statfsFn:  func(string, *syscall.Statfs_t) error { return nil },
		dockerDfFn: func(context.Context) ([]dockerVol, []dockerImg, int64, error) {
			return nil, nil, 0, nil
		},
	}
}

func diskUsageReq(force bool) *rpc.Request {
	params := []byte(`{}`)
	if force {
		params = []byte(`{"force":true}`)
	}
	return &rpc.Request{ID: "disk", Method: "panel_disk_usage", Params: params}
}

// Regression for #45 (findings #1353, #401): a slow or hung recomputation
// must not block callers that the cache can already answer. The old handler
// held panelDiskCacheMu for the whole du/docker run, so one hung `du` froze
// every later panel_disk_usage call, cached or not.
func TestPanelDiskUsage_CachedReadDoesNotBlockBehindRecompute(t *testing.T) {
	var block atomic.Bool
	release := make(chan struct{})
	entered := make(chan struct{}, 16)
	d := stubDiskDispatcher(t, func(ctx context.Context, string string) (int64, error) {
		if block.Load() {
			entered <- struct{}{}
			<-release
		}
		return 0, nil
	})
	// The refresh the forced call starts runs in the background and writes
	// the package-level cache when it finishes. Release it and wait for it so
	// it cannot leak into the next test.
	defer func() {
		close(release)
		waitForPanelDiskIdle(t)
	}()
	if resp := d.Handle(context.Background(), diskUsageReq(false), func(rpc.StreamFrame) {}); !resp.OK {
		t.Fatalf("prime cache: %+v", resp.Error)
	}
	ageDiskUsageCache(panelDiskForceMinInterval + time.Second)

	block.Store(true)
	d.Handle(context.Background(), diskUsageReq(true), func(rpc.StreamFrame) {})
	select {
	case <-entered:
	case <-time.After(5 * time.Second):
		t.Fatal("forced recompute never started")
	}

	done := make(chan rpc.Response, 1)
	go func() { done <- d.Handle(context.Background(), diskUsageReq(false), func(rpc.StreamFrame) {}) }()
	select {
	case resp := <-done:
		if !resp.OK {
			t.Fatalf("cached read failed: %+v", resp.Error)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("cached read blocked behind the in-flight recompute")
	}
}

// Concurrent forced refreshes share one walk instead of queueing a full
// du/docker pass per click, and a force right after a fresh computation is
// answered from the cache.
func TestPanelDiskUsage_ForceIsCoalescedAndRateLimited(t *testing.T) {
	var walks atomic.Int32
	gate := make(chan struct{})
	entered := make(chan struct{}, 16)
	d := stubDiskDispatcher(t, func(ctx context.Context, path string) (int64, error) {
		if filepath.Base(path) == "configs" {
			walks.Add(1)
			entered <- struct{}{}
			<-gate
		}
		return 0, nil
	})

	var wg sync.WaitGroup
	for i := 0; i < 5; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			if resp := d.Handle(context.Background(), diskUsageReq(true), func(rpc.StreamFrame) {}); !resp.OK {
				t.Errorf("force: %+v", resp.Error)
			}
		}()
	}
	// Hold the walk open until the leader is inside it; callers that arrive
	// later either join the in-flight walk or are answered from the fresh
	// cache, so exactly one walk runs whatever the scheduling.
	select {
	case <-entered:
	case <-time.After(10 * time.Second):
		t.Fatal("no forced refresh reached the walk")
	}
	close(gate)
	wg.Wait()
	if got := walks.Load(); got != 1 {
		t.Fatalf("concurrent forced refreshes ran %d walks, want 1", got)
	}

	if resp := d.Handle(context.Background(), diskUsageReq(true), func(rpc.StreamFrame) {}); !resp.OK {
		t.Fatalf("force after fresh compute: %+v", resp.Error)
	}
	if got := walks.Load(); got != 1 {
		t.Fatalf("force within %s of the last computation re-walked the disk (walks=%d)", panelDiskForceMinInterval, got)
	}
}

// Every probe receives a bounded context so a hung du or docker daemon
// cannot pin a bridge goroutine and child process forever.
func TestPanelDiskUsage_ProbesGetDeadline(t *testing.T) {
	var sawNoDeadline atomic.Bool
	d := stubDiskDispatcher(t, func(ctx context.Context, string string) (int64, error) {
		if _, ok := ctx.Deadline(); !ok {
			sawNoDeadline.Store(true)
		}
		return 0, nil
	})
	var dockerDeadline atomic.Bool
	d.dockerDfFn = func(ctx context.Context) ([]dockerVol, []dockerImg, int64, error) {
		_, ok := ctx.Deadline()
		dockerDeadline.Store(ok)
		return nil, nil, 0, nil
	}
	if resp := d.Handle(context.Background(), diskUsageReq(false), func(rpc.StreamFrame) {}); !resp.OK {
		t.Fatalf("panel_disk_usage: %+v", resp.Error)
	}
	if sawNoDeadline.Load() || !dockerDeadline.Load() {
		t.Fatal("disk probes ran without a deadline")
	}
}

// The saved tree is walked once: saved_total_bytes is the sum of the
// per-server walks, not a second `du` over the whole saved root.
func TestPanelDiskUsage_WalksSavedTreeOnce(t *testing.T) {
	var paths []string
	var mu sync.Mutex
	d := stubDiskDispatcher(t, func(ctx context.Context, path string) (int64, error) {
		mu.Lock()
		paths = append(paths, path)
		mu.Unlock()
		return 100, nil
	})
	for _, uuid := range []string{"a", "b"} {
		if err := os.MkdirAll(filepath.Join(d.panelRoot, "saved", uuid), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	resp := d.Handle(context.Background(), diskUsageReq(false), func(rpc.StreamFrame) {})
	if !resp.OK {
		t.Fatalf("panel_disk_usage: %+v", resp.Error)
	}
	savedRoot := filepath.Join(d.panelRoot, "saved")
	for _, p := range paths {
		if p == savedRoot {
			t.Fatalf("saved root walked in addition to every server dir: %v", paths)
		}
	}
	var got panelDiskUsageResult
	if err := json.Unmarshal(resp.Result, &got); err != nil {
		t.Fatal(err)
	}
	if got.SavedTotalBytes != 200 {
		t.Fatalf("saved_total_bytes = %d, want the per-server sum 200", got.SavedTotalBytes)
	}
}

// Only docker's "No such volume" is a benign miss; any other inspect
// failure (daemon down, permission) must surface instead of being reported
// as an absent volume.
func TestIsNoSuchVolume(t *testing.T) {
	if !isNoSuchVolume([]byte("Error response from daemon: get squad-depot: no such volume\n")) {
		t.Fatal("docker's no-such-volume stderr must be recognised")
	}
	if isNoSuchVolume([]byte("Cannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running?\n")) {
		t.Fatal("a daemon connection failure must not be treated as a missing volume")
	}
}

// A report older than the TTL is still answered at once; the refresh runs in
// the background and the next call sees it.
func TestPanelDiskUsage_StaleReportIsServedWhileItRefreshes(t *testing.T) {
	var block atomic.Bool
	release := make(chan struct{})
	entered := make(chan struct{}, 16)
	d := stubDiskDispatcher(t, func(context.Context, string) (int64, error) {
		if block.Load() {
			entered <- struct{}{}
			<-release
		}
		return 0, nil
	})
	decodeDiskUsage(t, d.Handle(context.Background(), diskUsageReq(false), func(rpc.StreamFrame) {}))
	ageDiskUsageCache(panelDiskCacheTTL + time.Minute)

	block.Store(true)
	stale := decodeDiskUsage(t, d.Handle(context.Background(), diskUsageReq(false), func(rpc.StreamFrame) {}))
	if stale.CacheAgeSeconds < int(panelDiskCacheTTL.Seconds()) {
		t.Fatalf("expected the stale report, cache_age_seconds = %d", stale.CacheAgeSeconds)
	}
	select {
	case <-entered:
	case <-time.After(5 * time.Second):
		t.Fatal("no background refresh started")
	}
	close(release)
	waitForPanelDiskIdle(t)

	fresh := decodeDiskUsage(t, d.Handle(context.Background(), diskUsageReq(false), func(rpc.StreamFrame) {}))
	if fresh.CacheAgeSeconds != 0 {
		t.Fatalf("after the refresh cache_age_seconds = %d, want 0", fresh.CacheAgeSeconds)
	}
}

// force=true is a hint: it starts a refresh but never makes the caller wait
// for the walk.
func TestPanelDiskUsage_ForceDoesNotWaitForTheWalk(t *testing.T) {
	var block atomic.Bool
	release := make(chan struct{})
	d := stubDiskDispatcher(t, func(context.Context, string) (int64, error) {
		if block.Load() {
			<-release
		}
		return 0, nil
	})
	decodeDiskUsage(t, d.Handle(context.Background(), diskUsageReq(false), func(rpc.StreamFrame) {}))
	ageDiskUsageCache(panelDiskForceMinInterval + time.Second)
	defer func() {
		close(release)
		waitForPanelDiskIdle(t)
	}()

	block.Store(true)
	done := make(chan panelDiskUsageResult, 1)
	go func() {
		done <- decodeDiskUsage(t, d.Handle(context.Background(), diskUsageReq(true), func(rpc.StreamFrame) {}))
	}()
	select {
	case got := <-done:
		if got.CacheAgeSeconds < int(panelDiskForceMinInterval.Seconds()) {
			t.Fatalf("expected the cached report, cache_age_seconds = %d", got.CacheAgeSeconds)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("force=true waited for the disk walk")
	}
}

// A request that finds no report waits for the first computation, but only
// for panelDiskColdWait: the API client's own timeout is longer, so the caller
// gets an explanatory error rather than a timeout, and the walk still lands in
// the cache.
func TestPanelDiskUsage_ColdRequestStopsWaitingBeforeTheClientTimeout(t *testing.T) {
	release := make(chan struct{})
	d := stubDiskDispatcher(t, func(context.Context, string) (int64, error) {
		<-release
		return 0, nil
	})
	previous := panelDiskColdWait
	panelDiskColdWait = 50 * time.Millisecond
	t.Cleanup(func() { panelDiskColdWait = previous })

	resp := d.Handle(context.Background(), diskUsageReq(false), func(rpc.StreamFrame) {})
	if resp.OK || resp.Error == nil || resp.Error.Code != rpc.CodeRuntimeError {
		t.Fatalf("expected a runtime_error while the first walk runs, got %+v", resp)
	}
	if !strings.Contains(resp.Error.Message, "still being computed") {
		t.Fatalf("message = %q", resp.Error.Message)
	}

	close(release)
	waitForPanelDiskIdle(t)
	got := decodeDiskUsage(t, d.Handle(context.Background(), diskUsageReq(false), func(rpc.StreamFrame) {}))
	if got.CacheAgeSeconds != 0 {
		t.Fatalf("the walk that outlived the request must fill the cache, age = %d", got.CacheAgeSeconds)
	}
}

// A failing refresh keeps the stale report on offer, and is retried no more
// often than panelDiskForceMinInterval so a persistent failure cannot turn
// every poll into a root-owned disk walk.
func TestPanelDiskUsage_FailedRefreshKeepsServingStaleAndIsRateLimited(t *testing.T) {
	var walks atomic.Int32
	var fail atomic.Bool
	d := stubDiskDispatcher(t, func(_ context.Context, path string) (int64, error) {
		if filepath.Base(path) == "configs" {
			walks.Add(1)
		}
		if fail.Load() {
			return 0, errors.New("du exploded")
		}
		return 0, nil
	})
	decodeDiskUsage(t, d.Handle(context.Background(), diskUsageReq(false), func(rpc.StreamFrame) {}))
	ageDiskUsageCache(panelDiskCacheTTL + time.Minute)
	fail.Store(true)

	stale := decodeDiskUsage(t, d.Handle(context.Background(), diskUsageReq(false), func(rpc.StreamFrame) {}))
	waitForPanelDiskIdle(t)
	if stale.CacheAgeSeconds < int(panelDiskCacheTTL.Seconds()) {
		t.Fatalf("expected the stale report, age = %d", stale.CacheAgeSeconds)
	}
	if got := walks.Load(); got != 2 {
		t.Fatalf("walks after the first stale call = %d, want 2 (prime + failed refresh)", got)
	}

	decodeDiskUsage(t, d.Handle(context.Background(), diskUsageReq(false), func(rpc.StreamFrame) {}))
	waitForPanelDiskIdle(t)
	if got := walks.Load(); got != 2 {
		t.Fatalf("a retry inside panelDiskForceMinInterval re-walked the disk (walks=%d)", got)
	}

	ageDiskUsageCache(panelDiskForceMinInterval + time.Second)
	decodeDiskUsage(t, d.Handle(context.Background(), diskUsageReq(false), func(rpc.StreamFrame) {}))
	waitForPanelDiskIdle(t)
	if got := walks.Load(); got != 3 {
		t.Fatalf("walks after the retry interval = %d, want 3", got)
	}
}

// The computation runs on its own goroutine; a panic in a probe must come
// back as an error response, not take the bridge down.
func TestPanelDiskUsage_ComputationPanicBecomesAnError(t *testing.T) {
	withDiagSink(t)
	d := stubDiskDispatcher(t, func(context.Context, string) (int64, error) {
		panic("probe blew up")
	})
	resp := d.Handle(context.Background(), diskUsageReq(false), func(rpc.StreamFrame) {})
	if resp.OK || resp.Error == nil || !strings.Contains(resp.Error.Message, "panicked") {
		t.Fatalf("expected a panic error response, got %+v", resp)
	}
}

func TestDuCommandArgs_RunsAtIdlePriorityWhenTheToolsExist(t *testing.T) {
	both := func(name string) (string, error) { return "/usr/bin/" + name, nil }
	want := []string{"/usr/bin/ionice", "-c3", "/usr/bin/nice", "-n", "19", "du", "-sb", "/p"}
	if got := duCommandArgs(both, "/p"); !slices.Equal(got, want) {
		t.Fatalf("args = %v, want %v", got, want)
	}

	onlyNice := func(name string) (string, error) {
		if name == "nice" {
			return "/usr/bin/nice", nil
		}
		return "", exec.ErrNotFound
	}
	if got, want := duCommandArgs(onlyNice, "/p"), []string{"/usr/bin/nice", "-n", "19", "du", "-sb", "/p"}; !slices.Equal(got, want) {
		t.Fatalf("args = %v, want %v", got, want)
	}

	neither := func(string) (string, error) { return "", exec.ErrNotFound }
	if got, want := duCommandArgs(neither, "/p"), []string{"du", "-sb", "/p"}; !slices.Equal(got, want) {
		t.Fatalf("args = %v, want %v", got, want)
	}
}

func TestRealDuBytes_MeasuresADirectoryThroughTheWrappers(t *testing.T) {
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "f"), make([]byte, 4096), 0o644); err != nil {
		t.Fatal(err)
	}
	n, err := realDuBytes(context.Background(), dir)
	if err != nil {
		t.Fatalf("realDuBytes: %v", err)
	}
	if n < 4096 {
		t.Fatalf("du reported %d bytes for a 4096-byte file", n)
	}
	if n, err := realDuBytes(context.Background(), filepath.Join(dir, "absent")); err != nil || n != 0 {
		t.Fatalf("absent path = (%d, %v), want (0, nil)", n, err)
	}
}

func TestPanelImagesFromList_KeepsOnlyPanelOwnedImages(t *testing.T) {
	out := []byte(`{"Repository":"squad-server","Tag":"latest","Size":"2.5GB"}
{"Repository":"postgres","Tag":"18-alpine","Size":"400MB"}

{"Repository":"squad-panel/api","Tag":"abc123","Size":"350MB"}
`)
	got, err := panelImagesFromList(out)
	if err != nil {
		t.Fatalf("panelImagesFromList: %v", err)
	}
	want := []dockerImg{
		{Repository: "squad-server", Tag: "latest", Bytes: 2_500_000_000},
		{Repository: "squad-panel/api", Tag: "abc123", Bytes: 350_000_000},
	}
	if !slices.Equal(got, want) {
		t.Fatalf("images = %+v, want %+v", got, want)
	}
	if _, err := panelImagesFromList([]byte("not json\n")); err == nil {
		t.Fatal("malformed docker output must be an error")
	}
	if _, err := panelImagesFromList([]byte(`{"Repository":"squad-server","Tag":"x","Size":"lots"}`)); err == nil {
		t.Fatal("an unparsable size must be an error")
	}
}
