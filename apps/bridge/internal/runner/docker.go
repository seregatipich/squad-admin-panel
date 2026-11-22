package runner

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/user"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"golang.org/x/sys/unix"

	"github.com/seregatipich/squad-admin-panel/apps/bridge/internal/auth"
	"github.com/seregatipich/squad-admin-panel/apps/bridge/internal/fsx"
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
	// PanelGID overrides the gid of the panel group (auth.PeerGroup) that
	// group-owns the rnsquadjs config tree's directories. Zero resolves the
	// group by name; tests running in a container without that group set it.
	PanelGID int
	// ComposeDir is the panel deploy directory that holds the compose file,
	// its env files and infrastructure/operations/restore.sh. The backup RPCs run `docker compose`
	// (and the restore script) from here so they inherit RESTIC_PASSWORD/
	// POSTGRES_PASSWORD from the env files instead of the bridge having to hold
	// those secrets. Empty falls back to the PANEL_COMPOSE_DIR env var; it is
	// never accepted from RPC params. Tests inject a t.TempDir.
	//
	// The compose file and env files inside it come from PANEL_COMPOSE_FILE
	// (default infrastructure/docker/compose.yml) and PANEL_COMPOSE_ENV_FILES (comma-separated,
	// default .env), which the install-host-bridge.sh drop-in writes: the stand
	// runs infrastructure/docker/compose.stand.yml with .env.stand,.release.env.
	ComposeDir string
	// ComposeTreeCheck vets ComposeDir before a backup RPC runs anything from
	// it (see composeTarget). Nil means defaultComposeTreeCheck, never "no
	// check", so a runner built without NewDocker still fails closed.
	ComposeTreeCheck func(dir string) error
}

// defaultComposeTreeCheck is the compose-dir check of every DockerRunner
// whose ComposeTreeCheck is nil: fsx.RequireRootOwnedTree (A-BR-2). Only
// tests replace it, through SetComposeTreeCheckForTest.
var defaultComposeTreeCheck = fsx.RequireRootOwnedTree

