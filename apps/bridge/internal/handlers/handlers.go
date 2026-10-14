// Package handlers wires RPC methods to the privileged subsystems.
// Every method here is responsible for:
//  1. Parsing params.
//  2. Running validate.* to reject anything out of policy.
//  3. Delegating to sysd / fsx / runner / metrics.
//  4. Building a Response.
package handlers

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"os/exec"
	"syscall"
	"time"

	"github.com/seregatipich/squad-admin-panel/apps/bridge/internal/metrics"
	"github.com/seregatipich/squad-admin-panel/apps/bridge/internal/rpc"
	"github.com/seregatipich/squad-admin-panel/apps/bridge/internal/runner"
	"github.com/seregatipich/squad-admin-panel/apps/bridge/internal/sysd"
)

// DiagSink is the io.Writer that diagLog writes structured JSON lines to. It
// defaults to os.Stderr (captured by systemd into the journal) and tests swap
// it for a buffer to assert the wire format.
var DiagSink io.Writer = os.Stderr

// DiagLog writes a single structured journal line that the worker-diag-flush
// journald forwarder picks up. We intentionally write to stderr (journald-
// captured) instead of touching Redis from the privileged daemon — keeps the
// attack surface minimal. Payload keys are merged into the top-level record so
// they appear flat in the journald JSON view.
func DiagLog(component, kind, severity, message string, payload map[string]any) {
	rec := map[string]any{
		"DIAG_EVENT": "1",
		"component":  component,
		"kind":       kind,
		"severity":   severity,
		"message":    message,
		"ts":         time.Now().UTC().Format(time.RFC3339),
	}
	for k, v := range payload {
		if _, reserved := rec[k]; reserved {
			continue
		}
		rec[k] = v
	}
	b, err := json.Marshal(rec)
	if err != nil {
		return
	}
	fmt.Fprintln(DiagSink, string(b))
}

var Version = "dev"

// restartFlushDelay is the time the host_agent_restart handler waits between
// flushing its response back over the unix socket and exec'ing systemctl. It
// is small enough that the operator perceives the restart as instant, large
// enough that the framed response reaches the client before systemd kills us.
const restartFlushDelay = 250 * time.Millisecond

type Dispatcher struct {
	UFW          *sysd.UFW
	Docker       *runner.DockerRunner
	DiskRoot     string
	MetricsCache *metrics.MetricsCache
	// RestartCommand returns the *exec.Cmd that performs the bridge daemon
	// restart. Tests inject a recorder; production leaves it nil and the
	// real systemctl invocation is used.
	RestartCommand func() *exec.Cmd
	// restartWait blocks the restart goroutine before it runs the restart
	// command; production leaves it nil and waits restartFlushDelay. Tests
	// inject a gate they release themselves, so that "the response is
	// returned before the command runs" is asserted by ordering rather than
	// by a wall-clock window the scheduler can overrun.
	restartWait func()

	// streamChunkBytes overrides fileReadStreamDefaultChunkBytes, the read size
	// file_read_stream uses when the caller pins no chunk_size. Tests set it so
	// a few KiB of file already span several frames.
	streamChunkBytes int64

	// panelRoot overrides the panel data root (production default
	// /var/lib/squad-panel) for panel_disk_usage. Tests inject a t.TempDir.
	panelRoot string
	// panelSavedRoot overrides the saved root for squad log retention tests.
	// Production uses validate.PanelSavedRoot and never accepts it from RPC params.
	panelSavedRoot string
	// backupDumpRoot is the host path of the restic backup staging tree
	// (${DATA_DIR}/backup-dump, snapshotted via RESTIC_BACKUP_SOURCES=/data —
	// see INFRA-8). LOG-3 (#51) copies a flagged server's expiring rotated log
	// under <backupDumpRoot>/log-archive/<serverID>/ before deleting it. Empty
	// falls back to the PANEL_BACKUP_DUMP_ROOT env var; it is never accepted
	// from RPC params. Tests inject a t.TempDir.
	backupDumpRoot string
	// nowFn overrides the clock for retention tests.
	nowFn func() time.Time
	// duFn measures bytes used at a path. Tests stub it; production uses du -sb.
	duFn func(ctx context.Context, path string) (int64, error)
	// statfsFn samples the filesystem at a path. Tests stub it; production uses syscall.Statfs.
	statfsFn func(path string, st *syscall.Statfs_t) error
	// dockerDfFn returns panel-owned volumes/images and the squad-depot byte total.
	// Tests stub it; production shells out to `docker image ls --format '{{json .}}'`.
	dockerDfFn func(ctx context.Context) ([]dockerVol, []dockerImg, int64, error)
}

