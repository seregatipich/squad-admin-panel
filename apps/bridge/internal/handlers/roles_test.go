package handlers

import (
	"bytes"
	"encoding/json"
	"log/slog"
	"slices"
	"strings"
	"testing"

	"github.com/seregatipich/squad-admin-panel/apps/bridge/internal/rpc"
)

// authorize runs Authorize for one request and returns its verdict and the
// JSON records it logged.
func authorize(t *testing.T, role Role, method string) (rpc.Response, bool, []map[string]any) {
	t.Helper()
	var buf bytes.Buffer
	log := slog.New(slog.NewJSONHandler(&buf, nil))
	req := rpc.Request{ID: "req-7", Method: method}
	denied, ok := Authorize(log, testPeer, role, &req)
	var records []map[string]any
	for _, line := range strings.Split(strings.TrimSpace(buf.String()), "\n") {
		if line == "" {
			continue
		}
		var rec map[string]any
		if err := json.Unmarshal([]byte(line), &rec); err != nil {
			t.Fatalf("log line is not JSON: %q", line)
		}
		records = append(records, rec)
	}
	return denied, ok, records
}

// The role table of the T09 plan: what each consumer calls, confirmed against
// the bridge-client calls of apps/api/src and apps/workers/src/<role>.
var wantWorkerMethods = map[Role][]string{
	"log-ingest":      {"ping", "container_inspect", "container_logs_follow", "squad_log_retention_sweep"},
	"config-sync":     {"ping", "file_read", "file_atomic_write"},
	"metrics-sampler": {"ping", "container_stats_batch", "host_metrics"},
	"scheduler":       {"ping", "container_inspect", "container_stop", "container_start"},
}

var apiExcluded = []string{"container_start", "container_stats_batch", "squad_log_retention_sweep"}

func grantedMethods(role Role) []string {
	var methods []string
	for method := range methodClasses {
		if allowed(role, method) {
			methods = append(methods, method)
		}
	}
	return methods
}

func allowed(role Role, method string) bool {
	var discard bytes.Buffer
	_, ok := Authorize(slog.New(slog.NewJSONHandler(&discard, nil)), testPeer, role, &rpc.Request{ID: "r", Method: method})
	return ok
}

func TestAuthorize_GrantsEachRoleExactlyItsMethods(t *testing.T) {
	for role, want := range wantWorkerMethods {
		if got := grantedMethods(role); !sameSet(got, want) {
			t.Errorf("%s may call %v, want %v", role, got, want)
		}
	}
	var wantAPI []string
	for _, method := range classifiedMethods() {
		if !slices.Contains(apiExcluded, method) {
			wantAPI = append(wantAPI, method)
		}
	}
	if got := grantedMethods(RoleAPI); !sameSet(got, wantAPI) {
		t.Errorf("api may call %v, want %v", got, wantAPI)
	}
}

func TestAuthorize_RefusesBackupRestoreOnTheMetricsSamplerSocket(t *testing.T) {
	denied, ok, records := authorize(t, "metrics-sampler", "backup_restore")
	if ok {
		t.Fatal("backup_restore was allowed on the metrics-sampler socket")
	}
	if denied.OK || denied.ID != "req-7" || denied.Error == nil || denied.Error.Code != rpc.CodeForbidden {
		t.Fatalf("denied response = %+v, want ok:false code forbidden for req-7", denied)
	}
	if !strings.Contains(denied.Error.Message, "metrics-sampler") {
		t.Errorf("message %q does not name the role", denied.Error.Message)
	}
	if len(records) != 1 {
		t.Fatalf("want one rpc_denied record, got %v", records)
	}
	want := map[string]any{
		"level": "WARN", "msg": "rpc_denied", "request_id": "req-7", "method": "backup_restore",
		"role": "metrics-sampler", "peer_uid": float64(1000), "peer_pid": float64(4242), "peer_user": "operator",
	}
	for key, value := range want {
		if records[0][key] != value {
			t.Errorf("%s = %v, want %v", key, records[0][key], value)
		}
	}

	if _, ok, records := authorize(t, RoleAPI, "backup_restore"); !ok || len(records) != 0 {
		t.Fatalf("backup_restore on the api socket: ok=%v records=%v, want allowed and unlogged", ok, records)
	}
}