// SetComposeTreeCheckForTest replaces defaultComposeTreeCheck and returns a
// func that restores the previous one. Test-only: it exists for the TestMain
// of packages whose tests drive the backup RPCs against compose dirs that do
// not exist (internal/runner, internal/handlers); production code never calls
// it. Not safe for concurrent use with a running backup RPC: call it from
// TestMain or a non-parallel test.
func SetComposeTreeCheckForTest(check func(dir string) error) (restore func()) {
	previous := defaultComposeTreeCheck
	defaultComposeTreeCheck = check
	return func() { defaultComposeTreeCheck = previous }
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
	// drops to uid 1001 (infrastructure/docker/squad-server-entrypoint.sh): CHOWN,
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

// sidecarGID is the primary gid of the rnsquadjs sidecar (docker --user
// 1001:1001). config.json is group-owned by it so the sidecar reads it
// through the group bits while root keeps ownership.
const sidecarGID = 1001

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

// sidecarRootModeRaw is the raw syscall mode of the sidecar config root
// (/run/squad-panel/rnsquadjs), owned root:panel. Group write lets the API
// create a server's directory whether it runs as uid 0 or as an unprivileged
// uid in the panel group; dockerd resolves the sidecar's bind sources as
// root, so nobody else needs to traverse it. tmpfiles.d creates it with the
// same owner and mode at boot (deploy/panel-host-bridge.tmpfiles.conf).
const sidecarRootModeRaw uint32 = 0o0770

// sidecarServerDirModeRaw is the raw syscall mode for the per-server dir
// holding the API-rendered config.json, owned root:panel. Group write lets a
// non-root API (in the panel group, without CAP_CHOWN or CAP_DAC_OVERRIDE)
// replace config.json by rename, and root ownership keeps a rolled-back uid-0
// API (which has no CAP_DAC_OVERRIDE either) able to write it as the owner.
// The sidecar (uid/gid 1001) is in neither, so it cannot rewrite config.json;
// only the nested sock subdir is sidecar-writable. No setgid (see
// sidecarSockModeRaw for why): the bridge sets the group explicitly.
const sidecarServerDirModeRaw uint32 = 0o0770

// sidecarConfigModeRaw is the mode config.json is handed to the sidecar
// with: owner root read-write, group sidecarGID read-only, nothing for
// others. The RCON password inside it never becomes world-readable.
const sidecarConfigModeRaw uint32 = 0o0640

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

// ensureSidecarDir builds the per-server tree the sidecar needs and asserts the
// owner and mode of every level, including the root:
//
//	{root}/            0o0770, root:panel  — the API creates {id} in it
//	{root}/{id}/       0o0770, root:panel  — holds the API-rendered config.json
//	{root}/{id}/sock/  0o0770, uid 1001    — the only sidecar-writable level
//
// Splitting the levels keeps config.json out of any sidecar-writable mount: the
// container sees {id}/sock bound rw at /run/panelBridge and config.json bound
// :ro, so a compromised sidecar cannot rewrite the host config. The panel group
// owns the two upper levels so the API can write config.json whether it runs as
// uid 0 or as an unprivileged uid in that group, and root owns them so a uid-0
// API without CAP_DAC_OVERRIDE can still write there as the owner — whichever
// API created a level, the next launch hands it back to root:panel. In
// production the per-server dir additionally must resolve under
// PanelSocketRoot; the check is skipped when SocketRoot is test-overridden to a
// temp dir.
//
// Every mutation is anchored to a verified file descriptor, never a reusable
// path string. The root is opened O_PATH|O_NOFOLLOW|O_DIRECTORY, each level is
// created with Mkdirat and reopened the same way relative to its parent fd,
// and chmod/chown run on that fd (setOwnerAndMode). A racer with rename access
// to the parents (the API container bind-mounts the tree rw) therefore cannot
// swap a verified directory for a symlink between the check and the privileged
// chmod/chown: a swapped-in symlink makes the O_NOFOLLOW reopen fail closed
// with ENOTDIR. O_PATH needs no read permission on the directory itself, which
// the bridge (CAP_CHOWN and CAP_FOWNER, no CAP_DAC_*) lacks on a directory a
// non-root API created.
func (d *DockerRunner) ensureSidecarDir(serverID string) error {
	root := d.socketRoot()
	if d.SocketRoot == "" {
		if _, err := validate.PanelSocketPath(root + "/" + serverID); err != nil {
			return err
		}
	}
	panelGID := d.panelGID()
	rootFd, err := unix.Open(root, unix.O_PATH|unix.O_NOFOLLOW|unix.O_DIRECTORY|unix.O_CLOEXEC, 0)
	if err != nil {
		return forbidNonDir("sidecar root", root, err)
	}
	defer unix.Close(rootFd)
	if err := setOwnerAndMode(rootFd, "sidecar root", sidecarRootModeRaw, 0, panelGID); err != nil {
		return err
	}

	idFd, err := openVerifiedSidecarDir(rootFd, serverID, sidecarServerDirModeRaw, 0, panelGID)
	if err != nil {
		return err
	}
	defer unix.Close(idFd)

	sockFd, err := openVerifiedSidecarDir(idFd, "sock", sidecarSockModeRaw, sidecarUID, -1)
	if err != nil {
		return err
	}
	return unix.Close(sockFd)
}

// panelGID returns the gid that group-owns the sidecar config directories:
// PanelGID when set, otherwise the gid of auth.PeerGroup, or -1 (leave the
// group unchanged) when that group does not exist. Without the group no peer
// passes auth.ResolvePeer, so no sidecar launch can be requested anyway.
func (d *DockerRunner) panelGID() int {
	if d.PanelGID != 0 {
		return d.PanelGID
	}
	group, err := user.LookupGroup(auth.PeerGroup)
	if err != nil {
		return -1
	}
	gid, err := strconv.Atoi(group.Gid)
	if err != nil {
		return -1
	}
	return gid
}

// openVerifiedSidecarDir creates name under parentFd (tolerating an existing
// entry), reopens it O_PATH|O_NOFOLLOW|O_DIRECTORY relative to parentFd so a
// planted symlink fails closed, then forces the exact mode and ownership with
// setOwnerAndMode (Mkdirat honours the umask, which strips group/other bits
// down from what's requested). mode must never carry S_ISUID or S_ISGID: the
// panel-host-bridge systemd unit's RestrictSUIDSGID=yes makes Mkdirat/chmod
// reject those bits with EPERM outright (see sidecarSockModeRaw). uid/gid -1
// leave that id unchanged. Returns the O_PATH fd, usable as the dirfd of
// further *at calls; the caller owns closing it.
func openVerifiedSidecarDir(parentFd int, name string, mode uint32, uid, gid int) (int, error) {
	if err := unix.Mkdirat(parentFd, name, mode); err != nil && !errors.Is(err, unix.EEXIST) {
		return -1, fmt.Errorf("create sidecar dir %q: %w", name, err)
	}
	fd, err := unix.Openat(parentFd, name, unix.O_PATH|unix.O_NOFOLLOW|unix.O_DIRECTORY|unix.O_CLOEXEC, 0)
	if err != nil {
		return -1, forbidNonDir("sidecar path", name, err)
	}
	if err := setOwnerAndMode(fd, fmt.Sprintf("sidecar dir %q", name), mode, uid, gid); err != nil {
		unix.Close(fd)
		return -1, err
	}
	return fd, nil
}

// setOwnerAndMode forces the exact mode, then the ownership, of the inode
// behind fd: an O_PATH descriptor of a directory or regular file, opened
// without following a final symlink (callers verify the type, because a chmod
// through the magic link below would follow a symlink). fchmod(2) rejects
// O_PATH descriptors, so the mode goes through the fd's /proc/self/fd magic
// link, the way glibc implements fchmodat(AT_SYMLINK_NOFOLLOW); it changes
// exactly the inode fd refers to, and CAP_FOWNER covers an inode the bridge
// does not own. The ownership goes through fchownat(AT_EMPTY_PATH), which
// accepts O_PATH descriptors. uid/gid -1 leave that id unchanged. A non-root
// caller (dev/test) cannot chown; that EPERM is tolerated because a non-root
// bridge cannot drive containers anyway.
func setOwnerAndMode(fd int, what string, mode uint32, uid, gid int) error {
	if err := unix.Fchmodat(unix.AT_FDCWD, "/proc/self/fd/"+strconv.Itoa(fd), mode, 0); err != nil {
		return fmt.Errorf("chmod %s: %w", what, err)
	}
	if err := unix.Fchownat(fd, "", uid, gid, unix.AT_EMPTY_PATH); err != nil {
		if errors.Is(err, unix.EPERM) && os.Geteuid() != 0 {
			return nil
		}
		return fmt.Errorf("chown %s: %w", what, err)
	}
	return nil
}

// claimSidecarConfig verifies the API-rendered {root}/{id}/config.json and
// hands it to the sidecar: owner root, group sidecarGID, mode 0640. An
// unprivileged API cannot chown the file to the sidecar itself, and an older
// API's 1001:1001 0600 file ends up in the same state, so the sidecar always
// reads it through the group bits.
//
// If config.json is absent when docker runs the :ro bind, docker (root)
// silently creates a DIRECTORY at the bind source, so a missing or
// non-regular config.json fails the launch before docker runs. Every level is
// opened O_PATH|O_NOFOLLOW relative to its parent fd, so the privileged
// chown/chmod lands on the verified inode even if the path is swapped
// afterwards. A config.json with more than one link is refused: the API can
// write this directory, and a hard link would otherwise let it point the
// chown at another file of the same filesystem.
//
// The surviving check-to-bind race (a replace after this claim but before
// dockerd resolves the path) is non-escalating: the config content is
// API-supplied by design, a replaced file merely keeps the API's ownership
// until the next launch, and a deleted one lets docker create an empty dir at
// the bind source, which the sidecar entrypoint rejects so the container
// exits.
func (d *DockerRunner) claimSidecarConfig(serverID string) error {
	const dirFlags = unix.O_PATH | unix.O_NOFOLLOW | unix.O_DIRECTORY | unix.O_CLOEXEC
	root := d.socketRoot()
	rootFd, err := unix.Open(root, dirFlags, 0)
	if err != nil {
		return forbidNonDir("sidecar root", root, err)
	}
	defer unix.Close(rootFd)
	idFd, err := unix.Openat(rootFd, serverID, dirFlags, 0)
	if err != nil {
		return forbidNonDir("sidecar path", serverID, err)
	}
	defer unix.Close(idFd)

	configFd, err := unix.Openat(idFd, "config.json", unix.O_PATH|unix.O_NOFOLLOW|unix.O_CLOEXEC, 0)
	if err != nil {
		return fmt.Errorf("config.json not rendered for %s", serverID)
	}
	defer unix.Close(configFd)
	var st unix.Stat_t
	if err := unix.Fstat(configFd, &st); err != nil {
		return fmt.Errorf("stat config.json for %s: %w", serverID, err)
	}
	if st.Mode&unix.S_IFMT != unix.S_IFREG {
		return fmt.Errorf("config.json not rendered for %s", serverID)
	}
	if st.Nlink != 1 {
		return fmt.Errorf("%w: config.json for %s has %d links", validate.ErrForbidden, serverID, st.Nlink)
	}
	return setOwnerAndMode(configFd, "sidecar config.json", sidecarConfigModeRaw, 0, sidecarGID)
}

// forbidNonDir maps the "not a real directory" open failures (a planted
// symlink yields ELOOP under O_NOFOLLOW, or ENOTDIR under O_PATH|O_DIRECTORY;
// a non-directory yields ENOTDIR under O_DIRECTORY) onto validate.ErrForbidden
// so callers can match the policy error, and wraps any other open failure
// verbatim.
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
	if err := d.claimSidecarConfig(spec.ServerID); err != nil {
		return "", err
	}
	if err := d.ensureSidecarLogsDir(spec.ServerID); err != nil {
		return "", err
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
	// ID is docker's container Id: stable across restarts of the container,
	// new when it is recreated. Empty for a container that does not exist.
	ID         string `json:"id"`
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
		if isNoSuchObject(msg) {
			return &InspectResult{Name: name, State: "not_found", Running: false}, nil
		}
		return nil, fmt.Errorf("docker inspect exit %d: %s", exit, msg)
	}
	return parseInspect(string(so))
}

