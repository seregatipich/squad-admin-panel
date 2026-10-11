package runner

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"golang.org/x/sys/unix"

	"github.com/seregatipich/squad-admin-panel/apps/bridge/internal/validate"
)

// ErrBusy is returned when a long-running maintenance operation (depot update,
// backup run, backup restore) is refused because a conflicting one is already
// in flight in this process. Callers map it to a runtime error and may retry
// once the running operation finishes.
var ErrBusy = errors.New("operation already in progress")

// Maintenance operations that must not overlap, keyed by the resource they
// mutate: the depot update writes the squad-depot volume, while backup run and
// backup restore share the restic repository and the database/Redis state (a
// backup taken during a restore would snapshot a half-restored dataset).
const (
	exclusiveDepot  = "depot"
	exclusiveBackup = "backup"
)

var (
	exclusiveMu       sync.Mutex
	exclusiveInFlight = map[string]string{}
)

// acquireExclusive claims the exclusion group for operation and returns the
// release func. It refuses immediately with ErrBusy (naming the operation that
// holds the group) instead of queueing: these operations stream for minutes,
// so a queued caller would only hit its own timeout.
func acquireExclusive(group, operation string) (release func(), err error) {
	exclusiveMu.Lock()
	defer exclusiveMu.Unlock()
	if holder, busy := exclusiveInFlight[group]; busy {
		return nil, fmt.Errorf("%w: %s cannot start while %s is running", ErrBusy, operation, holder)
	}
	exclusiveInFlight[group] = operation
	return func() {
		exclusiveMu.Lock()
		defer exclusiveMu.Unlock()
		delete(exclusiveInFlight, group)
	}, nil
}

type DockerRunner struct {
	Bin string
	R   Runner
	// SocketRoot overrides the rnsquadjs per-server socket/config root
	// (production default validate.PanelSocketRoot). Tests point it at a
	// temp dir so ensureSidecarDir does not touch the real /run tree.
	SocketRoot string
	// SavedRoot overrides the per-server saved-data root the sidecar's Logs
	// bind is resolved under (production default validate.PanelSavedRoot).
	// Tests point it at a temp dir.
	SavedRoot string
	// ComposeDir is the panel deploy directory that holds the compose file,
	// its env files and scripts/restore.sh. The backup RPCs run `docker compose`
	// (and the restore script) from here so they inherit RESTIC_PASSWORD/
	// POSTGRES_PASSWORD from the env files instead of the bridge having to hold
	// those secrets. Empty falls back to the PANEL_COMPOSE_DIR env var; it is
	// never accepted from RPC params. Tests inject a t.TempDir.
	//
	// The compose file and env files inside it come from PANEL_COMPOSE_FILE
	// (default docker/compose.yml) and PANEL_COMPOSE_ENV_FILES (comma-separated,
	// default .env), which the install-host-bridge.sh drop-in writes: the stand
	// runs docker/compose.stand.yml with .env.stand,.release.env.
	ComposeDir string
}

func NewDocker(r Runner) *DockerRunner {
	return &DockerRunner{Bin: "docker", R: r}
}

type ContainerRunSpec struct {
	ServerID     string
	Image        string
	GamePort     int
	QueryPort    int
	BeaconPort   int
	RCONPort     int
	MaxPlayers   int
	Tickrate     int
	Multihome    string
	ConfigsHost  string
	SavedHost    string
	DepotVolume  string
	UlimitNofile int
	// MemoryMB is the hard memory limit in MiB (`--memory`, swap disabled so
	// the limit is the real ceiling). MemoryReservationMB is the soft limit
	// (`--memory-reservation`) the kernel reclaims towards under host memory
	// pressure. PidsLimit caps the container's processes and threads
	// (`--pids-limit`). Zero leaves the respective limit unset (unlimited),
	// which keeps the behaviour of callers that predate these fields.
	MemoryMB            int
	MemoryReservationMB int
	PidsLimit           int
}

