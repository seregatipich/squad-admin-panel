package main

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"sort"
	"strings"
	"sync/atomic"
	"syscall"
	"testing"
	"time"

	"github.com/seregatipich/squad-admin-panel/apps/bridge/internal/handlers"
	"github.com/seregatipich/squad-admin-panel/apps/bridge/internal/rpc"
	"github.com/seregatipich/squad-admin-panel/apps/bridge/internal/runner"
)

// helperModeEnv makes the test binary act as the bridge instead of running
// tests, so a test can start it with real systemd socket-activation fds.
const helperModeEnv = "PANEL_BRIDGE_TEST_HELPER"

func TestMain(m *testing.M) {
	switch os.Getenv(helperModeEnv) {
	case "":
		os.Exit(m.Run())
	case "pick":
		listeners, err := pickListeners()
		if err != nil {
			fmt.Println("error:", err)
			os.Exit(3)
		}
		for _, l := range listeners {
			fmt.Printf("%s=%s\n", l.role, l.Addr().String())
		}
		os.Exit(0)
	case "main":
		main()
		os.Exit(0)
	}
}

// countingRunner succeeds at every docker invocation and counts them, so a
// test can tell whether a handler ran.
type countingRunner struct{ calls atomic.Int32 }

func (r *countingRunner) Run(context.Context, string, []string, []string) ([]byte, []byte, int, error) {
	r.calls.Add(1)
	return nil, nil, 0, nil
}

func (r *countingRunner) Stream(context.Context, string, []string, []string, func([]byte), func([]byte)) (int, error) {
	r.calls.Add(1)
	return 0, nil
}

// roleSession serves one real Unix-socket connection with role and returns
// the client end, the runner behind the dispatcher and the JSON log records.
func roleSession(t *testing.T, role handlers.Role) (client *net.UnixConn, fake *countingRunner, records func() []map[string]any) {
	t.Helper()
	trustCurrentUser(t)
	fake = &countingRunner{}
	disp := &handlers.Dispatcher{Docker: runner.NewDocker(fake)}
	server, client := connectedPair(t)
	var logs syncBuffer
	done := make(chan struct{})
	go func() {
		defer close(done)
		serveConn(context.Background(), nil, slog.New(slog.NewJSONHandler(&logs, nil)), server, disp, role)
	}()
	records = func() []map[string]any {
		_ = client.Close()
		waitSignal(t, done, "serveConn to return")
		var out []map[string]any
		for _, line := range strings.Split(strings.TrimSpace(logs.String()), "\n") {
			var rec map[string]any
			if err := json.Unmarshal([]byte(line), &rec); err != nil {
				t.Fatalf("log line is not JSON: %q", line)
			}
			out = append(out, rec)
		}
		return out
	}
	return client, fake, records
}

func call(t *testing.T, conn net.Conn, id, method, params string) rpc.Response {
	t.Helper()
	writeJSONFrame(t, conn, rpc.Request{ID: id, Method: method, Params: json.RawMessage(params)})
	return readResponse(t, conn, 5*time.Second)
}

func recordsWithMsg(records []map[string]any, msg string) []map[string]any {
	var out []map[string]any
	for _, rec := range records {
		if rec["msg"] == msg {
			out = append(out, rec)
		}
	}
	return out
}

func TestServeRoleConn_RefusesBackupRestoreOnTheMetricsSamplerSocket(t *testing.T) {
	client, fake, records := roleSession(t, "metrics-sampler")
	resp := call(t, client, "restore-1", "backup_restore", `{"snapshot_id":"abc12345"}`)
	if resp.OK || resp.ID != "restore-1" || resp.Error == nil || resp.Error.Code != rpc.CodeForbidden ||
		!strings.Contains(resp.Error.Message, "metrics-sampler socket") {
		t.Fatalf("backup_restore on metrics-sampler = %+v, want the role's forbidden answer", resp)
	}
	if resp := call(t, client, "ping-1", "ping", ``); !resp.OK {
		t.Fatalf("the connection must stay usable after a refusal; ping = %+v", resp)
	}
	logged := records()
	if n := fake.calls.Load(); n != 0 {
		t.Fatalf("the refused request reached the runner %d times", n)
	}
	denied := recordsWithMsg(logged, "rpc_denied")
	if len(denied) != 1 || denied[0]["method"] != "backup_restore" || denied[0]["role"] != "metrics-sampler" ||
		denied[0]["peer_uid"] != float64(os.Getuid()) || denied[0]["peer_pid"] != float64(os.Getpid()) {
		t.Fatalf("rpc_denied records = %v", denied)
	}
	if audited := recordsWithMsg(logged, "rpc"); len(audited) != 0 {
		t.Fatalf("a refused request must not start an audited call: %v", audited)
	}
}