func TestAuthorize_HostAgentRestartIsAPIOnly(t *testing.T) {
	for _, role := range Roles() {
		if ok := allowed(role, "host_agent_restart"); ok != (role == RoleAPI) {
			t.Errorf("host_agent_restart on %s: allowed=%v", role, ok)
		}
	}
}

// Every refusal leaves a record, read-only methods included, so probing a
// socket for methods outside its role is visible in the journal.
func TestAuthorize_LogsEveryRefusal(t *testing.T) {
	for _, role := range Roles() {
		for method := range methodClasses {
			denied, ok, records := authorize(t, role, method)
			if ok {
				if len(records) != 0 {
					t.Errorf("%s on %s was allowed but logged %v", method, role, records)
				}
				continue
			}
			if denied.Error == nil || denied.Error.Code != rpc.CodeForbidden {
				t.Errorf("%s on %s: response %+v, want forbidden", method, role, denied)
			}
			if len(records) != 1 || records[0]["msg"] != "rpc_denied" || records[0]["role"] != string(role) ||
				records[0]["method"] != method || records[0]["peer_uid"] != float64(1000) || records[0]["peer_pid"] != float64(4242) {
				t.Errorf("%s on %s: records %v", method, role, records)
			}
		}
	}
}

// A method missing from methodRoles fails closed with the dispatcher's own
// answer for it, on every socket, instead of reaching a handler.
func TestAuthorize_RefusesMethodsMissingFromTheTableAsUnknown(t *testing.T) {
	want := (&Dispatcher{}).Handle(t.Context(), &rpc.Request{ID: "req-7", Method: "no_such_method"}, nil)
	for _, role := range Roles() {
		denied, ok, records := authorize(t, role, "no_such_method")
		if ok {
			t.Fatalf("a method missing from methodRoles was allowed on %s", role)
		}
		if denied.Error == nil || want.Error == nil || *denied.Error != *want.Error || denied.ID != "req-7" {
			t.Fatalf("on %s: answered %+v, want the dispatcher's %+v", role, denied, want)
		}
		if denied.Error.Code != rpc.CodeInvalidArgs || denied.Error.Message != "unknown method: no_such_method" {
			t.Fatalf("on %s: answered %+v", role, denied.Error)
		}
		if len(records) != 0 {
			t.Fatalf("an unknown method is not a role refusal, yet logged %v", records)
		}
	}
}

// A method added to the dispatcher must be granted to its roles; one missing
// from methodRoles would answer invalid_args "unknown method" on every socket.
func TestMethodRoles_CoverEveryClassifiedMethodWithKnownRoles(t *testing.T) {
	var granted []string
	for method, methodRoleList := range methodRoles {
		granted = append(granted, method)
		if len(methodRoleList) == 0 {
			t.Errorf("%s is granted to no role", method)
		}
		for _, role := range methodRoleList {
			if _, ok := ParseRole(string(role)); !ok {
				t.Errorf("%s is granted to unknown role %q", method, role)
			}
		}
	}
	if !sameSet(granted, classifiedMethods()) {
		t.Fatalf("methodRoles and methodClasses differ:\n granted: %v\n classified: %v", granted, classifiedMethods())
	}
}

func TestParseRole(t *testing.T) {
	for _, name := range []string{"api", "log-ingest", "config-sync", "metrics-sampler", "scheduler"} {
		if role, ok := ParseRole(name); !ok || string(role) != name {
			t.Errorf("ParseRole(%q) = %q, %v", name, role, ok)
		}
	}
	for _, name := range []string{"", "panel-host-bridge.socket", "API", "worker-rcon"} {
		if _, ok := ParseRole(name); ok {
			t.Errorf("ParseRole(%q) accepted a name that is no role", name)
		}
	}
	got := Roles()
	got[0] = "tampered"
	if Roles()[0] != RoleAPI {
		t.Error("Roles must return a copy that callers cannot change")
	}
}
