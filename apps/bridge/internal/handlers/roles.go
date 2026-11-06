package handlers

import (
	"context"
	"fmt"
	"log/slog"
	"slices"

	"github.com/seregatipich/squad-admin-panel/apps/bridge/internal/auth"
	"github.com/seregatipich/squad-admin-panel/apps/bridge/internal/rpc"
)

// Role names the consumer a bridge socket serves. Every role listens on its
// own socket, and the role of a connection is the role of the socket it
// arrived on (its systemd FileDescriptorName), never anything the caller
// sends, so a caller cannot choose its own role. Every worker runs as the same
// uid, so the peer credentials cannot tell the roles apart either.
type Role string

// RoleAPI is the role of the main socket /run/panel-host-bridge/bridge.sock
// and of the development fallback listener.
const RoleAPI Role = "api"

// roles lists every consumer role. Each worker role has a
// panel-host-bridge@<role>.socket instance listening in
// /run/panel-host-bridge/<role>/.
var roles = []Role{RoleAPI, "log-ingest", "config-sync", "metrics-sampler", "scheduler"}

// methodRoles grants every RPC method to the roles that may call it. It
// mirrors the `roles` of BRIDGE_METHOD_POLICY in
// packages/shared-config/src/bridge-methods.ts, and
// packages/shared-config/test/bridge-roles-parity.test.ts parses this table
// and fails when the two differ, so keep one method per line with string
// literals.
var methodRoles = map[string][]Role{
	"ping":                      {"api", "log-ingest", "config-sync", "metrics-sampler", "scheduler"},
	"host_info":                 {"api"},
	"host_metrics":              {"api", "metrics-sampler"},
	"file_read":                 {"api", "config-sync"},
	"file_read_stream":          {"api"},
	"file_atomic_write":         {"api", "config-sync"},
	"directory_delete":          {"api"},
	"list_panel_dirs":           {"api"},
	"squad_log_list":            {"api"},
	"list_squad_containers":     {"api"},
	"ufw_rule":                  {"api"},
	"container_run":             {"api"},
	"container_run_rnsquadjs":   {"api"},
	"container_start":           {"scheduler"},
	"container_stop":            {"api", "scheduler"},
	"container_rm":              {"api"},
	"container_inspect":         {"api", "log-ingest", "scheduler"},
	"container_inspect_batch":   {"api"},
	"container_stats":           {"api"},
	"container_stats_batch":     {"metrics-sampler"},
	"container_logs_follow":     {"api", "log-ingest"},
	"depot_update":              {"api"},
	"docker_prune":              {"api"},
	"backup_snapshots":          {"api"},
	"backup_run":                {"api"},
	"backup_restore":            {"api"},
	"panel_disk_usage":          {"api"},
	"squad_log_retention_sweep": {"log-ingest"},
	"host_agent_restart":        {"api"},
}

// Roles returns every consumer role, the api role first.
func Roles() []Role {
	return slices.Clone(roles)
}

// ParseRole returns the role a socket name stands for; ok is false for a
// name that is not a role.
func ParseRole(name string) (role Role, ok bool) {
	role = Role(name)
	return role, slices.Contains(roles, role)
}

// Authorize decides whether a connection of role may call req.Method, before
// any handler runs. A method the bridge serves but does not grant to role is
// refused: Authorize writes a WARN record with msg "rpc_denied" to log,
// naming the request, method, role and the SO_PEERCRED peer (read-only
// methods included), and returns the forbidden response to send instead. A
// method missing from methodRoles is refused too, with the invalid_args
// "unknown method" answer the dispatcher gives, so a method dispatched but
// never granted fails closed on every socket.
func Authorize(log *slog.Logger, peer *auth.Peer, role Role, req *rpc.Request) (denied rpc.Response, ok bool) {
	granted, known := methodRoles[req.Method]
	if !known {
		return rpc.NewErrorResponse(req.ID, rpc.CodeInvalidArgs, "unknown method: "+req.Method), false
	}
	if slices.Contains(granted, role) {
		return rpc.Response{}, true
	}
	log.Log(context.Background(), slog.LevelWarn, "rpc_denied",
		"request_id", req.ID,
		"method", req.Method,
		"role", string(role),
		"peer_uid", peer.UID,
		"peer_pid", peer.PID,
		"peer_user", peer.User,
	)
	msg := fmt.Sprintf("method %s is not available on the %s socket", req.Method, role)
	return rpc.NewErrorResponse(req.ID, rpc.CodeForbidden, msg), false
}