func TestServeRoleConn_BackupRestoreReachesTheHandlerOnTheAPISocket(t *testing.T) {
	client, _, records := roleSession(t, handlers.RoleAPI)
	// Without a snapshot id the handler itself answers invalid_args, which
	// only happens once the request got past the role check.
	resp := call(t, client, "restore-1", "backup_restore", `{}`)
	if resp.Error == nil || resp.Error.Code != rpc.CodeInvalidArgs || resp.Error.Message != "snapshot_id is required" {
		t.Fatalf("backup_restore on api = %+v, want the handler's invalid_args", resp)
	}
	logged := records()
	if denied := recordsWithMsg(logged, "rpc_denied"); len(denied) != 0 {
		t.Fatalf("api call was refused: %v", denied)
	}
	audited := recordsWithMsg(logged, "rpc")
	if len(audited) != 2 || audited[0]["role"] != "api" || audited[1]["role"] != "api" {
		t.Fatalf("audit records = %v, want start and done with role api", audited)
	}
}

func TestServeRoleConn_ContainerStopRunsOnlyOnItsRoles(t *testing.T) {
	params := `{"name":"` + testContainer + `","timeout_sec":5}`

	client, fake, records := roleSession(t, "config-sync")
	if resp := call(t, client, "stop-1", "container_stop", params); resp.Error == nil || resp.Error.Code != rpc.CodeForbidden {
		t.Fatalf("container_stop on config-sync = %+v, want forbidden", resp)
	}
	records()
	if n := fake.calls.Load(); n != 0 {
		t.Fatalf("refused container_stop ran docker %d times", n)
	}

	client, fake, records = roleSession(t, "scheduler")
	if resp := call(t, client, "stop-2", "container_stop", params); !resp.OK {
		t.Fatalf("container_stop on scheduler = %+v, want ok", resp)
	}
	audited := recordsWithMsg(records(), "rpc")
	if n := fake.calls.Load(); n != 1 {
		t.Fatalf("container_stop on scheduler ran docker %d times, want 1", n)
	}
	if len(audited) != 2 || audited[1]["role"] != "scheduler" || audited[1]["outcome"] != "ok" {
		t.Fatalf("audit records = %v, want role scheduler", audited)
	}
}

func TestServeRoleConn_UnknownMethodKeepsInvalidArgs(t *testing.T) {
	client, _, records := roleSession(t, "scheduler")
	resp := call(t, client, "x-1", "no_such_method", ``)
	if resp.Error == nil || resp.Error.Code != rpc.CodeInvalidArgs {
		t.Fatalf("unknown method = %+v, want invalid_args", resp)
	}
	if denied := recordsWithMsg(records(), "rpc_denied"); len(denied) != 0 {
		t.Fatalf("an unknown method is not a role refusal: %v", denied)
	}
}

