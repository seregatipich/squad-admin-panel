package handlers

import (
	"context"
	"fmt"
	"strings"
	"time"

	"github.com/seregatipich/squad-admin-panel/apps/bridge/internal/rpc"
	"github.com/seregatipich/squad-admin-panel/apps/bridge/internal/runner"
)

// listSquadContainers returns the names of every container matching
// `squad-{uuid}` ("containers") and every RNSquadJS sidecar matching
// `rnsquadjs-{uuid}` ("sidecars"). The API uses this to detect orphan
// containers whose UUID has no row in the `servers` DB and stop+rm them.
func (d *Dispatcher) listSquadContainers(ctx context.Context, req *rpc.Request) rpc.Response {
	names, err := d.Docker.ListSquadContainers(ctx)
	if err != nil {
		return rpc.NewErrorResponse(req.ID, rpc.CodeRuntimeError, err.Error())
	}
	sidecars, err := d.Docker.ListSidecarContainers(ctx)
	if err != nil {
		return rpc.NewErrorResponse(req.ID, rpc.CodeRuntimeError, "sidecars: "+err.Error())
	}
	return success(req.ID, map[string][]string{"containers": names, "sidecars": sidecars})
}

// --- container lifecycle ---

type containerRunParams struct {
	ServerID     string `json:"server_id"`
	Image        string `json:"image"`
	GamePort     int    `json:"game_port"`
	QueryPort    int    `json:"query_port"`
	BeaconPort   int    `json:"beacon_port"`
	RCONPort     int    `json:"rcon_port"`
	MaxPlayers   int    `json:"max_players,omitempty"`
	Tickrate     int    `json:"tickrate,omitempty"`
	Multihome    string `json:"multihome,omitempty"`
	ConfigsHost  string `json:"configs_host"`
	SavedHost    string `json:"saved_host"`
	DepotVolume  string `json:"depot_volume"`
	UlimitNofile int    `json:"ulimit_nofile,omitempty"`
	// Optional resource limits; absent, null or 0 leave the limit unset.
	MemoryMB            int `json:"memory_mb,omitempty"`
	MemoryReservationMB int `json:"memory_reservation_mb,omitempty"`
	PidsLimit           int `json:"pids_limit,omitempty"`
}

func (d *Dispatcher) containerRun(ctx context.Context, req *rpc.Request) rpc.Response {
	p, bad := decodeParams[containerRunParams](req)
	if bad != nil {
		return *bad
	}
	id, err := d.Docker.Run(ctx, runner.ContainerRunSpec{
		ServerID:            p.ServerID,
		Image:               p.Image,
		GamePort:            p.GamePort,
		QueryPort:           p.QueryPort,
		BeaconPort:          p.BeaconPort,
		RCONPort:            p.RCONPort,
		MaxPlayers:          p.MaxPlayers,
		Tickrate:            p.Tickrate,
		Multihome:           p.Multihome,
		ConfigsHost:         p.ConfigsHost,
		SavedHost:           p.SavedHost,
		DepotVolume:         p.DepotVolume,
		UlimitNofile:        p.UlimitNofile,
		MemoryMB:            p.MemoryMB,
		MemoryReservationMB: p.MemoryReservationMB,
		PidsLimit:           p.PidsLimit,
	})
	if err != nil {
		return failure(req.ID, err)
	}
	return success(req.ID, map[string]string{"container_id": id, "status": "started"})
}

type containerRunRnsquadjsParams struct {
	ServerID string            `json:"server_id"`
	Env      map[string]string `json:"env"`
}

func (d *Dispatcher) containerRunRnsquadjs(ctx context.Context, req *rpc.Request) rpc.Response {
	p, bad := decodeParams[containerRunRnsquadjsParams](req)
	if bad != nil {
		return *bad
	}
	id, err := d.Docker.RunRNSquadJS(ctx, runner.RNSquadJSRunSpec{
		ServerID: p.ServerID,
		Env:      p.Env,
	})
	if err != nil {
		return failure(req.ID, err)
	}
	return success(req.ID, map[string]string{"container_id": id, "status": "started"})
}

type containerParams struct {
	Name       string `json:"name"`
	TimeoutSec int    `json:"timeout_sec,omitempty"`
}

func (d *Dispatcher) containerStart(ctx context.Context, req *rpc.Request) rpc.Response {
	p, bad := decodeParams[containerParams](req)
	if bad != nil {
		return *bad
	}
	if err := d.Docker.Start(ctx, p.Name); err != nil {
		return failure(req.ID, err)
	}
	return success(req.ID, map[string]string{"status": "started"})
}

