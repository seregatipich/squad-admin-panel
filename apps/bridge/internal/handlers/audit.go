package handlers

import (
	"context"
	"encoding/json"
	"fmt"
	"log/slog"
	"strings"
	"time"
	"unicode"

	"github.com/seregatipich/squad-admin-panel/apps/bridge/internal/auth"
	"github.com/seregatipich/squad-admin-panel/apps/bridge/internal/rpc"
)

// MethodClass says how much an RPC method changes the host and therefore
// whether Audited writes it to the journal.
type MethodClass string

const (
	// ClassReadOnly methods only read host state and are never logged.
	ClassReadOnly MethodClass = "read_only"
	// ClassMutating methods change host state but remove nothing that cannot
	// be recreated by repeating the call (write a file, start a container,
	// change a firewall rule, restart the daemon).
	ClassMutating MethodClass = "mutating"
	// ClassDestructive methods remove or overwrite data or stop running
	// workloads (delete a directory, stop or remove a container, prune
	// Docker, restore a backup, delete logs).
	ClassDestructive MethodClass = "destructive"
)

// methodClasses classifies every method the dispatcher serves. A method that
// is dispatched, listed in packages/shared-config/src/bridge-methods.ts and
// missing here fails audit_test.go, so the audit list cannot go stale.
var methodClasses = map[string]MethodClass{
	"ping":                      ClassReadOnly,
	"host_info":                 ClassReadOnly,
	"host_metrics":              ClassReadOnly,
	"file_read":                 ClassReadOnly,
	"file_read_stream":          ClassReadOnly,
	"list_panel_dirs":           ClassReadOnly,
	"squad_log_list":            ClassReadOnly,
	"list_squad_containers":     ClassReadOnly,
	"container_inspect":         ClassReadOnly,
	"container_inspect_batch":   ClassReadOnly,
	"container_stats":           ClassReadOnly,
	"container_stats_batch":     ClassReadOnly,
	"container_logs_follow":     ClassReadOnly,
	"backup_snapshots":          ClassReadOnly,
	"panel_disk_usage":          ClassReadOnly,
	"file_atomic_write":         ClassMutating,
	"ufw_rule":                  ClassMutating,
	"container_run":             ClassMutating,
	"container_run_rnsquadjs":   ClassMutating,
	"container_start":           ClassMutating,
	"depot_update":              ClassMutating,
	"backup_run":                ClassMutating,
	"host_agent_restart":        ClassMutating,
	"directory_delete":          ClassDestructive,
	"docker_prune":              ClassDestructive,
	"container_stop":            ClassDestructive,
	"container_rm":              ClassDestructive,
	"backup_restore":            ClassDestructive,
	"squad_log_retention_sweep": ClassDestructive,
}

// ClassOf returns the class of an RPC method; ok is false for a method the
// bridge does not serve.
func ClassOf(method string) (class MethodClass, ok bool) {
	class, ok = methodClasses[method]
	return class, ok
}

// maxAuditTargetRunes bounds the target field so a hostile argument cannot
// bloat the journal.
const maxAuditTargetRunes = 200

// Audited runs handle for req and, when the method is mutating or
// destructive, writes two INFO records with msg "rpc" to log: phase "start"
// before the handler runs, so a crash or kill mid-call still leaves a trace,
// and phase "done" with the outcome ("ok" or the RPC error code) and the
// duration. Read-only and unknown methods are not logged.
//
// The records carry the peer identity resolved from SO_PEERCRED, the role of
// the socket the call arrived on, the method, the request id and a target
// built by auditTarget. They never carry file content, environment values,
// comments or any other request payload.
func Audited(log *slog.Logger, peer *auth.Peer, role Role, req *rpc.Request, handle func() rpc.Response) rpc.Response {
	class, known := ClassOf(req.Method)
	if !known || class == ClassReadOnly {
		return handle()
	}
	attrs := []any{
		"request_id", req.ID,
		"method", req.Method,
		"class", string(class),
		"role", string(role),
		"peer_uid", peer.UID,
		"peer_pid", peer.PID,
		"peer_user", peer.User,
		"target", auditTarget(req),
	}
	ctx := context.Background()
	log.Log(ctx, slog.LevelInfo, "rpc", append([]any{"phase", "start"}, attrs...)...)
	started := time.Now()
	resp := handle()
	outcome := "ok"
	if !resp.OK {
		outcome = "error"
		if resp.Error != nil {
			outcome = resp.Error.Code
		}
	}
	log.Log(ctx, slog.LevelInfo, "rpc", append([]any{
		"phase", "done",
		"outcome", outcome,
		"duration_ms", time.Since(started).Milliseconds(),
	}, attrs...)...)
	return resp
}

// auditTarget names what a request acts on, decoding only the identifying
// fields so content-bearing fields (file content, env, ufw comment) are never
// read. Malformed params yield an empty target; the handler rejects them.
func auditTarget(req *rpc.Request) string {
	var p struct {
		Path       string   `json:"path"`
		Name       string   `json:"name"`
		ServerID   string   `json:"server_id"`
		Image      string   `json:"image"`
		Action     string   `json:"action"`
		Proto      string   `json:"proto"`
		Port       int      `json:"port"`
		From       string   `json:"from"`
		SnapshotID string   `json:"snapshot_id"`
		ArchiveIDs []string `json:"archive_server_ids"`
	}
	if len(req.Params) > 0 {
		if err := json.Unmarshal(req.Params, &p); err != nil {
			return ""
		}
	}
	switch req.Method {
	case "file_atomic_write", "directory_delete":
		return sanitizeTarget(p.Path)
	case "container_start", "container_stop", "container_rm":
		return sanitizeTarget(p.Name)
	case "container_run":
		return sanitizeTarget("server_id=" + p.ServerID + " image=" + p.Image)
	case "container_run_rnsquadjs":
		return sanitizeTarget("server_id=" + p.ServerID)
	case "ufw_rule":
		target := fmt.Sprintf("%s %d/%s", p.Action, p.Port, p.Proto)
		if p.From != "" {
			target += " from " + p.From
			if p.Action == "add" {
				// sysd.UFW.Rule also removes the unrestricted rule for this port.
				target += fmt.Sprintf(" + remove %d/%s", p.Port, p.Proto)
			}
		}
		return sanitizeTarget(target)
	case "backup_restore":
		return sanitizeTarget("snapshot_id=" + p.SnapshotID)
	case "squad_log_retention_sweep":
		return fmt.Sprintf("archive_server_ids=%d", len(p.ArchiveIDs))
	}
	return ""
}

// sanitizeTarget replaces control characters (log forging) and caps the
// length of a caller-supplied value.
func sanitizeTarget(s string) string {
	s = strings.Map(func(r rune) rune {
		if unicode.IsControl(r) {
			return '?'
		}
		return r
	}, s)
	runes := []rune(s)
	if len(runes) > maxAuditTargetRunes {
		return string(runes[:maxAuditTargetRunes]) + "..."
	}
	return s
}