// serve accepts on every listener and answers each connection with the
// role of the listener it arrived on.
func TestServeRoles_ServesEachListenerWithItsRole(t *testing.T) {
	trustCurrentUser(t)
	disp := &handlers.Dispatcher{Docker: runner.NewDocker(&countingRunner{}), RestartCommand: func() *exec.Cmd { return nil }}
	dir := t.TempDir()
	listen := func(name string, role handlers.Role) (roleListener, string) {
		path := filepath.Join(dir, name)
		l, err := net.Listen("unix", path)
		if err != nil {
			t.Fatalf("listen: %v", err)
		}
		return roleListener{Listener: l, role: role}, path
	}
	api, apiPath := listen("api.sock", handlers.RoleAPI)
	logIngest, logIngestPath := listen("log-ingest.sock", "log-ingest")

	drain := make(chan struct{})
	hardCtx, hardStop := context.WithCancel(context.Background())
	defer hardStop()
	done := make(chan struct{})
	go func() {
		defer close(done)
		serve([]roleListener{api, logIngest}, discardLog(), disp, drain, hardCtx, time.Second)
	}()

	dial := func(path string) net.Conn {
		conn, err := net.Dial("unix", path)
		if err != nil {
			t.Fatalf("dial %s: %v", path, err)
		}
		t.Cleanup(func() { _ = conn.Close() })
		return conn
	}
	apiConn, logIngestConn := dial(apiPath), dial(logIngestPath)
	if resp := call(t, logIngestConn, "r-1", "host_agent_restart", ``); resp.Error == nil || resp.Error.Code != rpc.CodeForbidden {
		t.Fatalf("host_agent_restart on log-ingest = %+v, want forbidden", resp)
	}
	// An unknown field makes the sweep handler answer invalid_args before it
	// touches any file, so neither call can sweep real logs.
	sweep := `{"unknown_field":1}`
	if resp := call(t, logIngestConn, "s-1", "squad_log_retention_sweep", sweep); resp.Error == nil || resp.Error.Code != rpc.CodeInvalidArgs {
		t.Fatalf("squad_log_retention_sweep on log-ingest = %+v, want the handler's invalid_args", resp)
	}
	if resp := call(t, apiConn, "r-2", "host_agent_restart", ``); !resp.OK {
		t.Fatalf("host_agent_restart on api = %+v, want ok", resp)
	}
	if resp := call(t, apiConn, "s-2", "squad_log_retention_sweep", sweep); resp.Error == nil || resp.Error.Code != rpc.CodeForbidden {
		t.Fatalf("squad_log_retention_sweep on api = %+v, want forbidden", resp)
	}

	_ = api.Close()
	_ = logIngest.Close()
	close(drain)
	waitSignal(t, done, "serve to return once every listener closed and drained")
}

// stubActivation makes pickListeners see the named sockets as if systemd had
// passed them.
func stubActivation(t *testing.T, names ...string) map[string][]net.Listener {
	t.Helper()
	named := map[string][]net.Listener{}
	for i, name := range names {
		l, err := net.Listen("unix", filepath.Join(t.TempDir(), fmt.Sprintf("%d.sock", i)))
		if err != nil {
			t.Fatalf("listen: %v", err)
		}
		t.Cleanup(func() { _ = l.Close() })
		named[name] = append(named[name], l)
	}
	prev := listenersWithNames
	listenersWithNames = func() (map[string][]net.Listener, error) { return named, nil }
	t.Cleanup(func() { listenersWithNames = prev })
	return named
}

func TestPickListeners_TagsEverySystemdSocketWithItsRole(t *testing.T) {
	named := stubActivation(t, "api", "log-ingest", "config-sync", "metrics-sampler", "scheduler")
	listeners, err := pickListeners()
	if err != nil {
		t.Fatalf("pickListeners: %v", err)
	}
	var got []string
	for _, l := range listeners {
		if named[string(l.role)][0] != l.Listener {
			t.Errorf("listener %v tagged with the wrong role %s", l.Addr(), l.role)
		}
		got = append(got, string(l.role))
	}
	sort.Strings(got)
	if want := []string{"api", "config-sync", "log-ingest", "metrics-sampler", "scheduler"}; !slices.Equal(got, want) {
		t.Fatalf("roles = %v, want %v", got, want)
	}
}

// captureDefaultLog routes slog's default logger, which pickListeners writes
// to, into a buffer for the rest of the test.
func captureDefaultLog(t *testing.T) *syncBuffer {
	t.Helper()
	var logs syncBuffer
	prev := slog.Default()
	slog.SetDefault(slog.New(slog.NewJSONHandler(&logs, nil)))
	t.Cleanup(func() { slog.SetDefault(prev) })
	return &logs
}

func TestPickListeners_LogsOneErrorNamingEveryRoleWithoutASocket(t *testing.T) {
	logs := captureDefaultLog(t)
	stubActivation(t, "api", "log-ingest")
	listeners, err := pickListeners()
	if err != nil || len(listeners) != 2 {
		t.Fatalf("pickListeners = %d listeners, %v; want the two passed sockets served", len(listeners), err)
	}
	var errorRecords []map[string]any
	for _, line := range strings.Split(strings.TrimSpace(logs.String()), "\n") {
		var rec map[string]any
		if err := json.Unmarshal([]byte(line), &rec); err != nil {
			t.Fatalf("log line is not JSON: %q", line)
		}
		if rec["level"] == "ERROR" {
			errorRecords = append(errorRecords, rec)
		}
	}
	if len(errorRecords) != 1 {
		t.Fatalf("want one ERROR record, got %v", errorRecords)
	}
	missing, _ := errorRecords[0]["missing_roles"].([]any)
	if fmt.Sprint(missing) != "[config-sync metrics-sampler scheduler]" {
		t.Fatalf("missing_roles = %v, want config-sync, metrics-sampler, scheduler", errorRecords[0]["missing_roles"])
	}
}