func (d *Dispatcher) containerStop(ctx context.Context, req *rpc.Request) rpc.Response {
	p, bad := decodeParams[containerParams](req)
	if bad != nil {
		return *bad
	}
	dur := time.Duration(p.TimeoutSec) * time.Second
	if err := d.Docker.Stop(ctx, p.Name, dur); err != nil {
		return failure(req.ID, err)
	}
	return success(req.ID, map[string]string{"status": "stopped"})
}

func (d *Dispatcher) containerRm(ctx context.Context, req *rpc.Request) rpc.Response {
	p, bad := decodeParams[containerParams](req)
	if bad != nil {
		return *bad
	}
	if err := d.Docker.Rm(ctx, p.Name); err != nil {
		return failure(req.ID, err)
	}
	return success(req.ID, map[string]string{"status": "removed"})
}

func (d *Dispatcher) containerInspect(ctx context.Context, req *rpc.Request) rpc.Response {
	p, bad := decodeParams[containerParams](req)
	if bad != nil {
		return *bad
	}
	res, err := d.Docker.Inspect(ctx, p.Name)
	if err != nil {
		return failure(req.ID, err)
	}
	return success(req.ID, res)
}

func (d *Dispatcher) containerStats(ctx context.Context, req *rpc.Request) rpc.Response {
	p, bad := decodeParams[containerParams](req)
	if bad != nil {
		return *bad
	}
	res, err := d.Docker.Stats(ctx, p.Name)
	if err != nil {
		return failure(req.ID, err)
	}
	return success(req.ID, res)
}

// containerBatchParams is the container_inspect_batch / container_stats_batch
// payload: up to runner.MaxBatchContainers container names, each checked
// against the validate.ContainerName allowlist.
type containerBatchParams struct {
	Names []string `json:"names"`
}

// containerInspectBatch inspects several containers with one docker fork. The
// result lists one entry per distinct name in first-seen order; unknown
// containers are reported with state "not_found".
func (d *Dispatcher) containerInspectBatch(ctx context.Context, req *rpc.Request) rpc.Response {
	p, bad := decodeParams[containerBatchParams](req)
	if bad != nil {
		return *bad
	}
	res, err := d.Docker.InspectBatch(ctx, p.Names)
	if err != nil {
		return failure(req.ID, err)
	}
	return success(req.ID, map[string][]runner.InspectResult{"containers": res})
}

// containerStatsBatch samples several containers with one docker fork. The
// result lists one entry per distinct name in first-seen order; unknown
// containers are reported with found=false.
func (d *Dispatcher) containerStatsBatch(ctx context.Context, req *rpc.Request) rpc.Response {
	p, bad := decodeParams[containerBatchParams](req)
	if bad != nil {
		return *bad
	}
	res, err := d.Docker.StatsBatch(ctx, p.Names)
	if err != nil {
		return failure(req.ID, err)
	}
	return success(req.ID, map[string][]runner.StatsResult{"stats": res})
}

// containerLogsParams is the container_logs_follow payload. DropStderr skips
// the container's stderr instead of streaming it: the bridge reads and
// discards that pipe, saving a frame encoding and a socket write per chunk for
// a caller that only parses stdout. Since, when set, is an RFC 3339 UTC
// timestamp to resume from (validate.LogSince); Tail still bounds the replay.
type containerLogsParams struct {
	Name       string `json:"name"`
	Tail       int    `json:"tail,omitempty"`
	Since      string `json:"since,omitempty"`
	DropStderr bool   `json:"drop_stderr,omitempty"`
}

// maxConcurrentLogFollows bounds the container_logs_follow streams the bridge
// runs at once (#1298). Each one is a root `docker logs --follow` process that
// lives as long as its client stays connected; the API caps its own sockets,
// and this cap keeps any client of the socket from exhausting the host's
// processes or file descriptors.
const maxConcurrentLogFollows = 64

// logFollowSlots is a counting semaphore of maxConcurrentLogFollows slots
// shared by every connection to this bridge process.
var logFollowSlots = make(chan struct{}, maxConcurrentLogFollows)