func (d *Dispatcher) Handle(
	ctx context.Context,
	req *rpc.Request,
	onStream func(rpc.StreamFrame),
) (resp rpc.Response) {
	defer func() {
		if r := recover(); r != nil {
			DiagLog("bridge", "bridge.panic", "fatal", fmt.Sprintf("dispatcher panic: %v", r), map[string]any{
				"method":     req.Method,
				"request_id": req.ID,
				"recovered":  fmt.Sprintf("%v", r),
			})
			resp = rpc.NewErrorResponse(req.ID, rpc.CodeInternal, fmt.Sprintf("dispatcher panic: %v", r))
		}
	}()
	switch req.Method {
	case "ping":
		return d.ping(req)
	case "host_info":
		return d.hostInfo(req)
	case "host_metrics":
		return d.hostMetrics(req)
	case "file_read":
		return d.fileRead(req)
	case "file_read_stream":
		return d.fileReadStream(ctx, req, onStream)
	case "file_atomic_write":
		return d.fileAtomicWrite(req)
	case "directory_delete":
		return d.directoryDelete(req)
	case "list_panel_dirs":
		return d.listPanelDirs(req)
	case "squad_log_list":
		return d.squadLogList(req)
	case "list_squad_containers":
		return d.listSquadContainers(ctx, req)
	case "ufw_rule":
		return d.ufwRule(ctx, req)
	case "container_run":
		return d.containerRun(ctx, req)
	case "container_run_rnsquadjs":
		return d.containerRunRnsquadjs(ctx, req)
	case "container_start":
		return d.containerStart(ctx, req)
	case "container_stop":
		return d.containerStop(ctx, req)
	case "container_rm":
		return d.containerRm(ctx, req)
	case "container_inspect":
		return d.containerInspect(ctx, req)
	case "container_stats":
		return d.containerStats(ctx, req)
	case "container_inspect_batch":
		return d.containerInspectBatch(ctx, req)
	case "container_stats_batch":
		return d.containerStatsBatch(ctx, req)
	case "container_logs_follow":
		return d.containerLogsFollow(ctx, req, onStream)
	case "depot_update":
		return d.depotUpdate(ctx, req, onStream)
	case "docker_prune":
		return d.dockerPrune(ctx, req, onStream)
	case "backup_snapshots":
		return d.backupSnapshots(ctx, req)
	case "backup_run":
		return d.backupRun(ctx, req, onStream)
	case "backup_restore":
		return d.backupRestore(ctx, req, onStream)
	case "panel_disk_usage":
		return d.panelDiskUsage(ctx, req)
	case "squad_log_retention_sweep":
		return d.squadLogRetentionSweep(req)
	case "host_agent_restart":
		return d.hostAgentRestart(req)
	}
	return rpc.NewErrorResponse(req.ID, rpc.CodeInvalidArgs, "unknown method: "+req.Method)
}

func (d *Dispatcher) hostAgentRestart(req *rpc.Request) rpc.Response {
	DiagLog("bridge", "bridge.host_agent_restart", "info", "host_agent_restart invoked", map[string]any{
		"request_id": req.ID,
	})
	wait := d.restartWait
	if wait == nil {
		wait = func() { time.Sleep(restartFlushDelay) }
	}
	cmdFactory := d.RestartCommand
	if cmdFactory == nil {
		cmdFactory = func() *exec.Cmd {
			return exec.Command("systemctl", "restart", "panel-host-bridge.service")
		}
	}
	go func() {
		wait()
		cmd := cmdFactory()
		if cmd == nil {
			return
		}
		_ = cmd.Start()
	}()
	return success(req.ID, map[string]string{"status": "restarting"})
}

// --- read-only / diagnostic ---

// defaultMetricsCache serves host_metrics for a Dispatcher built without its
// own MetricsCache. It is created once at package init and never reassigned,
// so concurrent requests share it without a data race.
var defaultMetricsCache = metrics.NewMetricsCache(nil, nil, 200*time.Millisecond)

func (d *Dispatcher) ping(req *rpc.Request) rpc.Response {
	hn, _ := os.Hostname()
	return success(req.ID, map[string]any{
		"pong":     true,
		"version":  Version,
		"hostname": hn,
	})
}

func (d *Dispatcher) hostInfo(req *rpc.Request) rpc.Response {
	info, err := metrics.Info()
	if err != nil {
		return rpc.NewErrorResponse(req.ID, rpc.CodeInternal, err.Error())
	}
	return success(req.ID, info)
}

func (d *Dispatcher) hostMetrics(req *rpc.Request) rpc.Response {
	mp := d.DiskRoot
	if mp == "" {
		mp = "/"
	}
	cache := d.MetricsCache
	if cache == nil {
		cache = defaultMetricsCache
	}
	return success(req.ID, cache.Sample(mp))
}
