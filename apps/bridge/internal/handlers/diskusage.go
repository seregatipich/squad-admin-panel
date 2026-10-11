package handlers

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/seregatipich/squad-admin-panel/apps/bridge/internal/rpc"
)

// --- panel disk usage ---

type savedEntry struct {
	UUID  string `json:"uuid"`
	Bytes int64  `json:"bytes"`
}

type dockerVol struct {
	Name  string `json:"name"`
	Bytes int64  `json:"bytes"`
}

type dockerImg struct {
	Repository string `json:"repository"`
	Tag        string `json:"tag"`
	Bytes      int64  `json:"bytes"`
}

type panelDiskUsageResult struct {
	ConfigsBytes      int64        `json:"configs_bytes"`
	SavedTotalBytes   int64        `json:"saved_total_bytes"`
	SavedPerServer    []savedEntry `json:"saved_per_server"`
	DepotVolumeBytes  int64        `json:"depot_volume_bytes"`
	DockerVolumes     []dockerVol  `json:"docker_volumes"`
	DockerImages      []dockerImg  `json:"docker_images"`
	AuditArchiveBytes int64        `json:"audit_archive_bytes"`
	TotalPanelBytes   int64        `json:"total_panel_bytes"`
	HostTotalBytes    int64        `json:"host_total_bytes"`
	HostUsedBytes     int64        `json:"host_used_bytes"`
	ComputedAt        string       `json:"computed_at"`
	CacheAgeSeconds   int          `json:"cache_age_seconds"`
}

const (
	defaultPanelRoot  = "/var/lib/squad-panel"
	panelDiskCacheTTL = 5 * time.Minute
	// panelDiskForceMinInterval rate-limits force=true: a forced refresh
	// within this window of the last computation is served from the cache.
	panelDiskForceMinInterval = 30 * time.Second
	// panelDiskComputeTimeout bounds one full du/docker pass so a hung
	// du or docker daemon cannot pin the computation forever.
	panelDiskComputeTimeout = 2 * time.Minute
	depotVolumeName         = "squad-depot"
	pgDataVolumeName        = "squad-panel_pg-data"
	redisVolumeName         = "squad-panel_redis-data"
)

var panelOwnedImages = map[string]struct{}{
	"squad-server":           {},
	"squad-panel/depot-init": {},
	"squad-panel/api":        {},
	"squad-panel/web":        {},
	"squad-panel/worker":     {},
}

var panelOwnedVolumes = map[string]struct{}{
	depotVolumeName:  {},
	pgDataVolumeName: {},
	redisVolumeName:  {},
}

// panelDiskCall is one in-flight panel_disk_usage computation. done is
// closed once res/err are final; callers that arrive meanwhile wait on it
// instead of starting another full disk walk.
type panelDiskCall struct {
	done chan struct{}
	res  *panelDiskUsageResult
	err  error
}

// panelDiskCacheMu guards only the cache fields and the in-flight pointer;
// it is never held while du/docker run, so cache hits never wait behind a
// slow computation.
var (
	panelDiskCacheMu     sync.Mutex
	panelDiskCacheVal    *panelDiskUsageResult
	panelDiskCacheStored time.Time
	panelDiskInflight    *panelDiskCall
)

func resetPanelDiskUsageCache() {
	panelDiskCacheMu.Lock()
	panelDiskCacheVal = nil
	panelDiskCacheStored = time.Time{}
	panelDiskInflight = nil
	panelDiskCacheMu.Unlock()
}

func realDuBytes(ctx context.Context, path string) (int64, error) {
	if _, err := os.Stat(path); err != nil {
		if os.IsNotExist(err) {
			return 0, nil
		}
		return 0, err
	}
	out, err := exec.CommandContext(ctx, "du", "-sb", path).Output()
	if err != nil {
		return 0, err
	}
	fields := strings.Fields(string(out))
	if len(fields) == 0 {
		return 0, fmt.Errorf("du produced no output for %q", path)
	}
	n, err := strconv.ParseInt(fields[0], 10, 64)
	if err != nil {
		return 0, fmt.Errorf("parse du output %q: %w", fields[0], err)
	}
	return n, nil
}

