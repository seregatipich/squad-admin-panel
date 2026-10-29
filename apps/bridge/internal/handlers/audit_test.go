package handlers

import (
	"bytes"
	"encoding/json"
	"log/slog"
	"os"
	"regexp"
	"sort"
	"strings"
	"testing"

	"github.com/seregatipich/squad-admin-panel/apps/bridge/internal/auth"
	"github.com/seregatipich/squad-admin-panel/apps/bridge/internal/rpc"
)

const leakProbe = "must not appear in any log line"

var testPeer = &auth.Peer{UID: 1000, PID: 4242, User: "operator"}

// auditRecords runs Audited for one request with a stub handler and returns
// the JSON records written to the log.
func auditRecords(t *testing.T, req rpc.Request, resp rpc.Response) (records []map[string]any, raw string) {
	t.Helper()
	var buf bytes.Buffer
	log := slog.New(slog.NewJSONHandler(&buf, nil))
	got := Audited(log, testPeer, "scheduler", &req, func() rpc.Response { return resp })
	if got.OK != resp.OK {
		t.Fatalf("Audited changed the response: %+v", got)
	}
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
	return records, buf.String()
}

func request(t *testing.T, method string, params any) rpc.Request {
	t.Helper()
	raw, err := json.Marshal(params)
	if err != nil {
		t.Fatal(err)
	}
	return rpc.Request{ID: "req-1", Method: method, Params: raw}
}

const (
	serverID = "019dbaa5-1234-7abc-8def-0123456789ab"
	dirPath  = "/var/lib/squad-panel/configs/" + serverID
)

func TestAudited_LogsEveryStateChangingMethodOnceAtStartAndOnceAtEnd(t *testing.T) {
	tests := []struct {
		method string
		params any
		class  MethodClass
		target string
	}{
		{"directory_delete", map[string]any{"path": dirPath}, ClassDestructive, dirPath},
		{"container_stop", map[string]any{"name": "squad-" + serverID, "timeout_sec": 30}, ClassDestructive, "squad-" + serverID},
		{"container_rm", map[string]any{"name": "squad-" + serverID}, ClassDestructive, "squad-" + serverID},
		{"docker_prune", map[string]any{}, ClassDestructive, ""},
		{"backup_restore", map[string]any{"snapshot_id": "abc123"}, ClassDestructive, "snapshot_id=abc123"},
		{"squad_log_retention_sweep", map[string]any{"archive_server_ids": []string{serverID}}, ClassDestructive, "archive_server_ids=1"},
		{"file_atomic_write", map[string]any{"path": dirPath + "/ServerConfig/Server.cfg", "content": leakProbe}, ClassMutating, dirPath + "/ServerConfig/Server.cfg"},
		{"ufw_rule", map[string]any{"action": "allow", "port": 7787, "proto": "udp", "comment": leakProbe}, ClassMutating, "allow 7787/udp"},
		{"ufw_rule", map[string]any{"action": "add", "port": 21114, "proto": "tcp", "from": "172.18.0.0/16"}, ClassMutating, "add 21114/tcp from 172.18.0.0/16 + remove 21114/tcp"},
		{"container_run", map[string]any{"server_id": serverID, "image": "squad-server:latest", "game_port": 7787}, ClassMutating, "server_id=" + serverID + " image=squad-server:latest"},
		{"container_run_rnsquadjs", map[string]any{"server_id": serverID, "env": map[string]string{"RCON_PASSWORD": leakProbe}}, ClassMutating, "server_id=" + serverID},
		{"container_start", map[string]any{"name": "squad-" + serverID}, ClassMutating, "squad-" + serverID},
		{"depot_update", nil, ClassMutating, ""},
		{"backup_run", nil, ClassMutating, ""},
		{"host_agent_restart", nil, ClassMutating, ""},
	}
	for _, tc := range tests {
		t.Run(tc.method, func(t *testing.T) {
			records, raw := auditRecords(t, request(t, tc.method, tc.params), rpc.NewSuccessResponse("req-1", nil))
			if len(records) != 2 {
				t.Fatalf("want a start and a done record, got %d: %s", len(records), raw)
			}
			start, done := records[0], records[1]
			if start["phase"] != "start" || done["phase"] != "done" {
				t.Fatalf("phases = %v, %v", start["phase"], done["phase"])
			}
			if _, hasOutcome := start["outcome"]; hasOutcome {
				t.Fatalf("start record must not carry an outcome: %v", start)
			}
			if done["outcome"] != "ok" {
				t.Fatalf("outcome = %v", done["outcome"])
			}
			for _, rec := range records {
				want := map[string]any{
					"level": "INFO", "msg": "rpc", "request_id": "req-1", "method": tc.method,
					"class": string(tc.class), "role": "scheduler", "peer_uid": float64(1000), "peer_pid": float64(4242),
					"peer_user": "operator", "target": tc.target,
				}
				for key, value := range want {
					if rec[key] != value {
						t.Errorf("%s = %v, want %v", key, rec[key], value)
					}
				}
			}
			if strings.Contains(raw, leakProbe) {
				t.Fatalf("request content leaked into the log: %s", raw)
			}
		})
	}
}