// Run starts the squad-server container for spec.ServerID and returns its
// container id. Every field is validated against the bridge allowlists before
// a docker argument is built.
func (d *DockerRunner) Run(ctx context.Context, spec ContainerRunSpec) (string, error) {
	if err := validate.ServerUUID(spec.ServerID); err != nil {
		return "", err
	}
	if err := validate.ContainerImage(spec.Image); err != nil {
		return "", err
	}
	name := "squad-" + spec.ServerID
	if err := validate.ContainerName(name); err != nil {
		return "", err
	}
	configsHost, err := validate.ServerConfigsMount(spec.ConfigsHost, spec.ServerID)
	if err != nil {
		return "", fmt.Errorf("configs mount: %w", err)
	}
	savedHost, err := validate.ServerSavedMount(spec.SavedHost, spec.ServerID)
	if err != nil {
		return "", fmt.Errorf("saved mount: %w", err)
	}
	if spec.DepotVolume != validate.DepotVolumeName {
		return "", fmt.Errorf("%w: depot volume %q not in allowlist", validate.ErrForbidden, spec.DepotVolume)
	}
	for _, port := range []struct {
		name  string
		value int
	}{
		{"game", spec.GamePort},
		{"query", spec.QueryPort},
		{"beacon", spec.BeaconPort},
		{"rcon", spec.RCONPort},
	} {
		if err := validate.ServerPort(port.value); err != nil {
			return "", fmt.Errorf("%s port: %w", port.name, err)
		}
	}
	if err := validate.ServerMemoryMB("memory limit", spec.MemoryMB); err != nil {
		return "", err
	}
	if err := validate.ServerMemoryMB("memory reservation", spec.MemoryReservationMB); err != nil {
		return "", err
	}
	if spec.MemoryMB != 0 && spec.MemoryReservationMB > spec.MemoryMB {
		return "", fmt.Errorf("%w: %w: memory reservation %d MiB exceeds memory limit %d MiB",
			validate.ErrForbidden, validate.ErrInvalidArgs, spec.MemoryReservationMB, spec.MemoryMB)
	}
	if err := validate.ServerPidsLimit(spec.PidsLimit); err != nil {
		return "", err
	}
	if spec.UlimitNofile <= 0 {
		spec.UlimitNofile = 65536
	}
	if spec.Multihome == "" {
		spec.Multihome = "0.0.0.0"
	}
	if err := validate.Multihome(spec.Multihome); err != nil {
		return "", err
	}
	if spec.MaxPlayers <= 0 {
		spec.MaxPlayers = 100
	}
	if spec.Tickrate <= 0 {
		spec.Tickrate = 50
	}
	// The entrypoint needs to chown the bind-mount targets as root before
	// dropping to uid 1001, so --user is set via the squad-server
	// entrypoint itself (runuser), NOT the docker --user flag.
	// Rootfs must be writable because runc creates mount points for the
	// bind mounts inside it before the container process starts.
	//
	// Capabilities are dropped to what the root entrypoint needs before it
	// drops to uid 1001 (docker/squad-server-entrypoint.sh): CHOWN,
	// DAC_OVERRIDE and FOWNER for `chown -R` / `chmod` over the bind mounts,
	// SETUID/SETGID for runuser, and KILL so tini (root, PID 1) can forward
	// SIGTERM to the uid-1001 game process on `docker stop`. The game process
	// itself runs unprivileged, so every capability is lost at the uid switch.
	args := []string{
		"run", "-d",
		"--pull", "never",
		"--name", name,
		"--restart", "unless-stopped",
		"--network", "host",
		"--cap-drop", "ALL",
		"--cap-add", "CHOWN",
		"--cap-add", "DAC_OVERRIDE",
		"--cap-add", "FOWNER",
		"--cap-add", "SETUID",
		"--cap-add", "SETGID",
		"--cap-add", "KILL",
		"--security-opt", "no-new-privileges",
	}
	args = append(args, containerLogRotationArgs...)
	// Limits are validated integers formatted here, never caller text. The
	// swap limit equals the memory limit: without it docker lets the container
	// swap up to twice the limit, which turns an out-of-memory kill into host
	// swap thrash.
	if spec.MemoryMB != 0 {
		args = append(args,
			"--memory", fmt.Sprintf("%dm", spec.MemoryMB),
			"--memory-swap", fmt.Sprintf("%dm", spec.MemoryMB),
		)
	}
	if spec.MemoryReservationMB != 0 {
		args = append(args, "--memory-reservation", fmt.Sprintf("%dm", spec.MemoryReservationMB))
	}
	if spec.PidsLimit != 0 {
		args = append(args, "--pids-limit", strconv.Itoa(spec.PidsLimit))
	}
	args = append(args,
		"-v", spec.DepotVolume+":/squad:ro",
		"-v", configsHost+":/squad/SquadGame/ServerConfig:rw",
		"-v", savedHost+":/squad/SquadGame/Saved:rw",
		"--ulimit", fmt.Sprintf("nofile=%d:%d", spec.UlimitNofile, spec.UlimitNofile),
		"--label", "panel.server_id="+spec.ServerID,
		"--label", "panel.kind=squad-server",
		spec.Image,
	)
	squadArgs := []string{
		"RANDOM=ALWAYS",
		fmt.Sprintf("Port=%d", spec.GamePort),
		fmt.Sprintf("QueryPort=%d", spec.QueryPort),
		fmt.Sprintf("BeaconPort=%d", spec.BeaconPort),
		fmt.Sprintf("RCONIP=%s", spec.Multihome),
		fmt.Sprintf("RCONPORT=%d", spec.RCONPort),
		fmt.Sprintf("FIXEDMAXPLAYERS=%d", spec.MaxPlayers),
		fmt.Sprintf("FIXEDMAXTICKRATE=%d", spec.Tickrate),
		fmt.Sprintf("MULTIHOME=%s", spec.Multihome),
		"-log",
	}
	args = append(args, squadArgs...)
	var out string
	// `docker run` failing at the OCI-runtime-create stage (the class this
	// retries) can leave a stale Created-but-never-started container holding
	// `name`; a bare retry would then fail with "name already in use" instead
	// of recovering. beforeRetry clears it the same way the operator's manual
	// force-stop did (best-effort: Rm already tolerates "no such container").
	beforeRetry := func() {
		_, _, _, _ = d.R.Run(ctx, d.Bin, []string{"rm", "-f", name}, nil)
	}
	err = retryTransientDockerFailures(ctx, beforeRetry, func() error {
		so, se, exit, runErr := d.R.Run(ctx, d.Bin, args, nil)
		out = strings.TrimSpace(string(so))
		if runErr != nil {
			return runErr
		}
		if exit != 0 {
			return fmt.Errorf("docker run exit %d: %s", exit, strings.TrimSpace(string(se)))
		}
		return nil
	})
	return out, err
}

// transientDockerRunErrorMarker matches the OCI-runtime/containerd mount
// error class documented in #266: a containerd/overlay2 race can transiently
// block container creation with an EROFS error on the auto-created bind
// mountpoint ("make mountpoint ... read-only file system"). It was observed
// on both `docker start` (existing container) and `docker run` (fresh
// container, different overlay2 layer each time), and cleared on its own
// within a few minutes. "read-only file system" is specific enough in this
// context (docker start/run stderr) not to collide with unrelated failures;
// retrying a bounded number of times turns a short-lived instance of it into
// an invisible blip instead of requiring an operator to notice and manually
// force-stop + retry.
const transientDockerRunErrorMarker = "read-only file system"

func isTransientDockerRunError(err error) bool {
	return err != nil && strings.Contains(strings.ToLower(err.Error()), transientDockerRunErrorMarker)
}

// retryTransientDockerRunAttempts and retryTransientDockerRunBackoff bound
// the extra latency retries can add: the bridge-client RPC timeouts for
// container_start/container_run are 30s/60s (packages/bridge-client/src/client.ts),
// so the total added sleep (1s+2s=3s here) must stay comfortably under that,
// leaving headroom for the docker command's own execution time.
const retryTransientDockerRunAttempts = 3

var retryTransientDockerRunBackoff = []time.Duration{time.Second, 2 * time.Second}

// retryTransientDockerFailures runs op up to retryTransientDockerRunAttempts
// times, retrying only while op's error matches isTransientDockerRunError.
// beforeRetry (may be nil) runs before each retry, e.g. to clear a
// partially-created container left behind by the failed attempt. Context
// cancellation aborts the wait between attempts immediately.
func retryTransientDockerFailures(ctx context.Context, beforeRetry func(), op func() error) error {
	var err error
	for attempt := 0; attempt < retryTransientDockerRunAttempts; attempt++ {
		err = op()
		if !isTransientDockerRunError(err) {
			return err
		}
		if attempt >= len(retryTransientDockerRunBackoff) {
			break
		}
		if beforeRetry != nil {
			beforeRetry()
		}
		select {
		case <-ctx.Done():
			return err
		case <-time.After(retryTransientDockerRunBackoff[attempt]):
		}
	}
	return err
}

