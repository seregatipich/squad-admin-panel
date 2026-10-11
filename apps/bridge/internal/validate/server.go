package validate

import (
	"fmt"
)

// ServerConfigsMount accepts only the exact ServerConfig directory of the
// server being launched — `<PanelConfigsRoot>/{serverID}/ServerConfig` — and
// returns the cleaned path to bind. Another server's directory, the per-server
// root, or any nested path is rejected, so container_run can never expose one
// server's configs to another server's container.
func ServerConfigsMount(p, serverID string) (string, error) {
	return exactServerPath(p, PanelConfigsRoot, PanelConfigsRoot+"/"+serverID+"/ServerConfig", "configs mount")
}

// ServerSavedMount accepts only the exact saved-data root of the server being
// launched — `<PanelSavedRoot>/{serverID}` — and returns the cleaned path.
func ServerSavedMount(p, serverID string) (string, error) {
	return exactServerPath(p, PanelSavedRoot, PanelSavedRoot+"/"+serverID, "saved mount")
}

func exactServerPath(p, root, want, label string) (string, error) {
	cleaned, err := Path(p, root)
	if err != nil {
		return "", err
	}
	if cleaned != want {
		return "", fmt.Errorf("%w: %s %q must be exactly %q", ErrForbidden, label, cleaned, want)
	}
	return cleaned, nil
}

// ServerPort bounds a game/query/beacon/RCON port to the unprivileged range,
// the same range the API's server schema enforces.
func ServerPort(port int) error {
	if port < 1024 || port > 65535 {
		return fmt.Errorf("%w: server port %d outside 1024..65535", ErrForbidden, port)
	}
	return nil
}

// Bounds of the optional resource limits of container_run. They match the
// bounds the API enforces on server_settings
// (packages/shared-types/src/server-settings.ts): a limit below the floor
// would kill the game server at boot, and one above the ceiling is no limit.
const (
	MinServerMemoryMB = 256
	MaxServerMemoryMB = 1048576
	MinServerPids     = 64
	MaxServerPids     = 32768
)

// ServerMemoryMB bounds a memory limit or reservation in MiB. Zero means "not
// set" and is accepted; the runner then omits the docker flag. label names the
// field in the error message.
func ServerMemoryMB(label string, mb int) error {
	if mb == 0 {
		return nil
	}
	if mb < MinServerMemoryMB || mb > MaxServerMemoryMB {
		// Both sentinels, like Multihome: structurally invalid and a policy
		// violation (RPC code forbidden).
		return fmt.Errorf("%w: %w: %s %d MiB outside %d..%d", ErrForbidden, ErrInvalidArgs,
			label, mb, MinServerMemoryMB, MaxServerMemoryMB)
	}
	return nil
}

// ServerPidsLimit bounds the container's process/thread count limit. Zero
// means "not set" and is accepted.
func ServerPidsLimit(pids int) error {
	if pids == 0 {
		return nil
	}
	if pids < MinServerPids || pids > MaxServerPids {
		return fmt.Errorf("%w: %w: pids limit %d outside %d..%d", ErrForbidden, ErrInvalidArgs,
			pids, MinServerPids, MaxServerPids)
	}
	return nil
}
