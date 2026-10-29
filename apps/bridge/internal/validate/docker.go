package validate

import (
	"fmt"
	"net"
	"path/filepath"
	"regexp"
	"strings"
	"time"
)

const (
	PanelDataRoot    = "/var/lib/squad-panel"
	PanelConfigsRoot = "/var/lib/squad-panel/configs"
	PanelSavedRoot   = "/var/lib/squad-panel/saved"
	// SquadLogsDirName is the Squad log directory inside a server's saved/{uuid}
	// directory. saved/{uuid} is bind-mounted at /squad/SquadGame/Saved in the
	// game container, where Squad writes /squad/SquadGame/Saved/Logs, so on the
	// host the logs live at saved/{uuid}/Logs. The sidecar bind, the log
	// list/download paths the API builds and the retention sweep all use this
	// one convention (#100).
	SquadLogsDirName = "Logs"
	DepotVolumeName  = "squad-depot"
	ServerImage      = "squad-server:latest"
	DepotInitImage   = "squad-panel/depot-init:latest"
	RNSquadJSImage   = "squad-panel/rnsquadjs:latest"
	PanelSocketRoot  = "/run/squad-panel/rnsquadjs"
)

var (
	serverContainerRegex    = regexp.MustCompile(`^squad-[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$`)
	depotJobRegex           = regexp.MustCompile(`^squad-depot-init-[0-9]{14}(-[a-f0-9]{8})?$`)
	rnsquadjsContainerRegex = regexp.MustCompile(`^rnsquadjs-[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$`)
	cfgFileRegex            = regexp.MustCompile(`^[A-Za-z][A-Za-z0-9_-]{0,63}\.cfg$`)
	// resticSnapshotIDRegex matches a restic snapshot id (an 8-char short id or
	// the 64-char full id, both lowercase hex). The literal "latest" is accepted
	// separately by ResticSnapshotID.
	resticSnapshotIDRegex = regexp.MustCompile(`^[a-f0-9]{8}([a-f0-9]{56})?$`)
	// allowedImages gates the caller-supplied image of the generic
	// container_run RPC. RNSquadJSImage is deliberately
	// absent: the sidecar image is launchable ONLY via its own
	// container_run_rnsquadjs RPC, which hardcodes
	// the image and applies sidecar-specific hardening (read-only rootfs,
	// uid 1001, isolated socket subdir). Allowing it here would let a
	// compromised API container launch the sidecar image with squad-server
	// mounts and bypass that hardening. DepotInitImage is absent for the same
	// reason: only depot_update launches it, with the image hardcoded.
	allowedImages = map[string]struct{}{
		ServerImage: {},
	}
	allowedCfgFiles = map[string]struct{}{
		"Admins.cfg":                {},
		"Bans.cfg":                  {},
		"CustomOptions.cfg":         {},
		"ExcludedFactions.cfg":      {},
		"ExcludedLayers.cfg":        {},
		"ExcludedLevels.cfg":        {},
		"LayerRotation.cfg":         {},
		"LayerVoting.cfg":           {},
		"LayerVotingLowPlayers.cfg": {},
		"LayerVotingNight.cfg":      {},
		"LevelRotation.cfg":         {},
		"License.cfg":               {},
		"MOTD.cfg":                  {},
		"Rcon.cfg":                  {},
		"RemoteAdminListHosts.cfg":  {},
		"RemoteBanListHosts.cfg":    {},
		"Server.cfg":                {},
		"ServerMessages.cfg":        {},
		"VoteConfig.cfg":            {},
	}
)

func ContainerName(name string) error {
	if !serverContainerRegex.MatchString(name) && !depotJobRegex.MatchString(name) &&
		!rnsquadjsContainerRegex.MatchString(name) {
		return fmt.Errorf("%w: container name %q does not match allowed pattern", ErrForbidden, name)
	}
	return nil
}

// logSinceFloor is the earliest `docker logs --since` the bridge accepts; a
// resume cursor older than this is a corrupt value, not a real log line.
var logSinceFloor = time.Date(2020, time.January, 1, 0, 0, 0, 0, time.UTC)

// logSinceLongest is the longest accepted value, nanoseconds included; longer
// forms (extra fraction digits Go would drop) never reach the docker argv.
const logSinceLongest = "2006-01-02T15:04:05.999999999Z"

// logSinceFutureSkew is how far ahead of the bridge clock a cursor may be: the
// Docker daemon stamps each line with the same host clock, so the margin only
// covers the time between stamping a line and checking a cursor built from it.
const logSinceFutureSkew = time.Minute

// LogSince accepts a `docker logs --since` value only as an RFC 3339 UTC
// timestamp (the `--timestamps` form, "Z" suffix) between 2020-01-01 and one
// minute from now. The value reaches the docker argv, so anything else,
// including relative durations and non-UTC offsets, is ErrForbidden.
func LogSince(since string) error {
	if len(since) > len(logSinceLongest) || !strings.HasSuffix(since, "Z") {
		return fmt.Errorf("%w: log since %q is not an RFC 3339 UTC timestamp", ErrForbidden, since)
	}
	parsed, err := time.Parse(time.RFC3339Nano, since)
	if err != nil {
		return fmt.Errorf("%w: log since %q is not an RFC 3339 UTC timestamp", ErrForbidden, since)
	}
	if parsed.Before(logSinceFloor) || parsed.After(time.Now().Add(logSinceFutureSkew)) {
		return fmt.Errorf("%w: log since %q is outside the accepted range", ErrForbidden, since)
	}
	return nil
}