// sidecarUID is the unprivileged uid the rnsquadjs sidecar runs as. The
// per-server socket dir must be owned by it so the sidecar can create
// rcon.sock inside the read-only container.
const sidecarUID = 1001

// sidecarSockModeRaw is the raw syscall mode for the only sidecar-writable
// level: group rwx, nothing for others. No setgid: the panel-host-bridge
// systemd unit runs with RestrictSUIDSGID=yes, which makes the kernel reject
// (EPERM) any mkdir/chmod/open whose mode argument carries S_ISUID or
// S_ISGID — unconditionally, on the raw mode bits alone, before the syscall
// even resolves the path (see docker_test.go's ...NoSetuidOrSetgid test and
// #267). Setgid was never load-bearing here anyway: this dir is Fchowned
// straight to sidecarUID, and rcon.sock is created by the sidecar itself
// (docker --user 1001:1001), so the file's group already matches without
// needing kernel inheritance from the parent.
const sidecarSockModeRaw uint32 = 0o0770

// sidecarServerDirModeRaw is the raw syscall mode for the per-server parent
// dir holding the host-authored config.json: group r-x, no group write, no
// setgid (see sidecarSockModeRaw for why). It stays root-owned (never
// chowned) so the sidecar (uid 1001) cannot rewrite config.json through the
// rw bind; only the nested sock subdir is sidecar-writable. Every writer of
// this directory (this bridge process and the API's writeSidecarConfig) runs
// as root, so group inheritance was never needed for consistent ownership
// either.
const sidecarServerDirModeRaw uint32 = 0o0750

// allowedSidecarEnv is the exhaustive set of environment keys the API may
// pass through to the rnsquadjs sidecar. A compromised API container cannot
// inject loader/runtime overrides (LD_PRELOAD, NODE_OPTIONS, ...) because the
// bridge drops any key outside this allowlist before composing docker args.
var allowedSidecarEnv = map[string]struct{}{
	"SERVER_ID":           {},
	"LOG_FILE":            {},
	"PANEL_BRIDGE_MODE":   {},
	"PANEL_BRIDGE_SOCKET": {},
	"REDIS_URL":           {},
}

// RNSquadJSRunSpec describes a per-server rnsquadjs sidecar launch.
type RNSquadJSRunSpec struct {
	ServerID string            `json:"server_id"`
	Env      map[string]string `json:"env"`
}

// validateSidecarEnv enforces the env allowlist and rejects keys or values
// that could break out of a single `-e KEY=VALUE` docker token. '=' is barred
// in keys only; values legitimately carry ':' '/' '@' (e.g. a redis URL).
func validateSidecarEnv(env map[string]string) error {
	for key, value := range env {
		if key == "" {
			return fmt.Errorf("%w: empty sidecar env key", validate.ErrForbidden)
		}
		if _, ok := allowedSidecarEnv[key]; !ok {
			return fmt.Errorf("%w: sidecar env key %q not in allowlist", validate.ErrForbidden, key)
		}
		if strings.ContainsAny(key, "=\x00\n\r") {
			return fmt.Errorf("%w: sidecar env key %q contains a forbidden character", validate.ErrForbidden, key)
		}
		if strings.ContainsAny(value, "\x00\n\r") {
			return fmt.Errorf("%w: sidecar env value for %q contains a forbidden character", validate.ErrForbidden, key)
		}
	}
	return nil
}

// socketRoot returns the configured rnsquadjs socket/config root, defaulting
// to the production constant when SocketRoot is unset.
func (d *DockerRunner) socketRoot() string {
	if d.SocketRoot != "" {
		return d.SocketRoot
	}
	return validate.PanelSocketRoot
}

// containerLogRotationArgs caps the json-file logs of every container the
// bridge starts with `docker run`, matching the compose services' x-logging
// (10 MiB x 5 files). Without it the host's default unbounded json-file
// driver lets a long-running game server fill the disk. Docker applies log
// options at container creation, so existing containers keep their old
// settings until they are recreated.
var containerLogRotationArgs = []string{
	"--log-driver", "json-file",
	"--log-opt", "max-size=10m",
	"--log-opt", "max-file=5",
}