func realStatfs(path string, st *syscall.Statfs_t) error {
	return syscall.Statfs(path, st)
}

// parseHumanSize parses a human-readable byte string like "1.2GB", "512MB", "0B"
// produced by `docker system df --format '{{json .}}'` and the "Total
// reclaimed space" line of `docker system prune`. Docker formats both with
// go-units HumanSize, which is decimal (kB=1e3, MB=1e6, GB=1e9, TB=1e12), so
// the multipliers are powers of 1000, not 1024. Returns 0 on empty input.
func parseHumanSize(s string) (int64, error) {
	s = strings.TrimSpace(s)
	if s == "" || s == "0" || s == "0B" {
		return 0, nil
	}
	suffixes := []struct {
		unit  string
		scale float64
	}{
		{"TB", 1e12},
		{"GB", 1e9},
		{"MB", 1e6},
		{"kB", 1e3},
		{"KB", 1e3},
		{"B", 1},
	}
	for _, suffix := range suffixes {
		if strings.HasSuffix(s, suffix.unit) {
			num := strings.TrimSpace(strings.TrimSuffix(s, suffix.unit))
			val, err := strconv.ParseFloat(num, 64)
			if err != nil {
				return 0, fmt.Errorf("parse human size %q: %w", s, err)
			}
			return int64(val * suffix.scale), nil
		}
	}
	val, err := strconv.ParseInt(s, 10, 64)
	if err != nil {
		return 0, fmt.Errorf("unrecognized size format %q", s)
	}
	return val, nil
}

// volumeOnDiskBytes returns the byte size of a docker volume, walking the
// real on-disk path. For bind-mounted volumes (`-o type=none -o o=bind`)
// `docker system df --format ... -v` reports 0B because the data is not
// owned by docker — we have to inspect the volume's `Options.device`
// (or fall back to `Mountpoint`) and `du -sb` it ourselves.
// A volume that does not exist yields (0, errNoSuchVolume).
func volumeOnDiskBytes(ctx context.Context, name string) (int64, error) {
	out, err := exec.CommandContext(ctx,
		"docker", "volume", "inspect",
		"--format", "{{index .Options \"device\"}}|{{.Mountpoint}}",
		name,
	).Output()
	if err != nil {
		var exitErr *exec.ExitError
		if errors.As(err, &exitErr) && isNoSuchVolume(exitErr.Stderr) {
			return 0, errNoSuchVolume
		}
		return 0, fmt.Errorf("docker volume inspect %s: %w", name, err)
	}
	parts := strings.SplitN(strings.TrimSpace(string(out)), "|", 2)
	device, mountpoint := parts[0], ""
	if len(parts) == 2 {
		mountpoint = parts[1]
	}
	path := device
	if path == "" {
		path = mountpoint
	}
	if path == "" {
		return 0, nil
	}
	return realDuBytes(ctx, path)
}

var errNoSuchVolume = errors.New("no such volume")

// isNoSuchVolume reports whether `docker volume inspect` stderr says the
// volume is absent. Any other failure (daemon unreachable, permission) is
// a real error and must not be mistaken for a missing volume.
func isNoSuchVolume(stderr []byte) bool {
	return strings.Contains(strings.ToLower(string(stderr)), "no such volume")
}

// dockerSystemDfReport mirrors the part of `docker system df --format
// '{{json .}}' -v` we use: the `Images` array, filtered against the
// panel-owned allowlist. Volume sizes come from volumeOnDiskBytes instead,
// because df reports 0B for bind-mounted volumes.
type dockerSystemDfReport struct {
	Images []struct {
		Repository string `json:"Repository"`
		Tag        string `json:"Tag"`
		Size       string `json:"Size"`
	} `json:"Images"`
}