func TestAudited_ReadOnlyAndUnknownMethodsAreNotLogged(t *testing.T) {
	for method, class := range methodClasses {
		if class != ClassReadOnly {
			continue
		}
		t.Run(method, func(t *testing.T) {
			records, raw := auditRecords(t, request(t, method, map[string]any{"path": dirPath}), rpc.NewSuccessResponse("req-1", nil))
			if len(records) != 0 {
				t.Fatalf("read-only method was logged: %s", raw)
			}
		})
	}
	records, raw := auditRecords(t, request(t, "no_such_method", nil), rpc.NewErrorResponse("req-1", rpc.CodeInvalidArgs, "unknown method"))
	if len(records) != 0 {
		t.Fatalf("unknown method was logged: %s", raw)
	}
}

func TestAudited_OutcomeIsTheErrorCode(t *testing.T) {
	for _, code := range []string{rpc.CodeForbidden, rpc.CodeRuntimeError, rpc.CodeInvalidArgs, rpc.CodeInternal} {
		t.Run(code, func(t *testing.T) {
			records, _ := auditRecords(t, request(t, "directory_delete", map[string]any{"path": "/etc"}), rpc.NewErrorResponse("req-1", code, "nope"))
			if len(records) != 2 || records[1]["outcome"] != code {
				t.Fatalf("records = %v", records)
			}
		})
	}
}

func TestAudited_StartIsLoggedBeforeTheHandlerRuns(t *testing.T) {
	var buf bytes.Buffer
	log := slog.New(slog.NewJSONHandler(&buf, nil))
	req := request(t, "directory_delete", map[string]any{"path": dirPath})
	Audited(log, testPeer, RoleAPI, &req, func() rpc.Response {
		if !strings.Contains(buf.String(), `"phase":"start"`) {
			t.Error("the start record must be written before the handler runs")
		}
		return rpc.NewSuccessResponse("req-1", nil)
	})
}

func TestAudited_SanitizesTheTarget(t *testing.T) {
	long := dirPath + strings.Repeat("a", 500)
	records, _ := auditRecords(t, request(t, "directory_delete", map[string]any{"path": "/x\n{\"forged\":1}" + long}), rpc.NewErrorResponse("req-1", rpc.CodeForbidden, "no"))
	target, _ := records[0]["target"].(string)
	if strings.ContainsAny(target, "\n\r") {
		t.Errorf("control characters survived: %q", target)
	}
	if len([]rune(target)) > maxAuditTargetRunes+3 {
		t.Errorf("target not capped: %d runes", len([]rune(target)))
	}

	records, _ = auditRecords(t, rpc.Request{ID: "r", Method: "directory_delete", Params: json.RawMessage(`{not json`)}, rpc.NewErrorResponse("r", rpc.CodeInvalidArgs, "bad"))
	if records[0]["target"] != "" {
		t.Errorf("malformed params must give an empty target, got %v", records[0]["target"])
	}
}

// dispatchedMethods returns the method names of the case labels in
// handlers.go, the same extraction packages/shared-config/test/bridge-go-parity.test.ts uses.
func dispatchedMethods(t *testing.T) []string {
	t.Helper()
	src, err := os.ReadFile("handlers.go")
	if err != nil {
		t.Fatal(err)
	}
	var methods []string
	for _, m := range regexp.MustCompile(`(?m)^\s*case "([a-z_]+)":`).FindAllStringSubmatch(string(src), -1) {
		methods = append(methods, m[1])
	}
	return methods
}

func classifiedMethods() []string {
	methods := make([]string, 0, len(methodClasses))
	for method := range methodClasses {
		methods = append(methods, method)
	}
	sort.Strings(methods)
	return methods
}

func sameSet(a, b []string) bool {
	a, b = append([]string(nil), a...), append([]string(nil), b...)
	sort.Strings(a)
	sort.Strings(b)
	return strings.Join(a, ",") == strings.Join(b, ",")
}

// A method added to the dispatcher must be classified as logged or unlogged;
// otherwise a new destructive RPC would silently skip the audit trail.
func TestMethodClasses_CoverEveryDispatchedMethod(t *testing.T) {
	if dispatched := dispatchedMethods(t); !sameSet(dispatched, classifiedMethods()) {
		t.Fatalf("methodClasses (audit.go) and the dispatch switch (handlers.go) differ:\n dispatched: %v\n classified: %v",
			dispatched, classifiedMethods())
	}
}

func TestMethodClasses_CoverEveryAllowlistedMethod(t *testing.T) {
	src, err := os.ReadFile("../../../../packages/shared-config/src/bridge-methods.ts")
	if err != nil {
		t.Fatalf("read the TS allowlist: %v", err)
	}
	list := regexp.MustCompile(`(?s)BRIDGE_METHODS = \[(.*?)\] as const`).FindSubmatch(src)
	if list == nil {
		t.Fatal("BRIDGE_METHODS not found in bridge-methods.ts")
	}
	var allowlisted []string
	for _, m := range regexp.MustCompile(`'([a-z_]+)'`).FindAllSubmatch(list[1], -1) {
		allowlisted = append(allowlisted, string(m[1]))
	}
	if !sameSet(allowlisted, classifiedMethods()) {
		t.Fatalf("methodClasses (audit.go) and BRIDGE_METHODS differ:\n allowlisted: %v\n classified: %v",
			allowlisted, classifiedMethods())
	}
}

func TestClassOf(t *testing.T) {
	if class, ok := ClassOf("directory_delete"); !ok || class != ClassDestructive {
		t.Errorf("directory_delete = %v, %v", class, ok)
	}
	if _, ok := ClassOf("nope"); ok {
		t.Error("unknown method reported as known")
	}
}