func (d *DockerRunner) composeRNSquadJSArgs(spec RNSquadJSRunSpec) ([]string, error) {
	if err := validate.ServerUUID(spec.ServerID); err != nil {
		return nil, err
	}
	name := "rnsquadjs-" + spec.ServerID
	if err := validate.ContainerName(name); err != nil {
		return nil, err
	}
	if err := validateSidecarEnv(spec.Env); err != nil {
		return nil, err
	}
	serverDir := d.socketRoot() + "/" + spec.ServerID
	logsBind := d.sidecarLogsDir(spec.ServerID) + ":/squad/Logs:ro"
	socketBind := fmt.Sprintf("%s/sock:/run/panelBridge:rw", serverDir)
	configBind := fmt.Sprintf("%s/config.json:/app/config.json:ro", serverDir)

	args := []string{
		"run", "-d",
		"--pull", "never",
		"--name", name,
		"--label", "panel.server_id=" + spec.ServerID,
		"--label", "panel.kind=rnsquadjs",
		// Spares a stopped sidecar (and so its --pull never image) from
		// SystemPrune's label!=panel.preserve=true filter.
		"--label", "panel.preserve=true",
		"--network", "host",
		"--user", "1001:1001",
		"--read-only",
		// The sidecar (node, uid 1001) needs no capabilities at all.
		"--cap-drop", "ALL",
		"--security-opt", "no-new-privileges",
		"--pids-limit", "512",
		"--restart", "unless-stopped",
		"-v", logsBind,
		"-v", socketBind,
		"-v", configBind,
	}
	args = append(args, containerLogRotationArgs...)
	keys := make([]string, 0, len(spec.Env))
	for k := range spec.Env {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	for _, k := range keys {
		args = append(args, "-e", fmt.Sprintf("%s=%s", k, spec.Env[k]))
	}
	args = append(args, validate.RNSquadJSImage)
	return args, nil
}

// savedRoot returns the configured per-server saved-data root, defaulting to
// the production constant when SavedRoot is unset.
func (d *DockerRunner) savedRoot() string {
	if d.SavedRoot != "" {
		return d.SavedRoot
	}
	return validate.PanelSavedRoot
}

// sidecarLogsComponents is the path of the Squad Logs directory below
// <savedRoot>/<serverID>, one component per element. <serverID> is mounted at
// /squad/SquadGame/Saved in the game container, so Squad's own Saved/Logs is
// <serverID>/Logs on the host (#100).
var sidecarLogsComponents = []string{validate.SquadLogsDirName}

// sidecarLogsDir is the host directory bound read-only at /squad/Logs.
func (d *DockerRunner) sidecarLogsDir(serverID string) string {
	return d.savedRoot() + "/" + serverID + "/" + strings.Join(sidecarLogsComponents, "/")
}

// ensureSidecarLogsDir verifies that every component of the sidecar's Logs
// bind source below the saved root — <id>, Logs — is a
// real directory, never a symlink. That tree is owned by the game server
// (uid 1001, which runs third-party mods), and docker (root) resolves
// symlinks in a bind source, so a planted symlink would otherwise mount an
// arbitrary host directory into the sidecar. Each level is opened
// O_NOFOLLOW|O_DIRECTORY relative to its parent fd; a missing level is
// created (0o755, chowned to the game uid) instead of being left for docker
// to create through whatever the path resolves to. The saved root itself is
// root-owned and may legitimately be reached through a symlink (hosts link
// /var/lib/squad-panel to their data directory), so it is opened normally.
//
// The residual check-to-bind race (a swap after this verification but before
// dockerd resolves the path) can at worst expose, read-only, a directory the
// uid-1001 process could already read.
func (d *DockerRunner) ensureSidecarLogsDir(serverID string) error {
	root := d.savedRoot()
	rootFd, err := unix.Open(root, unix.O_RDONLY|unix.O_DIRECTORY|unix.O_CLOEXEC, 0)
	if err != nil {
		return fmt.Errorf("open saved root %q: %w", root, err)
	}
	parentFd := rootFd
	defer func() { unix.Close(parentFd) }()
	for _, name := range append([]string{serverID}, sidecarLogsComponents...) {
		fd, err := openOrCreateGameDir(parentFd, name)
		if err != nil {
			return err
		}
		unix.Close(parentFd)
		parentFd = fd
	}
	return nil
}

// openOrCreateGameDir opens name under parentFd as a real directory
// (O_NOFOLLOW|O_DIRECTORY), creating it first when absent. A created
// directory is chowned to the game uid so the game server can write into it;
// a non-root caller (dev/test) hits EPERM, which is tolerated.
func openOrCreateGameDir(parentFd int, name string) (int, error) {
	const flags = unix.O_RDONLY | unix.O_NOFOLLOW | unix.O_DIRECTORY | unix.O_CLOEXEC
	fd, err := unix.Openat(parentFd, name, flags, 0)
	if errors.Is(err, unix.ENOENT) {
		if mkErr := unix.Mkdirat(parentFd, name, 0o755); mkErr != nil && !errors.Is(mkErr, unix.EEXIST) {
			return -1, fmt.Errorf("create logs dir component %q: %w", name, mkErr)
		}
		fd, err = unix.Openat(parentFd, name, flags, 0)
		if err == nil {
			if chErr := unix.Fchown(fd, sidecarUID, sidecarUID); chErr != nil && !(errors.Is(chErr, unix.EPERM) && os.Geteuid() != 0) {
				unix.Close(fd)
				return -1, fmt.Errorf("chown logs dir component %q: %w", name, chErr)
			}
		}
	}
	if err != nil {
		return -1, forbidNonDir("sidecar logs path", name, err)
	}
	return fd, nil
}

// ensureSidecarDir builds the two-level per-server tree the sidecar needs:
//
//	{root}/{id}/       0o0750, root-owned      — holds host-authored config.json
//	{root}/{id}/sock/  0o0770, chown uid 1001  — the only sidecar-writable level
//
// Splitting the levels keeps config.json out of any sidecar-writable mount: the
// container sees {id}/sock bound rw at /run/panelBridge and config.json bound
// :ro, so a compromised sidecar cannot rewrite the host config. In production
// the per-server parent additionally must resolve under PanelSocketRoot; the
// check is skipped when SocketRoot is test-overridden to a temp dir.
//
// Every mutation is anchored to a verified file descriptor, never a reusable
// path string. The root is opened O_NOFOLLOW|O_DIRECTORY, each level is created
// with Mkdirat and reopened O_NOFOLLOW|O_DIRECTORY relative to its parent fd,
// and chmod/chown run as Fchmod/Fchown on that fd. A racer with rename access
// to the parents (the API container bind-mounts the tree rw as uid 0)
// therefore cannot swap a verified directory for a symlink between the check
// and the privileged chmod/chown: a swapped-in symlink makes the O_NOFOLLOW
// reopen fail closed with ELOOP/ENOTDIR.
func (d *DockerRunner) ensureSidecarDir(serverID string) error {
	root := d.socketRoot()
	if d.SocketRoot == "" {
		if _, err := validate.PanelSocketPath(root + "/" + serverID); err != nil {
			return err
		}
	}
	rootFd, err := unix.Open(root, unix.O_RDONLY|unix.O_NOFOLLOW|unix.O_DIRECTORY|unix.O_CLOEXEC, 0)
	if err != nil {
		return forbidNonDir("sidecar root", root, err)
	}
	defer unix.Close(rootFd)

	idFd, err := openVerifiedSidecarDir(rootFd, serverID, sidecarServerDirModeRaw, false)
	if err != nil {
		return err
	}
	defer unix.Close(idFd)

	sockFd, err := openVerifiedSidecarDir(idFd, "sock", sidecarSockModeRaw, true)
	if err != nil {
		return err
	}
	return unix.Close(sockFd)
}

// openVerifiedSidecarDir creates name under parentFd (tolerating an existing
// entry), reopens it O_NOFOLLOW|O_DIRECTORY relative to parentFd so a planted
// symlink fails closed, then forces the exact mode with Fchmod (Mkdirat honours
// the umask, which strips group/other bits down from what's requested — the
// Fchmod re-asserts the exact target mode). mode must never carry S_ISUID or
// S_ISGID: the panel-host-bridge systemd unit's RestrictSUIDSGID=yes makes
// Mkdirat/Fchmod reject those bits with EPERM outright (see sidecarSockModeRaw).
// When chownToSidecar it Fchowns the inode to the sidecar uid; a non-root
// caller (dev/test) hits EPERM, tolerated because a non-root bridge cannot
// drive containers anyway. Returns the open fd; the caller owns closing it.
func openVerifiedSidecarDir(parentFd int, name string, mode uint32, chownToSidecar bool) (int, error) {
	if err := unix.Mkdirat(parentFd, name, mode); err != nil && !errors.Is(err, unix.EEXIST) {
		return -1, fmt.Errorf("create sidecar dir %q: %w", name, err)
	}
	fd, err := unix.Openat(parentFd, name, unix.O_RDONLY|unix.O_NOFOLLOW|unix.O_DIRECTORY|unix.O_CLOEXEC, 0)
	if err != nil {
		return -1, forbidNonDir("sidecar path", name, err)
	}
	if err := unix.Fchmod(fd, mode); err != nil {
		unix.Close(fd)
		return -1, fmt.Errorf("chmod sidecar dir %q: %w", name, err)
	}
	if !chownToSidecar {
		return fd, nil
	}
	if err := unix.Fchown(fd, sidecarUID, -1); err != nil {
		if errors.Is(err, unix.EPERM) && os.Geteuid() != 0 {
			return fd, nil
		}
		unix.Close(fd)
		return -1, fmt.Errorf("chown sidecar dir %q: %w", name, err)
	}
	return fd, nil
}

// forbidNonDir maps the "not a real directory" open failures (a planted
// symlink yields ELOOP under O_NOFOLLOW; a non-directory yields ENOTDIR under
// O_DIRECTORY) onto validate.ErrForbidden so callers can match the policy
// error, and wraps any other open failure verbatim.
func forbidNonDir(what, path string, err error) error {
	if errors.Is(err, unix.ELOOP) || errors.Is(err, unix.ENOTDIR) {
		return fmt.Errorf("%w: %s %q is not a real directory", validate.ErrForbidden, what, path)
	}
	return fmt.Errorf("open %s %q: %w", what, path, err)
}

func (d *DockerRunner) RunRNSquadJS(ctx context.Context, spec RNSquadJSRunSpec) (string, error) {
	args, err := d.composeRNSquadJSArgs(spec)
	if err != nil {
		return "", err
	}
	if err := d.ensureSidecarDir(spec.ServerID); err != nil {
		return "", err
	}
	if err := d.ensureSidecarLogsDir(spec.ServerID); err != nil {
		return "", err
	}
	// config.json is rendered by the API into the (root-owned) server dir. If it
	// is absent when docker runs the :ro bind, docker (root) silently creates a
	// DIRECTORY at the bind source, so fail loudly before launching the sidecar.
	//
	// This check stays a path-based Lstat (not fd-anchored) on purpose: unlike
	// the chmod/chown in ensureSidecarDir it drives no privileged mutation, so
	// the surviving check-to-bind race is non-escalating. The config content is
	// API-supplied by design, and the worst a delete race can do is let docker
	// create an empty dir at the bind source, which the sidecar entrypoint
	// rejects so the container exits — a nuisance, never a privilege escalation.
	configPath := d.socketRoot() + "/" + spec.ServerID + "/config.json"
	if info, err := os.Lstat(configPath); err != nil || !info.Mode().IsRegular() {
		return "", fmt.Errorf("config.json not rendered for %s", spec.ServerID)
	}
	so, se, exit, err := d.R.Run(ctx, d.Bin, args, nil)
	if err != nil {
		return strings.TrimSpace(string(so)), err
	}
	if exit != 0 {
		return strings.TrimSpace(string(so)), fmt.Errorf("docker run rnsquadjs exit %d: %s", exit, strings.TrimSpace(string(se)))
	}
	return strings.TrimSpace(string(so)), nil
}

func (d *DockerRunner) Start(ctx context.Context, name string) error {
	if err := validate.ContainerName(name); err != nil {
		return err
	}
	return retryTransientDockerFailures(ctx, nil, func() error {
		_, se, exit, err := d.R.Run(ctx, d.Bin, []string{"start", name}, nil)
		if err != nil {
			return err
		}
		if exit != 0 {
			return fmt.Errorf("docker start exit %d: %s", exit, strings.TrimSpace(string(se)))
		}
		return nil
	})
}

func (d *DockerRunner) Stop(ctx context.Context, name string, timeout time.Duration) error {
	if err := validate.ContainerName(name); err != nil {
		return err
	}
	secs := int(timeout.Seconds())
	if secs <= 0 {
		secs = 60
	}
	_, se, exit, err := d.R.Run(ctx, d.Bin, []string{"stop", "--time", fmt.Sprintf("%d", secs), name}, nil)
	if err != nil {
		return err
	}
	if exit != 0 {
		msg := strings.TrimSpace(string(se))
		if strings.Contains(strings.ToLower(msg), "no such container") {
			return nil
		}
		return fmt.Errorf("docker stop exit %d: %s", exit, msg)
	}
	return nil
}

func (d *DockerRunner) Rm(ctx context.Context, name string) error {
	if err := validate.ContainerName(name); err != nil {
		return err
	}
	_, se, exit, err := d.R.Run(ctx, d.Bin, []string{"rm", "-f", name}, nil)
	if err != nil {
		return err
	}
	if exit != 0 {
		msg := strings.TrimSpace(string(se))
		if strings.Contains(strings.ToLower(msg), "no such container") {
			return nil
		}
		return fmt.Errorf("docker rm exit %d: %s", exit, msg)
	}
	return nil
}

type InspectResult struct {
	Name       string `json:"name"`
	State      string `json:"state"`
	Running    bool   `json:"running"`
	Pid        int    `json:"pid"`
	StartedAt  string `json:"started_at"`
	FinishedAt string `json:"finished_at"`
	ExitCode   int    `json:"exit_code"`
	// OOMKilled is docker's State.OOMKilled: the kernel OOM killer ended
	// the container's main process.
	OOMKilled bool `json:"oom_killed"`
	// Error is docker's State.Error (e.g. a failed start), omitted when empty.
	Error      string            `json:"error,omitempty"`
	Image      string            `json:"image"`
	RestartCnt int               `json:"restart_count"`
	Labels     map[string]string `json:"labels"`
}

func (d *DockerRunner) Inspect(ctx context.Context, name string) (*InspectResult, error) {
	if err := validate.ContainerName(name); err != nil {
		return nil, err
	}
	so, se, exit, err := d.R.Run(ctx, d.Bin,
		[]string{"inspect", "--format={{json .}}", name}, nil)
	if err != nil {
		return nil, err
	}
	if exit != 0 {
		msg := strings.TrimSpace(string(se))
		lower := strings.ToLower(msg)
		if strings.Contains(lower, "no such object") || strings.Contains(lower, "no such container") {
			return &InspectResult{Name: name, State: "not_found", Running: false}, nil
		}
		return nil, fmt.Errorf("docker inspect exit %d: %s", exit, msg)
	}
	out := string(so)
	var raw struct {
		Name  string `json:"Name"`
		State struct {
			Status     string `json:"Status"`
			Running    bool   `json:"Running"`
			Pid        int    `json:"Pid"`
			ExitCode   int    `json:"ExitCode"`
			OOMKilled  bool   `json:"OOMKilled"`
			Error      string `json:"Error"`
			StartedAt  string `json:"StartedAt"`
			FinishedAt string `json:"FinishedAt"`
		} `json:"State"`
		Config struct {
			Image  string            `json:"Image"`
			Labels map[string]string `json:"Labels"`
		} `json:"Config"`
		RestartCount int `json:"RestartCount"`
	}
	if err := json.Unmarshal([]byte(out), &raw); err != nil {
		return nil, fmt.Errorf("parse inspect: %w", err)
	}
	return &InspectResult{
		Name:       strings.TrimPrefix(raw.Name, "/"),
		State:      raw.State.Status,
		Running:    raw.State.Running,
		Pid:        raw.State.Pid,
		StartedAt:  raw.State.StartedAt,
		FinishedAt: raw.State.FinishedAt,
		ExitCode:   raw.State.ExitCode,
		OOMKilled:  raw.State.OOMKilled,
		Error:      raw.State.Error,
		Image:      raw.Config.Image,
		RestartCnt: raw.RestartCount,
		Labels:     raw.Config.Labels,
	}, nil
}

type StatsResult struct {
	Name          string  `json:"name"`
	Found         bool    `json:"found"`
	CPUPercent    float64 `json:"cpu_percent"`
	MemUsedBytes  int64   `json:"mem_used_bytes"`
	MemLimitBytes int64   `json:"mem_limit_bytes"`
	MemPercent    float64 `json:"mem_percent"`
	Pids          int     `json:"pids"`
	SampledAt     string  `json:"sampled_at"`
}

func (d *DockerRunner) Stats(ctx context.Context, name string) (*StatsResult, error) {
	if err := validate.ContainerName(name); err != nil {
		return nil, err
	}
	so, se, exit, err := d.R.Run(ctx, d.Bin,
		[]string{"stats", "--no-stream", "--format", "{{json .}}", name}, nil)
	if err != nil {
		return nil, err
	}
	if exit != 0 {
		msg := strings.TrimSpace(string(se))
		if strings.Contains(msg, "No such container") || strings.Contains(msg, "no such container") {
			return &StatsResult{Name: name, Found: false}, nil
		}
		return nil, fmt.Errorf("docker stats exit %d: %s", exit, msg)
	}
	line := strings.TrimSpace(string(so))
	if line == "" {
		return &StatsResult{Name: name, Found: false}, nil
	}
	var raw struct {
		Name     string `json:"Name"`
		CPUPerc  string `json:"CPUPerc"`
		MemUsage string `json:"MemUsage"`
		MemPerc  string `json:"MemPerc"`
		PIDs     string `json:"PIDs"`
	}
	if err := json.Unmarshal([]byte(line), &raw); err != nil {
		return nil, fmt.Errorf("parse stats: %w", err)
	}
	cpu, _ := parsePercent(raw.CPUPerc)
	memPct, _ := parsePercent(raw.MemPerc)
	used, limit := parseMemUsage(raw.MemUsage)
	var pids int
	_, _ = fmt.Sscanf(raw.PIDs, "%d", &pids)
	return &StatsResult{
		Name:          strings.TrimPrefix(raw.Name, "/"),
		Found:         true,
		CPUPercent:    cpu,
		MemUsedBytes:  used,
		MemLimitBytes: limit,
		MemPercent:    memPct,
		Pids:          pids,
		SampledAt:     time.Now().UTC().Format(time.RFC3339),
	}, nil
}

func parsePercent(s string) (float64, error) {
	s = strings.TrimSpace(strings.TrimSuffix(s, "%"))
	if s == "" || s == "--" {
		return 0, nil
	}
	var f float64
	_, err := fmt.Sscanf(s, "%f", &f)
	return f, err
}

func parseMemUsage(s string) (int64, int64) {
	parts := strings.SplitN(s, "/", 2)
	if len(parts) != 2 {
		return 0, 0
	}
	return parseSize(strings.TrimSpace(parts[0])), parseSize(strings.TrimSpace(parts[1]))
}

func parseSize(s string) int64 {
	if s == "" {
		return 0
	}
	var n float64
	var unit string
	_, err := fmt.Sscanf(s, "%f%s", &n, &unit)
	if err != nil {
		return 0
	}
	unit = strings.ToUpper(strings.TrimSpace(unit))
	mul := int64(1)
	switch unit {
	case "B":
		mul = 1
	case "KB":
		mul = 1000
	case "KIB":
		mul = 1024
	case "MB":
		mul = 1000 * 1000
	case "MIB":
		mul = 1024 * 1024
	case "GB":
		mul = 1000 * 1000 * 1000
	case "GIB":
		mul = 1024 * 1024 * 1024
	case "TB":
		mul = 1000 * 1000 * 1000 * 1000
	case "TIB":
		mul = 1024 * 1024 * 1024 * 1024
	}
	return int64(n * float64(mul))
}

// LogsFollowMaxTail caps the backfill a log follow may request; the API
// clamps ?lines= to the same bound.
const LogsFollowMaxTail = 5000

// LogsFollow streams `docker logs --follow` for a panel container. --tail is
// always passed: tail<=0 means "no backfill" (never the whole history) and
// values above LogsFollowMaxTail are clamped.
func (d *DockerRunner) LogsFollow(
	ctx context.Context,
	name string,
	tail int,
	onStdout, onStderr func([]byte),
) (int, error) {
	if err := validate.ContainerName(name); err != nil {
		return 0, err
	}
	tail = max(0, min(tail, LogsFollowMaxTail))
	args := []string{"logs", "--follow", "--timestamps", "--tail", strconv.Itoa(tail), name}
	return d.R.Stream(ctx, d.Bin, args, nil, onStdout, onStderr)
}

func (d *DockerRunner) VolumeEnsure(ctx context.Context, name string) error {
	if name != validate.DepotVolumeName {
		return fmt.Errorf("%w: volume %q not in allowlist", validate.ErrForbidden, name)
	}
	_, _, exit, err := d.R.Run(ctx, d.Bin, []string{"volume", "inspect", name}, nil)
	if err != nil {
		return err
	}
	if exit == 0 {
		return nil
	}
	_, se, exit2, err := d.R.Run(ctx, d.Bin, []string{"volume", "create", name}, nil)
	if err != nil {
		return err
	}
	if exit2 != 0 {
		return fmt.Errorf("docker volume create exit %d: %s", exit2, strings.TrimSpace(string(se)))
	}
	return nil
}

// DepotUpdate runs the depot-init job that updates the squad-depot volume via
// steamcmd and streams its output. Only one update may run at a time: a second
// call is refused with ErrBusy because two steamcmd processes would write the
// same volume.
func (d *DockerRunner) DepotUpdate(
	ctx context.Context,
	onStdout, onStderr func([]byte),
) (int, error) {
	release, err := acquireExclusive(exclusiveDepot, "depot_update")
	if err != nil {
		return 0, err
	}
	defer release()
	if err := d.VolumeEnsure(ctx, validate.DepotVolumeName); err != nil {
		return 0, err
	}
	var nonce [4]byte
	if _, err := rand.Read(nonce[:]); err != nil {
		return 0, fmt.Errorf("depot job name: %w", err)
	}
	jobName := fmt.Sprintf("squad-depot-init-%s-%s", time.Now().UTC().Format("20060102150405"), hex.EncodeToString(nonce[:]))
	if err := validate.ContainerName(jobName); err != nil {
		return 0, err
	}
	args := []string{
		"run", "--rm",
		"--name", jobName,
		"-v", validate.DepotVolumeName + ":/depot:rw",
		"--label", "panel.kind=depot-init",
		validate.DepotInitImage,
	}
	return d.R.Stream(ctx, d.Bin, args, nil, onStdout, onStderr)
}

// ListSquadContainers returns the names of every container whose name
// matches the per-server `squad-{uuid}` regex, regardless of running
// state (so the API can detect orphans whose UUID is no longer in DB).
func (d *DockerRunner) ListSquadContainers(ctx context.Context) ([]string, error) {
	return d.listContainersNamed(ctx, "squad-")
}

// ListSidecarContainers returns the names of every RNSquadJS sidecar
// container (`rnsquadjs-{uuid}`), regardless of running state, so the API
// can remove a sidecar whose server no longer exists.
func (d *DockerRunner) ListSidecarContainers(ctx context.Context) ([]string, error) {
	return d.listContainersNamed(ctx, "rnsquadjs-")
}

// listContainersNamed lists every container whose name starts with prefix
// and passes the strict validate.ContainerName allowlist.
func (d *DockerRunner) listContainersNamed(ctx context.Context, prefix string) ([]string, error) {
	so, se, exit, err := d.R.Run(ctx, d.Bin,
		[]string{"ps", "-a", "--no-trunc", "--filter", "name=^" + prefix, "--format", "{{.Names}}"}, nil)
	if err != nil {
		return nil, err
	}
	if exit != 0 {
		return nil, fmt.Errorf("docker ps failed: %s", strings.TrimSpace(string(se)))
	}
	out := []string{}
	for _, line := range strings.Split(strings.TrimSpace(string(so)), "\n") {
		line = strings.TrimSpace(line)
		if line == "" {
			continue
		}
		// docker ps `name=^…` is not a reliable anchor, so revalidate the
		// prefix and the strict <prefix><uuid> allowlist regex.
		if strings.HasPrefix(line, prefix) && validate.ContainerName(line) == nil {
			out = append(out, line)
		}
	}
	return out, nil
}

// SystemPrune removes stopped containers, unused images and the build
// cache. Volumes are deliberately NOT pruned — the panel's persistent
// state lives in the squad-depot volume and any per-server saved/configs
// volumes that should be cleaned via directory_delete + soft-delete.
// Images labelled panel.preserve=true are spared: the squad-server and
// depot-init images, and every panel release image (api, web, workers,
// caddy), so the previous release stays loaded for a rollback.
//
// Streams stdout/stderr live like DepotUpdate; callers can use it to
// drive a progress UI. Returns the docker exit code.
func (d *DockerRunner) SystemPrune(
	ctx context.Context,
	onStdout, onStderr func([]byte),
) (int, error) {
	args := []string{
		"system", "prune",
		"-a", // unused images, not just dangling
		"-f", // no confirmation prompt
		"--filter", "label!=panel.preserve=true",
	}
	return d.R.Stream(ctx, d.Bin, args, nil, onStdout, onStderr)
}

// --- restic backup / restore (INFRA-8-P1) ---

// Defaults for the compose target when the host sets neither
// PANEL_COMPOSE_FILE nor PANEL_COMPOSE_ENV_FILES: the base install layout.
const (
	defaultComposeFile     = "docker/compose.yml"
	defaultComposeEnvFiles = ".env"
)

// composeTarget is the compose file and env files the backup RPCs run
// against, all as absolute paths inside the deploy directory.
type composeTarget struct {
	dir      string
	file     string
	envFiles []string
}

// composeTarget resolves the deploy directory from the ComposeDir field or
// PANEL_COMPOSE_DIR, and the compose file and env files inside it from
// PANEL_COMPOSE_FILE / PANEL_COMPOSE_ENV_FILES. The directory must be
// absolute and every file a local path inside it; anything else (unset
// directory, a relative directory, an absolute or `..`-escaping file, an empty
// list entry) is a policy error (ErrForbidden), so the RPC fails closed
// rather than running `docker compose` against an unexpected file.
func (d *DockerRunner) composeTarget() (composeTarget, error) {
	dir := d.ComposeDir
	if dir == "" {
		dir = os.Getenv("PANEL_COMPOSE_DIR")
	}
	if dir == "" {
		return composeTarget{}, fmt.Errorf("%w: compose directory not configured (set PANEL_COMPOSE_DIR)", validate.ErrForbidden)
	}
	if !filepath.IsAbs(dir) {
		return composeTarget{}, fmt.Errorf("%w: compose directory %q must be absolute", validate.ErrForbidden, dir)
	}
	file := os.Getenv("PANEL_COMPOSE_FILE")
	if file == "" {
		file = defaultComposeFile
	}
	envList := os.Getenv("PANEL_COMPOSE_ENV_FILES")
	if envList == "" {
		envList = defaultComposeEnvFiles
	}
	target := composeTarget{dir: dir}
	for _, rel := range append([]string{file}, strings.Split(envList, ",")...) {
		if !filepath.IsLocal(rel) {
			return composeTarget{}, fmt.Errorf("%w: compose path %q must be a relative path inside %s", validate.ErrForbidden, rel, dir)
		}
	}
	target.file = filepath.Join(dir, file)
	for _, rel := range strings.Split(envList, ",") {
		target.envFiles = append(target.envFiles, filepath.Join(dir, rel))
	}
	return target, nil
}

// composeBackupArgs builds the `docker compose` prefix that targets the
// backup-profile service. The compose file and env files are pinned
// explicitly so the invocation is independent of the bridge's cwd; the file
// resolves its own paths from its directory and pins the project name, so no
// --project-directory is needed.
func composeBackupArgs(target composeTarget) []string {
	args := []string{"compose", "-f", target.file}
	for _, envFile := range target.envFiles {
		args = append(args, "--env-file", envFile)
	}
	return append(args, "--profile", "backup")
}

// restoreEnv is the bridge environment plus the compose target, in the
// variables scripts/restore.sh and docker compose read: COMPOSE_FILE,
// COMPOSE_ENV_FILES, and ENV_FILE (the first env file, which holds DATA_DIR).
func restoreEnv(target composeTarget) []string {
	return append(os.Environ(),
		"COMPOSE_FILE="+target.file,
		"COMPOSE_ENV_FILES="+strings.Join(target.envFiles, ","),
		"ENV_FILE="+target.envFiles[0],
	)
}

// BackupSnapshot is one restic snapshot as surfaced to the panel UI. It is the
// subset of `restic snapshots --json` fields the operator needs to pick a
// snapshot to restore.
type BackupSnapshot struct {
	ID       string   `json:"id"`
	ShortID  string   `json:"short_id"`
	Time     string   `json:"time"`
	Hostname string   `json:"hostname"`
	Paths    []string `json:"paths"`
	Tags     []string `json:"tags"`
}

// BackupSnapshots lists the restic snapshots in the panel's backup repository
// by running `restic snapshots --json` inside a one-off backup container (the
// resticker entrypoint is overridden so the args are not treated as a restic
// subcommand). An empty repository yields an empty slice, not an error.
func (d *DockerRunner) BackupSnapshots(ctx context.Context) ([]BackupSnapshot, error) {
	target, err := d.composeTarget()
	if err != nil {
		return nil, err
	}
	args := append(composeBackupArgs(target),
		"run", "--rm", "--no-TTY",
		"--entrypoint", "/bin/sh", "backup",
		"-c", "restic snapshots --json",
	)
	so, se, exit, err := d.R.Run(ctx, d.Bin, args, nil)
	if err != nil {
		return nil, err
	}
	if exit != 0 {
		return nil, fmt.Errorf("restic snapshots exit %d: %s", exit, strings.TrimSpace(string(se)))
	}
	trimmed := strings.TrimSpace(string(so))
	if trimmed == "" {
		return []BackupSnapshot{}, nil
	}
	var snaps []BackupSnapshot
	if err := json.Unmarshal([]byte(trimmed), &snaps); err != nil {
		return nil, fmt.Errorf("parse restic snapshots json: %w", err)
	}
	return snaps, nil
}

// BackupRun triggers a one-off backup cycle by running the image's
// /usr/local/bin/backup script in a throwaway container: it evaluates the
// compose PRE_COMMANDS (pg_dump + redis-cli --rdb into the staging tree),
// takes a restic snapshot, then applies RESTIC_FORGET_ARGS retention. The
// entrypoint is overridden because the resticker entrypoint turns any argument
// into `exec restic "$@"`, so passing `backup` as a command would run a bare
// `restic backup` with no sources and skip all of that. Streams progress;
// returns the exit code. Refused with ErrBusy while another backup run or a
// restore is in flight.
func (d *DockerRunner) BackupRun(
	ctx context.Context,
	onStdout, onStderr func([]byte),
) (int, error) {
	target, err := d.composeTarget()
	if err != nil {
		return 0, err
	}
	release, err := acquireExclusive(exclusiveBackup, "backup_run")
	if err != nil {
		return 0, err
	}
	defer release()
	args := append(composeBackupArgs(target),
		"run", "--rm",
		"--entrypoint", "/usr/local/bin/backup", "backup",
	)
	return d.R.Stream(ctx, d.Bin, args, nil, onStdout, onStderr)
}

// BackupRestore restores the panel's Postgres + Redis from the given restic
// snapshot by invoking the proven scripts/restore.sh from the deploy directory
// with --apply. This is DESTRUCTIVE: it overwrites the live database and Redis
// dataset. The snapshot id is validated to a restic id (or "latest") before it
// reaches the shell, so it cannot smuggle extra arguments. The script gets the
// same compose file and env files as the other backup RPCs (see restoreEnv).
// Streams progress; returns the script exit code. Refused with ErrBusy while a
// backup run or another restore is in flight.
func (d *DockerRunner) BackupRestore(
	ctx context.Context,
	snapshotID string,
	onStdout, onStderr func([]byte),
) (int, error) {
	target, err := d.composeTarget()
	if err != nil {
		return 0, err
	}
	if err := validate.ResticSnapshotID(snapshotID); err != nil {
		return 0, err
	}
	release, err := acquireExclusive(exclusiveBackup, "backup_restore")
	if err != nil {
		return 0, err
	}
	defer release()
	script := filepath.Join(target.dir, "scripts", "restore.sh")
	args := []string{script, "--apply", "--snapshot", snapshotID}
	return d.R.Stream(ctx, "bash", args, restoreEnv(target), onStdout, onStderr)
}