// containerLogsFollow streams `docker logs --follow` until the container stops
// or the connection ends. Each pipe is read in fixed-size chunks that can cut a
// multi-byte character in half, so every pipe carries its incomplete tail over
// to the next chunk (utf8Carry) and the remainder is flushed once the process
// has exited; the chunks are then merged into fewer frames (frameCoalescer).
func (d *Dispatcher) containerLogsFollow(
	ctx context.Context,
	req *rpc.Request,
	onStream func(rpc.StreamFrame),
) rpc.Response {
	p, bad := decodeParams[containerLogsParams](req)
	if bad != nil {
		return *bad
	}
	select {
	case logFollowSlots <- struct{}{}:
		defer func() { <-logFollowSlots }()
	default:
		return rpc.NewErrorResponse(req.ID, rpc.CodeRuntimeError,
			fmt.Sprintf("too many concurrent log follows (limit %d)", maxConcurrentLogFollows))
	}
	newPipe := func(stream string) (push func([]byte), finish func()) {
		var carry utf8Carry
		frames := newFrameCoalescer(func(text []byte) {
			onStream(textFrame(req.ID, stream, string(text)))
		})
		return func(chunk []byte) { frames.add(carry.push(chunk)) },
			func() { frames.close(carry.flush()) }
	}
	pushStdout, finishStdout := newPipe("stdout")
	onStderr, finishStderr := newPipe("stderr")
	if p.DropStderr {
		onStderr = nil
	}
	exit, err := d.Docker.LogsFollow(ctx, p.Name, p.Tail, p.Since, pushStdout, onStderr)
	finishStdout()
	finishStderr()
	if err != nil {
		return failure(req.ID, err)
	}
	return success(req.ID, map[string]int{"exit_code": exit})
}

func (d *Dispatcher) depotUpdate(
	ctx context.Context,
	req *rpc.Request,
	onStream func(rpc.StreamFrame),
) rpc.Response {
	push := textStream(req.ID, onStream)
	exit, err := d.Docker.DepotUpdate(ctx, push("stdout"), push("stderr"))
	if err != nil {
		return rpc.NewErrorResponse(req.ID, rpc.CodeRuntimeError, err.Error())
	}
	return success(req.ID, map[string]int{"exit_code": exit})
}

// dockerPrune runs `docker system prune -af` and streams progress.
// Volumes are NOT pruned (the squad-depot volume + server data must
// survive). Caller (the API) parses the trailing "Total reclaimed
// space:" line from stdout for the final freed-bytes figure.
func (d *Dispatcher) dockerPrune(
	ctx context.Context,
	req *rpc.Request,
	onStream func(rpc.StreamFrame),
) rpc.Response {
	var stdoutBuf, stderrBuf strings.Builder
	forward := textStream(req.ID, onStream)
	push := func(stream string, sink *strings.Builder) func([]byte) {
		send := forward(stream)
		return func(chunk []byte) {
			sink.Write(chunk)
			send(chunk)
		}
	}
	exit, err := d.Docker.SystemPrune(ctx, push("stdout", &stdoutBuf), push("stderr", &stderrBuf))
	if err != nil {
		return rpc.NewErrorResponse(req.ID, rpc.CodeRuntimeError, err.Error())
	}
	reclaimed := parseReclaimed(stdoutBuf.String())
	return success(req.ID, map[string]any{
		"exit_code":       exit,
		"reclaimed_bytes": reclaimed,
		"reclaimed_human": humanReclaimed(stdoutBuf.String()),
	})
}

// parseReclaimed extracts the byte count from docker's "Total reclaimed
// space: 146.9GB" trailing line, returning 0 if not found.
func parseReclaimed(s string) int64 {
	const marker = "Total reclaimed space:"
	idx := strings.LastIndex(s, marker)
	if idx < 0 {
		return 0
	}
	tail := strings.TrimSpace(s[idx+len(marker):])
	// take just the first whitespace-separated field
	if i := strings.IndexAny(tail, " \t\r\n"); i >= 0 {
		tail = tail[:i]
	}
	n, _ := parseHumanSize(tail)
	return n
}

func humanReclaimed(s string) string {
	const marker = "Total reclaimed space:"
	idx := strings.LastIndex(s, marker)
	if idx < 0 {
		return ""
	}
	tail := strings.TrimSpace(s[idx+len(marker):])
	if i := strings.IndexAny(tail, "\r\n"); i >= 0 {
		tail = tail[:i]
	}
	return strings.TrimSpace(tail)
}

// parseHumanSize is defined later in this file (the feat-branch variant
// returning (int64, error)). The reclaimed-space parser above wraps it.