func TestPickListeners_LogsNoErrorWhenEveryRoleHasASocket(t *testing.T) {
	logs := captureDefaultLog(t)
	stubActivation(t, "api", "log-ingest", "config-sync", "metrics-sampler", "scheduler")
	if _, err := pickListeners(); err != nil {
		t.Fatal(err)
	}
	if out := logs.String(); strings.Contains(out, `"level":"ERROR"`) {
		t.Fatalf("unexpected error log: %s", out)
	}
}

func TestPickListeners_RefusesASocketThatNamesNoRole(t *testing.T) {
	stubActivation(t, "api", "panel-host-bridge.socket")
	listeners, err := pickListeners()
	if err == nil {
		t.Fatalf("pickListeners accepted an unknown socket name: %v", listeners)
	}
	if !strings.Contains(err.Error(), `"panel-host-bridge.socket"`) {
		t.Fatalf("error %q does not name the socket", err)
	}
}

func TestPickListeners_ReportsAnActivationError(t *testing.T) {
	prev := listenersWithNames
	listenersWithNames = func() (map[string][]net.Listener, error) { return nil, errors.New("boom") }
	t.Cleanup(func() { listenersWithNames = prev })
	if _, err := pickListeners(); err == nil || !strings.Contains(err.Error(), "systemd activation: boom") {
		t.Fatalf("err = %v", err)
	}
}

// startActivated runs the test binary in helper mode the way systemd starts
// the bridge: the sockets on fds 3.., LISTEN_FDS, LISTEN_FDNAMES and a
// LISTEN_PID equal to the bridge's own pid.
func startActivated(t *testing.T, mode string, names ...string) (stdout, stderr string, exitCode int) {
	t.Helper()
	var files []*os.File
	for i := range names {
		l, err := net.ListenUnix("unix", &net.UnixAddr{Name: filepath.Join(t.TempDir(), fmt.Sprintf("s%d.sock", i)), Net: "unix"})
		if err != nil {
			t.Fatalf("listen: %v", err)
		}
		f, err := l.File()
		if err != nil {
			t.Fatalf("listener file: %v", err)
		}
		_ = l.Close()
		t.Cleanup(func() { _ = f.Close() })
		files = append(files, f)
	}
	cmd := exec.Command("/bin/sh", "-c", `LISTEN_PID=$$ exec "$0"`, os.Args[0])
	cmd.Env = append(os.Environ(),
		helperModeEnv+"="+mode,
		fmt.Sprintf("LISTEN_FDS=%d", len(files)),
		"LISTEN_FDNAMES="+strings.Join(names, ":"),
		"NOTIFY_SOCKET=",
		"WATCHDOG_USEC=",
	)
	cmd.ExtraFiles = files
	var out, errOut strings.Builder
	cmd.Stdout, cmd.Stderr = &out, &errOut
	err := cmd.Run()
	var exitErr *exec.ExitError
	if err != nil && !errors.As(err, &exitErr) {
		t.Fatalf("run helper: %v", err)
	}
	return out.String(), errOut.String(), cmd.ProcessState.ExitCode()
}

// The template instances differ only in FileDescriptorName=%i; the real
// go-systemd activation must tell them apart by that name alone.
func TestPickListeners_ReadsRolesFromSystemdFileDescriptorNames(t *testing.T) {
	stdout, stderr, code := startActivated(t, "pick", "api", "log-ingest", "scheduler")
	if code != 0 {
		t.Fatalf("helper exited %d: %s%s", code, stdout, stderr)
	}
	var roles []string
	for _, line := range strings.Split(strings.TrimSpace(stdout), "\n") {
		role, _, _ := strings.Cut(line, "=")
		roles = append(roles, role)
	}
	sort.Strings(roles)
	if want := []string{"api", "log-ingest", "scheduler"}; !slices.Equal(roles, want) {
		t.Fatalf("roles = %v, want %v (output %q)", roles, want, stdout)
	}
}

func TestMain_RefusesToStartWhenSystemdPassesAnUnknownSocketName(t *testing.T) {
	stdout, stderr, code := startActivated(t, "main", "api", "worker-rcon")
	if code != 1 {
		t.Fatalf("bridge exited %d, want 1: %s%s", code, stdout, stderr)
	}
	if !strings.Contains(stderr, `"msg":"listen"`) || !strings.Contains(stderr, `worker-rcon`) {
		t.Fatalf("stderr does not explain the refusal: %s", stderr)
	}
	if strings.Contains(stderr, "panel-host-bridge listening") {
		t.Fatalf("bridge started listening before refusing: %s", stderr)
	}
}