func realDockerDiskBreakdown(ctx context.Context) ([]dockerVol, []dockerImg, int64, error) {
	out, err := exec.CommandContext(ctx, "docker", "system", "df", "--format", "{{json .}}", "-v").Output()
	if err != nil {
		return nil, nil, 0, fmt.Errorf("docker system df: %w", err)
	}
	var report dockerSystemDfReport
	if err := json.Unmarshal(bytes.TrimSpace(out), &report); err != nil {
		return nil, nil, 0, fmt.Errorf("decode docker system df JSON: %w", err)
	}
	volumes := []dockerVol{}
	images := []dockerImg{}
	var depotBytes int64
	// `docker system df -v` silently skips bind-mounted volumes (no
	// docker-tracked size). Walk the panel-owned allowlist directly so
	// the depot's host-side bytes always show up.
	for name := range panelOwnedVolumes {
		size, err := volumeOnDiskBytes(ctx, name)
		if errors.Is(err, errNoSuchVolume) {
			// Not created on this host yet (e.g. redis-data before the
			// first compose up) — skip it rather than fail the report.
			continue
		}
		if err != nil {
			return nil, nil, 0, err
		}
		volumes = append(volumes, dockerVol{Name: name, Bytes: size})
		if name == depotVolumeName {
			depotBytes = size
		}
	}
	// Sort for stable output / deterministic tests.
	sort.Slice(volumes, func(i, j int) bool { return volumes[i].Name < volumes[j].Name })
	for _, im := range report.Images {
		if _, owned := panelOwnedImages[im.Repository]; !owned {
			continue
		}
		size, err := parseHumanSize(im.Size)
		if err != nil {
			return nil, nil, 0, err
		}
		images = append(images, dockerImg{Repository: im.Repository, Tag: im.Tag, Bytes: size})
	}
	return volumes, images, depotBytes, nil
}

// panelDiskUsage reports the panel's disk footprint. Results are cached for
// panelDiskCacheTTL; force=true recomputes unless the cache is younger than
// panelDiskForceMinInterval. At most one computation runs at a time:
// callers arriving while one is in flight wait for its result (bounded by
// their own ctx) instead of starting another walk, and cache hits never wait
// behind it.
func (d *Dispatcher) panelDiskUsage(ctx context.Context, req *rpc.Request) rpc.Response {
	var params struct {
		Force bool `json:"force,omitempty"`
	}
	if len(req.Params) > 0 {
		if err := json.Unmarshal(req.Params, &params); err != nil {
			return rpc.NewErrorResponse(req.ID, rpc.CodeInvalidArgs, fmt.Sprintf("decode params: %v", err))
		}
	}

	panelDiskCacheMu.Lock()
	if panelDiskCacheVal != nil {
		age := time.Since(panelDiskCacheStored)
		if age < panelDiskCacheTTL && (!params.Force || age < panelDiskForceMinInterval) {
			cached := *panelDiskCacheVal
			panelDiskCacheMu.Unlock()
			cached.CacheAgeSeconds = int(age.Seconds())
			body, _ := json.Marshal(&cached)
			return rpc.NewSuccessResponse(req.ID, body)
		}
	}
	call := panelDiskInflight
	leader := call == nil
	if leader {
		call = &panelDiskCall{done: make(chan struct{})}
		panelDiskInflight = call
	}
	panelDiskCacheMu.Unlock()

	if leader {
		d.runPanelDiskComputation(ctx, call)
	} else {
		select {
		case <-call.done:
		case <-ctx.Done():
			return rpc.NewErrorResponse(req.ID, rpc.CodeRuntimeError, "panel_disk_usage cancelled: "+ctx.Err().Error())
		}
	}
	if call.err != nil {
		return rpc.NewErrorResponse(req.ID, rpc.CodeRuntimeError, call.err.Error())
	}
	body, _ := json.Marshal(call.res)
	return rpc.NewSuccessResponse(req.ID, body)
}