func ServerUUID(uuid string) error {
	if !uuidRegexp.MatchString(uuid) {
		return fmt.Errorf("%w: uuid %q is not a UUID", ErrForbidden, uuid)
	}
	return nil
}

func ContainerImage(image string) error {
	if _, ok := allowedImages[image]; !ok {
		return fmt.Errorf("%w: image %q not in allowlist", ErrForbidden, image)
	}
	return nil
}

// ResticSnapshotID rejects any value that is not a restic snapshot id
// (short/long lowercase hex) or the literal "latest". The id is passed as a
// bare token to `restic restore <id>` inside the backup container, so this
// gate is what prevents a compromised API from injecting shell/restic
// arguments through the restore RPC.
func ResticSnapshotID(id string) error {
	if id == "latest" {
		return nil
	}
	if !resticSnapshotIDRegex.MatchString(id) {
		return fmt.Errorf("%w: snapshot id %q is not a restic snapshot id", ErrForbidden, id)
	}
	return nil
}

func PanelConfigsPath(p string) (string, error) {
	cleaned, err := Path(p, PanelConfigsRoot)
	if err != nil {
		return "", err
	}
	rel, err := filepath.Rel(PanelConfigsRoot, cleaned)
	if err != nil {
		return "", fmt.Errorf("%w: cannot derive relative path", ErrForbidden)
	}
	parts := strings.Split(rel, string(filepath.Separator))
	if len(parts) < 1 || !uuidLike(parts[0]) {
		return "", fmt.Errorf("%w: configs path missing uuid segment", ErrForbidden)
	}
	return cleaned, nil
}

func PanelConfigFilename(name string) error {
	if !cfgFileRegex.MatchString(name) {
		return fmt.Errorf("%w: config filename %q fails syntax check", ErrForbidden, name)
	}
	if _, ok := allowedCfgFiles[name]; !ok {
		return fmt.Errorf("%w: config file %q not in allowlist", ErrForbidden, name)
	}
	return nil
}

func PanelConfigFilePath(p string) (string, error) {
	cleaned, err := PanelConfigsPath(p)
	if err != nil {
		return "", err
	}
	rel, _ := filepath.Rel(PanelConfigsRoot, cleaned)
	parts := strings.Split(rel, string(filepath.Separator))
	if len(parts) != 3 || parts[1] != "ServerConfig" {
		return "", fmt.Errorf("%w: config path must be %s/{uuid}/ServerConfig/{file}.cfg", ErrForbidden, PanelConfigsRoot)
	}
	if err := PanelConfigFilename(parts[2]); err != nil {
		return "", err
	}
	return cleaned, nil
}

func PanelSavedPath(p string) (string, error) {
	cleaned, err := Path(p, PanelSavedRoot)
	if err != nil {
		return "", err
	}
	rel, _ := filepath.Rel(PanelSavedRoot, cleaned)
	parts := strings.Split(rel, string(filepath.Separator))
	if len(parts) < 1 || !uuidLike(parts[0]) {
		return "", fmt.Errorf("%w: saved path missing uuid segment", ErrForbidden)
	}
	return cleaned, nil
}

// PanelServerRoot accepts only the exact `<root>/{uuid}` directory (no trailing
// components, no trailing slash, no traversal). directory_delete uses it to
// bound the destructive blast radius to one server's directory under each
// allowlisted root: the panel configs root, the panel saved root and the
// RNSquadJS sidecar config root (whose per-server directory holds the rendered
// config.json with the server's plaintext RCON password, which must not
// survive the server it belonged to). label names the root in error messages.
//
// root is the allowlist itself, so callers must pass a fixed root (the
// Panel*Root constants in production), never a caller-supplied value.
func PanelServerRoot(p, root, label string) (string, error) {
	cleaned, err := Path(p, root)
	if err != nil {
		return "", err
	}
	rel, err := filepath.Rel(root, cleaned)
	if err != nil {
		return "", fmt.Errorf("%w: cannot derive relative path", ErrForbidden)
	}
	parts := strings.Split(rel, string(filepath.Separator))
	if len(parts) != 1 {
		return "", fmt.Errorf("%w: %s server root must be exactly %s/{uuid}", ErrForbidden, label, root)
	}
	if !uuidLike(parts[0]) {
		return "", fmt.Errorf("%w: %s server root segment %q is not a uuid", ErrForbidden, label, parts[0])
	}
	return cleaned, nil
}

// Multihome checks the bind address the squad-server container is started
// with. It is interpolated into the server's command line (`RCONIP=%s`,
// `MULTIHOME=%s`), which Unreal splits on whitespace, so anything but a bare
// IPv4/IPv6 literal could append extra launch flags.
func Multihome(addr string) error {
	if net.ParseIP(addr) == nil {
		// Both sentinels: a malformed address is structurally invalid and, being
		// a launch-flag injection vector, a policy violation (RPC code forbidden).
		return fmt.Errorf("%w: %w: multihome %q is not an IP address", ErrForbidden, ErrInvalidArgs, addr)
	}
	return nil
}