// main serves the development fallback socket as the api role and drains on
// SIGTERM.
func TestMain_ServesTheFallbackSocketAndStopsOnSIGTERM(t *testing.T) {
	trustCurrentUser(t)
	sock := filepath.Join(t.TempDir(), "bridge.sock")
	t.Setenv("PANEL_BRIDGE_SOCK", sock)
	t.Setenv("NOTIFY_SOCKET", "")
	t.Setenv("WATCHDOG_USEC", "")
	prevSink := handlers.DiagSink
	handlers.DiagSink = io.Discard
	prevLogger := slog.Default()
	t.Cleanup(func() {
		handlers.DiagSink = prevSink
		slog.SetDefault(prevLogger)
	})

	done := make(chan struct{})
	go func() {
		defer close(done)
		main()
	}()
	var conn net.Conn
	deadline := time.Now().Add(5 * time.Second)
	for {
		var err error
		if conn, err = net.Dial("unix", sock); err == nil {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("bridge never listened on %s: %v", sock, err)
		}
		time.Sleep(10 * time.Millisecond)
	}
	defer conn.Close()
	// An answered request proves serve runs, which main starts only after it
	// has installed its SIGTERM handler.
	if resp := call(t, conn, "ping-1", "ping", ``); !resp.OK {
		t.Fatalf("ping = %+v", resp)
	}
	// Were the role check broken, the sweep handler would answer invalid_args
	// for the unknown field before touching any file.
	if resp := call(t, conn, "sweep-1", "squad_log_retention_sweep", `{"unknown_field":1}`); resp.Error == nil || resp.Error.Code != rpc.CodeForbidden {
		t.Fatalf("squad_log_retention_sweep on the fallback api socket = %+v, want forbidden", resp)
	}
	if err := syscall.Kill(os.Getpid(), syscall.SIGTERM); err != nil {
		t.Fatalf("signal: %v", err)
	}
	if _, err := bufio.NewReader(conn).ReadByte(); err == nil {
		t.Fatal("connection still open after the drain")
	}
	waitSignal(t, done, "main to return after SIGTERM")
	if _, err := net.Dial("unix", sock); err == nil {
		t.Fatal("the socket still accepts connections after shutdown")
	}
}

// unitValues maps "[Section]Key" to the value of every Key= line of a unit
// file.
func unitValues(t *testing.T, path string) map[string]string {
	t.Helper()
	src, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("read unit: %v", err)
	}
	values := map[string]string{}
	section := ""
	for _, line := range strings.Split(string(src), "\n") {
		line = strings.TrimSpace(line)
		if strings.HasPrefix(line, "[") {
			section = line
			continue
		}
		if key, value, ok := strings.Cut(line, "="); ok && !strings.HasPrefix(line, "#") {
			values[section+key] = value
		}
	}
	return values
}

func workerRoles() []string {
	var names []string
	for _, role := range handlers.Roles() {
		if role != handlers.RoleAPI {
			names = append(names, string(role))
		}
	}
	return names
}