// runPanelDiskComputation computes the report for call, stores a success in
// the cache, and always releases waiters — also when the computation
// panics, in which case the panic is re-raised for Handle's recover. The
// probes run under panelDiskComputeTimeout, detached from the leader's
// cancellation so a client that gives up does not throw away a walk other
// callers are waiting on.
func (d *Dispatcher) runPanelDiskComputation(ctx context.Context, call *panelDiskCall) {
	call.err = errors.New("panel_disk_usage computation aborted")
	defer func() {
		panelDiskCacheMu.Lock()
		if call.err == nil {
			cached := *call.res
			panelDiskCacheVal = &cached
			panelDiskCacheStored = time.Now()
		}
		if panelDiskInflight == call {
			panelDiskInflight = nil
		}
		panelDiskCacheMu.Unlock()
		close(call.done)
	}()
	computeCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), panelDiskComputeTimeout)
	defer cancel()
	call.res, call.err = d.computePanelDiskUsage(computeCtx)
}

// computePanelDiskUsage runs every probe (du, docker df/inspect, statfs)
// under ctx and assembles the report. It touches no shared state.
func (d *Dispatcher) computePanelDiskUsage(ctx context.Context) (*panelDiskUsageResult, error) {
	root := d.panelRoot
	if root == "" {
		root = defaultPanelRoot
	}
	du := d.duFn
	if du == nil {
		du = realDuBytes
	}
	statfs := d.statfsFn
	if statfs == nil {
		statfs = realStatfs
	}
	dockerDf := d.dockerDfFn
	if dockerDf == nil {
		dockerDf = realDockerDiskBreakdown
	}

	configsBytes, err := du(ctx, filepath.Join(root, "configs"))
	if err != nil {
		return nil, fmt.Errorf("du configs: %w", err)
	}
	auditBytes, err := du(ctx, filepath.Join(root, "audit-archive"))
	if err != nil {
		return nil, fmt.Errorf("du audit-archive: %w", err)
	}

	// The saved tree is walked once, per server; its total is the sum of
	// those walks (loose files directly under saved/ are not counted).
	savedRoot := filepath.Join(root, "saved")
	savedDirs, err := readImmediateDirs(savedRoot)
	if err != nil {
		return nil, fmt.Errorf("read saved: %w", err)
	}
	var savedTotal int64
	savedPerServer := make([]savedEntry, 0, len(savedDirs))
	for _, name := range savedDirs {
		size, err := du(ctx, filepath.Join(savedRoot, name))
		if err != nil {
			return nil, fmt.Errorf("du saved/%s: %w", name, err)
		}
		savedTotal += size
		savedPerServer = append(savedPerServer, savedEntry{UUID: name, Bytes: size})
	}

	dockerVolumes, dockerImages, depotBytes, err := dockerDf(ctx)
	if err != nil {
		return nil, err
	}
	if dockerVolumes == nil {
		dockerVolumes = []dockerVol{}
	}
	if dockerImages == nil {
		dockerImages = []dockerImg{}
	}

	statfsTarget := root
	if _, statErr := os.Stat(root); statErr != nil && os.IsNotExist(statErr) {
		statfsTarget = filepath.Dir(root)
	}
	var st syscall.Statfs_t
	if err := statfs(statfsTarget, &st); err != nil {
		return nil, fmt.Errorf("statfs %s: %w", statfsTarget, err)
	}
	hostTotal := int64(st.Blocks) * int64(st.Bsize)
	hostUsed := int64(st.Blocks-st.Bavail) * int64(st.Bsize)

	total := configsBytes + savedTotal + auditBytes
	for _, v := range dockerVolumes {
		total += v.Bytes
	}
	for _, im := range dockerImages {
		total += im.Bytes
	}

	res := panelDiskUsageResult{
		ConfigsBytes:      configsBytes,
		SavedTotalBytes:   savedTotal,
		SavedPerServer:    savedPerServer,
		DepotVolumeBytes:  depotBytes,
		DockerVolumes:     dockerVolumes,
		DockerImages:      dockerImages,
		AuditArchiveBytes: auditBytes,
		TotalPanelBytes:   total,
		HostTotalBytes:    hostTotal,
		HostUsedBytes:     hostUsed,
		ComputedAt:        time.Now().UTC().Format(time.RFC3339),
		CacheAgeSeconds:   0,
	}
	return &res, nil
}