// parseInspect decodes one `docker inspect --format={{json .}}` document.
func parseInspect(doc string) (*InspectResult, error) {
	var raw struct {
		ID    string `json:"Id"`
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
	if err := json.Unmarshal([]byte(strings.TrimSpace(doc)), &raw); err != nil {
		return nil, fmt.Errorf("parse inspect: %w", err)
	}
	return &InspectResult{
		ID:         raw.ID,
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
		if strings.Contains(strings.ToLower(msg), "no such container") {
			return &StatsResult{Name: name, Found: false}, nil
		}
		return nil, fmt.Errorf("docker stats exit %d: %s", exit, msg)
	}
	line := strings.TrimSpace(string(so))
	if line == "" {
		return &StatsResult{Name: name, Found: false}, nil
	}
	return parseStats(line)
}

// parseStats decodes one `docker stats --format {{json .}}` line.
func parseStats(line string) (*StatsResult, error) {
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
// values above LogsFollowMaxTail are clamped. A non-empty since (validated by
// validate.LogSince) resumes from that timestamp; --tail still bounds the
// replay of a stale one.
func (d *DockerRunner) LogsFollow(
	ctx context.Context,
	name string,
	tail int,
	since string,
	onStdout, onStderr func([]byte),
) (int, error) {
	if err := validate.ContainerName(name); err != nil {
		return 0, err
	}
	tail = max(0, min(tail, LogsFollowMaxTail))
	args := []string{"logs", "--follow", "--timestamps"}
	if since != "" {
		if err := validate.LogSince(since); err != nil {
			return 0, err
		}
		args = append(args, "--since", since)
	}
	args = append(args, "--tail", strconv.Itoa(tail), name)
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
// caddy), so the previous release stays loaded for a rollback. Networks,
// containers and locally built images created in the last hour (until=1h)
// are spared too, so a prune never deletes what a running CI job on the same
// daemon has just made; 1 h exceeds any ci job timeout. until matches an
// object's creation time, so an old image a job has only just pulled is not
// spared.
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
		"--filter", "until=1h", // spare what a running job just created
	}
	return d.R.Stream(ctx, d.Bin, args, nil, onStdout, onStderr)
}

// --- restic backup / restore (INFRA-8-P1) ---

// Defaults for the compose target when the host sets neither
// PANEL_COMPOSE_FILE nor PANEL_COMPOSE_ENV_FILES: the base install layout.
const (
	defaultComposeFile     = "infrastructure/docker/compose.yml"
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
//
// The directory then goes through ComposeTreeCheck, or defaultComposeTreeCheck
// (fsx.RequireRootOwnedTree) when that is nil: it, its ancestors and
// everything below it must be owned by root, not group- or world-writable
// and free of symlinks. The bridge runs
// as root and executes restore.sh and the compose files (with whatever they
// `extends`) from this tree, so a file an unprivileged user can change would
// be a privilege escalation (finding A-BR-2). A failing check is ErrForbidden
// and all three backup RPCs refuse before running anything.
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
	check := d.ComposeTreeCheck
	if check == nil {
		check = defaultComposeTreeCheck
	}
	if err := check(dir); err != nil {
		return composeTarget{}, fmt.Errorf("compose directory: %w", err)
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
// variables infrastructure/operations/restore.sh and docker compose read: COMPOSE_FILE,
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
	// restic omits `tags` on an untagged snapshot; the wire type is string[].
	for i := range snaps {
		if snaps[i].Paths == nil {
			snaps[i].Paths = []string{}
		}
		if snaps[i].Tags == nil {
			snaps[i].Tags = []string{}
		}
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
// snapshot by invoking the proven infrastructure/operations/restore.sh from the deploy directory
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
	script := filepath.Join(target.dir, "infrastructure", "operations", "restore.sh")
	args := []string{script, "--apply", "--snapshot", snapshotID}
	return d.R.Stream(ctx, "bash", args, restoreEnv(target), onStdout, onStderr)
}