// The units, the tmpfiles snippet and both scripts each name the worker roles
// again; they must name exactly the bridge's roles, or a role would have no
// socket (or a socket the bridge refuses to start with).
func TestDeploy_OneSocketPerRole(t *testing.T) {
	const deploy = "../../deploy/"
	apiSocket := unitValues(t, deploy+"panel-host-bridge.socket")
	template := unitValues(t, deploy+"panel-host-bridge@.socket")
	if apiSocket["[Socket]FileDescriptorName"] != "api" {
		t.Errorf("panel-host-bridge.socket FileDescriptorName = %q, want api", apiSocket["[Socket]FileDescriptorName"])
	}
	for key, want := range map[string]string{
		"[Socket]ListenStream":       "/run/panel-host-bridge/%i/bridge.sock",
		"[Socket]FileDescriptorName": "%i",
		"[Socket]Service":            "panel-host-bridge.service",
	} {
		if template[key] != want {
			t.Errorf("template %s = %q, want %q", key, template[key], want)
		}
	}
	for _, key := range []string{"SocketMode", "SocketUser", "SocketGroup", "RemoveOnStop", "PassCredentials", "Accept"} {
		if template["[Socket]"+key] == "" || template["[Socket]"+key] != apiSocket["[Socket]"+key] {
			t.Errorf("template %s = %q, want the api socket's %q", key, template["[Socket]"+key], apiSocket["[Socket]"+key])
		}
	}

	wantSockets := []string{"panel-host-bridge.socket"}
	for _, role := range workerRoles() {
		wantSockets = append(wantSockets, "panel-host-bridge@"+role+".socket")
	}
	service := unitValues(t, deploy+"panel-host-bridge.service")
	if got := strings.Fields(service["[Service]Sockets"]); !slices.Equal(got, wantSockets) {
		t.Errorf("service Sockets= %v, want %v", got, wantSockets)
	}
	after := strings.Fields(service["[Unit]After"])
	for _, socket := range wantSockets {
		if !slices.Contains(after, socket) {
			t.Errorf("service After= lacks %s: %v", socket, after)
		}
	}

	tmpfiles, err := os.ReadFile(deploy + "panel-host-bridge.tmpfiles.conf")
	if err != nil {
		t.Fatal(err)
	}
	var roleDirs []string
	for _, line := range strings.Split(string(tmpfiles), "\n") {
		if dir, ok := strings.CutPrefix(line, "d /run/panel-host-bridge/"); ok {
			fields := strings.Fields(dir)
			if strings.Join(fields[1:], " ") != "0750 root panel -" {
				t.Errorf("tmpfiles line %q, want 0750 root panel -", line)
			}
			roleDirs = append(roleDirs, fields[0])
		}
	}
	if !slices.Equal(roleDirs, workerRoles()) {
		t.Errorf("tmpfiles role directories %v, want %v", roleDirs, workerRoles())
	}

	for script, pattern := range map[string]string{
		"../../../../infrastructure/operations/install-host-bridge.sh": "\nWORKER_ROLES=(",
		"../../../../infrastructure/operations/uninstall.sh":           "\n  for role in ",
	} {
		src, err := os.ReadFile(script)
		if err != nil {
			t.Fatal(err)
		}
		_, rest, ok := strings.Cut(string(src), pattern)
		if !ok {
			t.Errorf("%s: role list %q not found", script, pattern)
			continue
		}
		list, _, _ := strings.Cut(rest, "\n")
		list = strings.TrimSuffix(strings.TrimSuffix(list, "; do"), ")")
		if got := strings.Fields(list); !slices.Equal(got, workerRoles()) {
			t.Errorf("%s names roles %v, want %v", script, got, workerRoles())
		}
	}
}

// scriptedListener hands out a fixed sequence of Accept results and then
// reports itself closed.
type scriptedListener struct {
	net.Listener
	results chan acceptResult
}

type acceptResult struct {
	conn net.Conn
	err  error
}

func (l *scriptedListener) Accept() (net.Conn, error) {
	if r, ok := <-l.results; ok {
		return r.conn, r.err
	}
	return nil, net.ErrClosed
}

// An accept error or a connection that is not a Unix socket is logged and
// skipped; the loop keeps accepting until the listener is closed.
func TestServeRoles_SkipsAcceptErrorsAndNonUnixConnections(t *testing.T) {
	pipeServer, pipeClient := net.Pipe()
	defer pipeClient.Close()
	results := make(chan acceptResult, 2)
	results <- acceptResult{err: errors.New("too many open files")}
	results <- acceptResult{conn: pipeServer}
	close(results)

	var logs syncBuffer
	done := make(chan struct{})
	go func() {
		defer close(done)
		serve([]roleListener{{Listener: &scriptedListener{results: results}, role: "scheduler"}},
			slog.New(slog.NewJSONHandler(&logs, nil)), &handlers.Dispatcher{}, nil, context.Background(), time.Second)
	}()
	waitSignal(t, done, "serve to return once the listener reports closed")

	_ = pipeClient.SetWriteDeadline(time.Now().Add(time.Second))
	if _, err := pipeClient.Write([]byte{0}); !errors.Is(err, io.ErrClosedPipe) {
		t.Error("the non-Unix connection was left open")
	}
	out := logs.String()
	if !strings.Contains(out, `"msg":"accept"`) || !strings.Contains(out, `"role":"scheduler"`) {
		t.Errorf("accept error not logged with its role: %s", out)
	}
	if !strings.Contains(out, `"msg":"unexpected conn type"`) {
		t.Errorf("non-Unix connection not logged: %s", out)
	}
}
