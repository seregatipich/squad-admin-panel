package runner

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/seregatipich/squad-admin-panel/apps/bridge/internal/runner/runnertest"
	"github.com/seregatipich/squad-admin-panel/apps/bridge/internal/validate"
)

// #53: an injected multihome must be refused before `docker run` is invoked.
func TestDockerRunRejectsNonIPMultihome(t *testing.T) {
	for _, multihome := range []string{"0.0.0.0 -ExecCmds=quit", "localhost"} {
		f := &runnertest.Fake{Stdout: []byte("containerid\n")}
		d := NewDocker(f)
		_, err := d.Run(context.Background(), ContainerRunSpec{
			ServerID:    "019dbb45-3556-751f-9124-d4cf0e6b0053",
			Image:       "squad-server:latest",
			GamePort:    7788,
			QueryPort:   27166,
			BeaconPort:  15001,
			RCONPort:    21115,
			Multihome:   multihome,
			ConfigsHost: "/var/lib/squad-panel/configs/019dbb45-3556-751f-9124-d4cf0e6b0053/ServerConfig",
			SavedHost:   "/var/lib/squad-panel/saved/019dbb45-3556-751f-9124-d4cf0e6b0053",
			DepotVolume: "squad-depot",
		})
		if !errors.Is(err, validate.ErrForbidden) {
			t.Errorf("multihome %q: expected ErrForbidden, got %v", multihome, err)
		}
		if len(f.Calls) != 0 {
			t.Errorf("multihome %q: expected no docker call, got %d", multihome, len(f.Calls))
		}
	}
}

func TestDockerRunComposesCommand(t *testing.T) {
	f := &runnertest.Fake{Stdout: []byte("containerid\n")}
	d := NewDocker(f)
	spec := ContainerRunSpec{
		ServerID:    "019dbb45-3556-751f-9124-d4cf0e6b0053",
		Image:       "squad-server:latest",
		GamePort:    7788,
		QueryPort:   27166,
		BeaconPort:  15001,
		RCONPort:    21115,
		MaxPlayers:  20,
		Tickrate:    50,
		Multihome:   "0.0.0.0",
		ConfigsHost: "/var/lib/squad-panel/configs/019dbb45-3556-751f-9124-d4cf0e6b0053/ServerConfig",
		SavedHost:   "/var/lib/squad-panel/saved/019dbb45-3556-751f-9124-d4cf0e6b0053",
		DepotVolume: "squad-depot",
	}
	out, err := d.Run(context.Background(), spec)
	if err != nil {
		t.Fatalf("unexpected err: %v", err)
	}
	if out != "containerid" {
		t.Errorf("expected containerid, got %q", out)
	}
	if len(f.Calls) != 1 {
		t.Fatalf("expected 1 call, got %d", len(f.Calls))
	}
	args := strings.Join(f.Calls[0].Args, " ")
	for _, must := range []string{
		"--pull never",
		"--network host",
		"--name squad-019dbb45-3556-751f-9124-d4cf0e6b0053",
		"squad-depot:/squad:ro",
		"/var/lib/squad-panel/configs/019dbb45-3556-751f-9124-d4cf0e6b0053/ServerConfig:/squad/SquadGame/ServerConfig:rw",
		"panel.server_id=019dbb45-3556-751f-9124-d4cf0e6b0053",
		"Port=7788",
		"RCONPORT=21115",
		"FIXEDMAXPLAYERS=20",
	} {
		if !strings.Contains(args, must) {
			t.Errorf("expected args to contain %q, got: %s", must, args)
		}
	}
}

// TestDockerRunPullNeverPreventsRegistryPull guards the explicit `--pull never`
// flag added so that a missing local image returns a clean error instead of
// docker reaching out to Docker Hub for `squad-server:latest` (which would
// fail with `pull access denied`).
func TestDockerRunPullNeverPreventsRegistryPull(t *testing.T) {
	f := &runnertest.Fake{Stdout: []byte("cid\n")}
	d := NewDocker(f)
	spec := ContainerRunSpec{
		ServerID:    "019dbb45-3556-751f-9124-d4cf0e6b0053",
		Image:       "squad-server:latest",
		GamePort:    7788,
		QueryPort:   27166,
		BeaconPort:  15001,
		RCONPort:    21115,
		MaxPlayers:  20,
		Tickrate:    50,
		Multihome:   "0.0.0.0",
		ConfigsHost: "/var/lib/squad-panel/configs/019dbb45-3556-751f-9124-d4cf0e6b0053/ServerConfig",
		SavedHost:   "/var/lib/squad-panel/saved/019dbb45-3556-751f-9124-d4cf0e6b0053",
		DepotVolume: "squad-depot",
	}
	if _, err := d.Run(context.Background(), spec); err != nil {
		t.Fatalf("unexpected err: %v", err)
	}
	args := f.Calls[0].Args
	// `--pull` and `never` MUST be adjacent to form a single docker flag.
	for i := 0; i < len(args)-1; i++ {
		if args[i] == "--pull" {
			if args[i+1] != "never" {
				t.Fatalf("--pull followed by %q, want never", args[i+1])
			}
			return
		}
	}
	t.Fatalf("--pull never not found in args: %v", args)
}

func TestDockerRunRejectsBadImage(t *testing.T) {
	d := NewDocker(&runnertest.Fake{})
	spec := ContainerRunSpec{
		ServerID: "019dbb45-3556-751f-9124-d4cf0e6b0053",
		Image:    "alpine:latest",
	}
	if _, err := d.Run(context.Background(), spec); err == nil {
		t.Errorf("expected error for non-allowlisted image")
	}
}

func TestDockerRunRejectsBadMount(t *testing.T) {
	d := NewDocker(&runnertest.Fake{})
	spec := ContainerRunSpec{
		ServerID:    "019dbb45-3556-751f-9124-d4cf0e6b0053",
		Image:       "squad-server:latest",
		ConfigsHost: "/etc/passwd",
		SavedHost:   "/var/lib/squad-panel/saved/019dbb45-3556-751f-9124-d4cf0e6b0053",
		DepotVolume: "squad-depot",
	}
	if _, err := d.Run(context.Background(), spec); err == nil {
		t.Errorf("expected error for /etc/passwd mount")
	}
}

// overlayReadOnlyStderr is a real excerpt of the OCI-runtime/containerd
// mount-race error from #266: docker start/run failing to create the
// SquadGame/Saved bind mountpoint because the overlay2 merged dir was
// transiently read-only.
const overlayReadOnlyStderr = `Error response from daemon: failed to create task for container: failed to create shim task: OCI runtime create failed: runc create failed: unable to start container process: error during container init: error mounting "/var/lib/squad-panel/saved/019dbb45-3556-751f-9124-d4cf0e6b0053" to rootfs at "/squad/SquadGame/Saved": create mountpoint for /squad/SquadGame/Saved mount: make mountpoint "/squad/SquadGame/Saved": mkdirat /var/lib/docker/overlay2/210321c25600648c2bb24ae53fd6a5d227db518936d5e6b75036885db88c7c12/merged/squad/SquadGame: read-only file system`

// zeroRetryBackoff eliminates the real 1s/2s sleep between retry attempts for
// the duration of a test, restoring the production values on cleanup.
func zeroRetryBackoff(t *testing.T) {
	t.Helper()
	orig := retryTransientDockerRunBackoff
	retryTransientDockerRunBackoff = []time.Duration{0, 0}
	t.Cleanup(func() { retryTransientDockerRunBackoff = orig })
}

func validRunSpec() ContainerRunSpec {
	return ContainerRunSpec{
		ServerID:    "019dbb45-3556-751f-9124-d4cf0e6b0053",
		Image:       "squad-server:latest",
		GamePort:    7788,
		QueryPort:   27166,
		BeaconPort:  15001,
		RCONPort:    21115,
		MaxPlayers:  20,
		Tickrate:    50,
		Multihome:   "0.0.0.0",
		ConfigsHost: "/var/lib/squad-panel/configs/019dbb45-3556-751f-9124-d4cf0e6b0053/ServerConfig",
		SavedHost:   "/var/lib/squad-panel/saved/019dbb45-3556-751f-9124-d4cf0e6b0053",
		DepotVolume: "squad-depot",
	}
}

func TestIsTransientDockerRunError(t *testing.T) {
	cases := []struct {
		name string
		err  error
		want bool
	}{
		{"nil error", nil, false},
		{"exact marker", errors.New("docker start exit 1: " + overlayReadOnlyStderr), true},
		{"different case", errors.New("...Read-Only File System"), true},
		{"unrelated error", errors.New("docker start exit 1: Error: No such container: foo"), false},
	}
	for _, tc := range cases {
		if got := isTransientDockerRunError(tc.err); got != tc.want {
			t.Errorf("%s: isTransientDockerRunError() = %v, want %v", tc.name, got, tc.want)
		}
	}
}

// TestDockerStartRetriesTransientReadOnlyFilesystemError covers #266: a
// containerd/overlay2 race can transiently fail `docker start` with a
// read-only-filesystem mount error that clears within a few seconds. The
// bridge must retry in place (no cleanup needed — Start operates on an
// existing container, not a fresh one) instead of failing the whole
// POST /servers/:id/start request on the first blip.
func TestDockerStartRetriesTransientReadOnlyFilesystemError(t *testing.T) {
	zeroRetryBackoff(t)
	f := &runnertest.Fake{}
	f.OnRun = func(runnertest.FakeCall) {
		if len(f.Calls) < 3 {
			f.Stderr = []byte(overlayReadOnlyStderr)
			f.Exit = 1
			return
		}
		f.Stderr = nil
		f.Exit = 0
	}
	d := NewDocker(f)
	if err := d.Start(context.Background(), "squad-019dbb45-3556-751f-9124-d4cf0e6b0053"); err != nil {
		t.Fatalf("expected the 3rd attempt to succeed, got %v", err)
	}
	if len(f.Calls) != 3 {
		t.Fatalf("expected 3 attempts (2 failures + 1 success), got %d: %+v", len(f.Calls), f.Calls)
	}
	for i, call := range f.Calls {
		if call.Args[0] != "start" {
			t.Errorf("call %d: expected every retry to re-run `docker start`, got %v", i, call.Args)
		}
	}
}

// TestDockerRunRetriesTransientReadOnlyFilesystemErrorAndClearsStaleContainer
// covers the sharper edge in #266's suggested fix: `docker run` failing at
// the OCI-runtime-create stage can leave a Created-but-never-started
// container occupying --name, so a bare retry would fail differently
// ("name already in use") instead of recovering. The retry must clear that
// container first, exactly like the operator's manual force-stop did.
func TestDockerRunRetriesTransientReadOnlyFilesystemErrorAndClearsStaleContainer(t *testing.T) {
	zeroRetryBackoff(t)
	f := &runnertest.Fake{}
	f.OnRun = func(call runnertest.FakeCall) {
		if call.Args[0] == "rm" {
			return
		}
		runCalls := 0
		for _, c := range f.Calls {
			if c.Args[0] == "run" {
				runCalls++
			}
		}
		if runCalls < 2 {
			f.Stdout = nil
			f.Stderr = []byte(overlayReadOnlyStderr)
			f.Exit = 1
			return
		}
		f.Stdout = []byte("containerid\n")
		f.Stderr = nil
		f.Exit = 0
	}
	d := NewDocker(f)
	out, err := d.Run(context.Background(), validRunSpec())
	if err != nil {
		t.Fatalf("expected the 2nd run attempt to succeed, got %v", err)
	}
	if out != "containerid" {
		t.Errorf("out = %q, want containerid", out)
	}
	if len(f.Calls) != 3 {
		t.Fatalf("expected run(fail), rm -f, run(success) = 3 calls, got %d: %+v", len(f.Calls), f.Calls)
	}
	wantName := "squad-019dbb45-3556-751f-9124-d4cf0e6b0053"
	if f.Calls[0].Args[0] != "run" {
		t.Errorf("call 1: expected docker run, got %v", f.Calls[0].Args)
	}
	if f.Calls[1].Args[0] != "rm" || f.Calls[1].Args[1] != "-f" || f.Calls[1].Args[2] != wantName {
		t.Errorf("call 2: expected `docker rm -f %s` cleanup before retry, got %v", wantName, f.Calls[1].Args)
	}
	if f.Calls[2].Args[0] != "run" {
		t.Errorf("call 3: expected the retried docker run, got %v", f.Calls[2].Args)
	}
}

// TestDockerStartGivesUpAfterMaxAttempts guards the retry budget: a
// persistently failing (not just transiently blipping) daemon must not retry
// forever — it has to give up within the bridge-client's 30s RPC timeout for
// container_start and surface the real error.
func TestDockerStartGivesUpAfterMaxAttempts(t *testing.T) {
	zeroRetryBackoff(t)
	f := &runnertest.Fake{Stderr: []byte(overlayReadOnlyStderr), Exit: 1}
	d := NewDocker(f)
	err := d.Start(context.Background(), "squad-019dbb45-3556-751f-9124-d4cf0e6b0053")
	if err == nil {
		t.Fatal("expected an error when every attempt fails")
	}
	if len(f.Calls) != retryTransientDockerRunAttempts {
		t.Fatalf("expected exactly %d attempts, got %d", retryTransientDockerRunAttempts, len(f.Calls))
	}
	if !strings.Contains(err.Error(), "read-only file system") {
		t.Errorf("expected the real daemon error to surface after giving up, got %v", err)
	}
}

// TestDockerStartDoesNotRetryUnrelatedError guards against over-broad
// retrying: a normal, non-transient docker failure must fail immediately
// with no retry, exactly like before this change.
func TestDockerStartDoesNotRetryUnrelatedError(t *testing.T) {
	zeroRetryBackoff(t)
	f := &runnertest.Fake{Stderr: []byte("Error: No such image: squad-server:latest\n"), Exit: 1}
	d := NewDocker(f)
	err := d.Start(context.Background(), "squad-019dbb45-3556-751f-9124-d4cf0e6b0053")
	if err == nil {
		t.Fatal("expected an error")
	}
	if len(f.Calls) != 1 {
		t.Fatalf("expected no retry for an unrelated error, got %d calls", len(f.Calls))
	}
}

func TestDockerStopIdempotent(t *testing.T) {
	f := &runnertest.Fake{Stderr: []byte("Error: No such container: foo\n"), Exit: 1}
	d := NewDocker(f)
	if err := d.Stop(context.Background(), "squad-019dbb45-3556-751f-9124-d4cf0e6b0053", 0); err != nil {
		t.Errorf("expected idempotent stop on missing container, got %v", err)
	}
}

func TestDockerStatsParsesOutput(t *testing.T) {
	line := `{"Name":"/squad-019dbb45-3556-751f-9124-d4cf0e6b0053","CPUPerc":"37.5%","MemUsage":"1.5GiB / 4GiB","MemPerc":"37.50%","PIDs":"42"}` + "\n"
	f := &runnertest.Fake{Stdout: []byte(line)}
	d := NewDocker(f)
	res, err := d.Stats(context.Background(), "squad-019dbb45-3556-751f-9124-d4cf0e6b0053")
	if err != nil {
		t.Fatalf("unexpected err: %v", err)
	}
	if !res.Found {
		t.Fatalf("expected Found=true")
	}
	if res.CPUPercent != 37.5 {
		t.Errorf("cpu: want 37.5, got %v", res.CPUPercent)
	}
	wantMem := int64(float64(1.5) * 1024 * 1024 * 1024)
	if res.MemUsedBytes != wantMem {
		t.Errorf("mem used: want %d, got %d", wantMem, res.MemUsedBytes)
	}
	if res.MemLimitBytes != 4*1024*1024*1024 {
		t.Errorf("mem limit: want 4GiB, got %d", res.MemLimitBytes)
	}
	if res.Pids != 42 {
		t.Errorf("pids: want 42, got %d", res.Pids)
	}
}

func TestDockerStatsMissingContainer(t *testing.T) {
	f := &runnertest.Fake{Stderr: []byte("Error response from daemon: No such container: squad-x\n"), Exit: 1}
	d := NewDocker(f)
	res, err := d.Stats(context.Background(), "squad-019dbb45-3556-751f-9124-d4cf0e6b0053")
	if err != nil {
		t.Fatalf("expected graceful handling of missing container, got %v", err)
	}
	if res.Found {
		t.Errorf("expected Found=false for missing container")
	}
}

func TestDockerStatsRejectsBadName(t *testing.T) {
	d := NewDocker(&runnertest.Fake{})
	if _, err := d.Stats(context.Background(), "../etc/passwd"); err == nil {
		t.Errorf("expected validate.ContainerName to reject traversal name")
	}
}

// Regression test for the "Server stuck on 'Остановка' for 2 hours" incident:
// Docker writes "no such object" with lowercase 'n' for `docker inspect` when
// the container is gone. The previous matcher only checked for the
// upper-cased "No such object" form, so the bridge propagated a runtime_error
// to the reconciler instead of returning State="not_found", which the
// reconciler can flip to status='stopped'.
func TestDockerInspectLowercaseNoSuchObjectIsNotFound(t *testing.T) {
	f := &runnertest.Fake{Stderr: []byte("error: no such object: squad-foo\n"), Exit: 1}
	d := NewDocker(f)
	res, err := d.Inspect(context.Background(), "squad-019dbb45-3556-751f-9124-d4cf0e6b0053")
	if err != nil {
		t.Fatalf("expected lowercase 'no such object' to be treated as not_found, got %v", err)
	}
	if res.State != "not_found" {
		t.Errorf("state: want not_found, got %q", res.State)
	}
	if res.Running {
		t.Errorf("running: want false, got true")
	}
}

func TestDockerInspectUppercaseNoSuchObjectIsNotFound(t *testing.T) {
	f := &runnertest.Fake{Stderr: []byte("Error: No such object: squad-foo\n"), Exit: 1}
	d := NewDocker(f)
	res, err := d.Inspect(context.Background(), "squad-019dbb45-3556-751f-9124-d4cf0e6b0053")
	if err != nil {
		t.Fatalf("expected 'No such object' to be treated as not_found, got %v", err)
	}
	if res.State != "not_found" {
		t.Errorf("state: want not_found, got %q", res.State)
	}
}

func TestDockerStopLowercaseNoSuchContainerIsIdempotent(t *testing.T) {
	f := &runnertest.Fake{Stderr: []byte("error: no such container: foo\n"), Exit: 1}
	d := NewDocker(f)
	if err := d.Stop(context.Background(), "squad-019dbb45-3556-751f-9124-d4cf0e6b0053", 0); err != nil {
		t.Errorf("expected idempotent stop on missing container (lowercase), got %v", err)
	}
}

func TestDockerRmLowercaseNoSuchContainerIsIdempotent(t *testing.T) {
	f := &runnertest.Fake{Stderr: []byte("error: no such container: foo\n"), Exit: 1}
	d := NewDocker(f)
	if err := d.Rm(context.Background(), "squad-019dbb45-3556-751f-9124-d4cf0e6b0053"); err != nil {
		t.Errorf("expected idempotent rm on missing container (lowercase), got %v", err)
	}
}

func TestComposeRNSquadJSArgs(t *testing.T) {
	d := &DockerRunner{}
	spec := RNSquadJSRunSpec{
		ServerID: "0196f0a2-1111-2222-3333-444444444444",
		Env: map[string]string{
			"SERVER_ID":         "0196f0a2-1111-2222-3333-444444444444",
			"PANEL_BRIDGE_MODE": "shadow",
		},
	}
	args, err := d.composeRNSquadJSArgs(spec)
	if err != nil {
		t.Fatal(err)
	}
	joined := strings.Join(args, " ")
	for _, want := range []string{
		"--name rnsquadjs-0196f0a2-1111-2222-3333-444444444444",
		"--network host",
		"--read-only",
		"--user 1001:1001",
		"--restart unless-stopped",
		"--pull never",
		"-v /var/lib/squad-panel/saved/0196f0a2-1111-2222-3333-444444444444/Logs:/squad/Logs:ro",
		"-v /run/squad-panel/rnsquadjs/0196f0a2-1111-2222-3333-444444444444/sock:/run/panelBridge:rw",
		"-v /run/squad-panel/rnsquadjs/0196f0a2-1111-2222-3333-444444444444/config.json:/app/config.json:ro",
		"-e PANEL_BRIDGE_MODE=shadow",
		"-e SERVER_ID=0196f0a2-1111-2222-3333-444444444444",
		"squad-panel/rnsquadjs:latest",
	} {
		if !strings.Contains(joined, want) {
			t.Fatalf("args missing %q\nargs: %s", want, joined)
		}
	}
	// env must be deterministic (sorted by key)
	modeIdx := strings.Index(joined, "PANEL_BRIDGE_MODE")
	idIdx := strings.Index(joined, "SERVER_ID=")
	if modeIdx > idIdx {
		t.Fatal("env args must be sorted by key")
	}
}

// TestComposeRNSquadJSArgsStillEmitsImage guards Fix 1: even though the
// sidecar image is removed from the generic container_run allowlist, the
// specialized rnsquadjs launch must still hardcode it as the final docker
// argument (the image is a constant here, never caller-supplied).
func TestComposeRNSquadJSArgsStillEmitsImage(t *testing.T) {
	d := &DockerRunner{}
	spec := RNSquadJSRunSpec{ServerID: "0196f0a2-1111-2222-3333-444444444444"}
	args, err := d.composeRNSquadJSArgs(spec)
	if err != nil {
		t.Fatal(err)
	}
	if last := args[len(args)-1]; last != validate.RNSquadJSImage {
		t.Fatalf("final arg = %q, want hardcoded %q", last, validate.RNSquadJSImage)
	}
}

func TestComposeRNSquadJSArgsRejectsBadUUID(t *testing.T) {
	d := &DockerRunner{}
	if _, err := d.composeRNSquadJSArgs(RNSquadJSRunSpec{ServerID: "not-a-uuid"}); err == nil {
		t.Fatal("expected bad uuid rejected")
	}
}

// TestComposeRNSquadJSArgsEnvAllowlist covers Fix 4: caller-supplied env keys
// are confined to a fixed allowlist and neither keys nor values may smuggle
// control characters or an '=' into the key.
func TestComposeRNSquadJSArgsEnvAllowlist(t *testing.T) {
	const id = "0196f0a2-1111-2222-3333-444444444444"
	rejected := map[string]map[string]string{
		"NODE_OPTIONS not allowlisted": {"NODE_OPTIONS": "--inspect"},
		"LD_PRELOAD not allowlisted":   {"LD_PRELOAD": "/tmp/evil.so"},
		"key with equals":              {"SERVER_ID=x": "y"},
		"value with newline":           {"LOG_FILE": "a\nb"},
		"value with carriage return":   {"LOG_FILE": "a\rb"},
		"value with NUL":               {"LOG_FILE": "a\x00b"},
		"empty key":                    {"": "x"},
	}
	for label, env := range rejected {
		d := &DockerRunner{}
		_, err := d.composeRNSquadJSArgs(RNSquadJSRunSpec{ServerID: id, Env: env})
		if err == nil || !errors.Is(err, validate.ErrForbidden) {
			t.Fatalf("%s: expected ErrForbidden, got %v", label, err)
		}
	}

	d := &DockerRunner{}
	accepted := map[string]string{
		"SERVER_ID":           id,
		"LOG_FILE":            "/squad/Logs/SquadGame.log",
		"PANEL_BRIDGE_MODE":   "shadow",
		"PANEL_BRIDGE_SOCKET": "/run/panelBridge/rcon.sock",
		"REDIS_URL":           "redis://user:pass@127.0.0.1:6379/0",
	}
	if _, err := d.composeRNSquadJSArgs(RNSquadJSRunSpec{ServerID: id, Env: accepted}); err != nil {
		t.Fatalf("standard five env keys must be accepted, got %v", err)
	}
}

// TestValidateSidecarEnvControlCharacters is the regression guard for the
// broken-charset bug: the forbidden set must be the Go escape "\x00\n\r" (real
// NUL/LF/CR), not the literal letters 'x','0','n','r'. With the buggy literal
// form every redis URL is rejected (it contains 'r' and '0') while a real
// newline would slip through. The plain redis URL acceptance below FAILS
// against the buggy literal charset, proving the bug, and the real-control-char
// rejections FAIL if the charset is ever weakened to literals.
func TestValidateSidecarEnvControlCharacters(t *testing.T) {
	if err := validateSidecarEnv(map[string]string{"REDIS_URL": "redis://127.0.0.1:6379"}); err != nil {
		t.Fatalf("plain redis URL must be accepted (contains 'r' and '0'), got %v", err)
	}

	rejected := []struct {
		name string
		env  map[string]string
	}{
		{"value newline", map[string]string{"LOG_FILE": "a\nb"}},
		{"value carriage return", map[string]string{"LOG_FILE": "a\rb"}},
		{"value NUL", map[string]string{"LOG_FILE": "a\x00b"}},
		{"key newline", map[string]string{"LOG_FILE\nINJECT": "x"}},
		{"key equals", map[string]string{"PANEL_BRIDGE_MODE=x": "y"}},
	}
	for _, tc := range rejected {
		err := validateSidecarEnv(tc.env)
		if err == nil || !errors.Is(err, validate.ErrForbidden) {
			t.Fatalf("%s: expected ErrForbidden, got %v", tc.name, err)
		}
	}
}

// TestEnsureSidecarDirRejectsSymlinkedRoot covers the rename-TOCTOU hardening:
// when the socket ROOT itself is a symlink, the fd-anchored open (O_NOFOLLOW)
// must refuse it instead of creating the per-server tree inside the symlink
// target. The previous path-based implementation followed the intermediate
// symlink silently.
func TestEnsureSidecarDirRejectsSymlinkedRoot(t *testing.T) {
	realRoot := t.TempDir()
	parent := t.TempDir()
	symRoot := filepath.Join(parent, "root")
	if err := os.Symlink(realRoot, symRoot); err != nil {
		t.Fatalf("plant symlinked root: %v", err)
	}
	d := &DockerRunner{SocketRoot: symRoot}
	if err := d.ensureSidecarDir("0196f0a2-1111-2222-3333-444444444444"); err == nil {
		t.Fatal("expected error when the socket root is a symlink")
	}
}

func TestRunRNSquadJS(t *testing.T) {
	root := t.TempDir()
	f := &runnertest.Fake{Stdout: []byte("rns-container-id\n")}
	d := NewDocker(f)
	d.SocketRoot = root
	d.SavedRoot = t.TempDir()
	spec := RNSquadJSRunSpec{
		ServerID: "0196f0a2-1111-2222-3333-444444444444",
		Env:      map[string]string{"PANEL_BRIDGE_MODE": "shadow"},
	}
	// config.json is rendered by the API into the server dir before the
	// sidecar is launched; create it so RunRNSquadJS proceeds. 0600 is what an
	// older API wrote (it chowned the file to 1001 instead of relying on the
	// group bits), so the launch must widen it to the sidecar group.
	serverDir := filepath.Join(root, spec.ServerID)
	if err := os.MkdirAll(serverDir, 0o750); err != nil {
		t.Fatalf("mkdir server dir: %v", err)
	}
	if err := os.WriteFile(filepath.Join(serverDir, "config.json"), []byte("{}"), 0o600); err != nil {
		t.Fatalf("write config.json: %v", err)
	}
	wantArgs, err := d.composeRNSquadJSArgs(spec)
	if err != nil {
		t.Fatalf("composeRNSquadJSArgs: %v", err)
	}
	id, err := d.RunRNSquadJS(context.Background(), spec)
	if err != nil {
		t.Fatalf("RunRNSquadJS: %v", err)
	}
	if id != "rns-container-id" {
		t.Errorf("id = %q, want rns-container-id", id)
	}
	if len(f.Calls) != 1 {
		t.Fatalf("expected 1 docker call, got %d", len(f.Calls))
	}
	if !reflect.DeepEqual(f.Calls[0].Args, wantArgs) {
		t.Fatalf("docker called with\n  %v\nwant\n  %v", f.Calls[0].Args, wantArgs)
	}
	// The server dir is root:panel 0o770: writable by the API (root or the
	// panel group), NOT by the sidecar (uid/gid 1001), so config.json stays
	// out of its reach. No setgid — see sidecarServerDirModeRaw for why (#267).
	parentInfo, err := os.Stat(serverDir)
	if err != nil {
		t.Fatalf("stat server dir: %v", err)
	}
	if parentInfo.Mode().Perm() != 0o770 {
		t.Errorf("server dir perm = %o, want 770", parentInfo.Mode().Perm())
	}
	// config.json is handed to the sidecar through the group bits: 0o640.
	configInfo, err := os.Stat(filepath.Join(serverDir, "config.json"))
	if err != nil {
		t.Fatalf("stat config.json: %v", err)
	}
	if configInfo.Mode().Perm() != 0o640 {
		t.Errorf("config.json perm = %o, want 640", configInfo.Mode().Perm())
	}
	rootInfo, err := os.Stat(root)
	if err != nil {
		t.Fatalf("stat sidecar root: %v", err)
	}
	if rootInfo.Mode().Perm() != 0o770 {
		t.Errorf("sidecar root perm = %o, want 770", rootInfo.Mode().Perm())
	}
	if parentInfo.Mode()&os.ModeSetgid != 0 {
		t.Errorf("server dir must not carry setgid (breaks under RestrictSUIDSGID=yes): mode %v", parentInfo.Mode())
	}
	// The sock subdir is the ONLY thing the sidecar (uid 1001) can write,
	// with mode 0770 (group rwx, others none). This is where the sidecar
	// creates rcon.sock. No setgid — see sidecarSockModeRaw for why (#267).
	sockInfo, err := os.Stat(filepath.Join(serverDir, "sock"))
	if err != nil {
		t.Fatalf("stat sock dir: %v", err)
	}
	if sockInfo.Mode().Perm() != 0o770 {
		t.Errorf("sock dir perm = %o, want 770", sockInfo.Mode().Perm())
	}
	if sockInfo.Mode()&os.ModeSetgid != 0 {
		t.Errorf("sock dir must not carry setgid (breaks under RestrictSUIDSGID=yes): mode %v", sockInfo.Mode())
	}
}

// TestEnsureSidecarDirRejectsSymlink covers Fix 3: a planted symlink at the
// per-server dir would otherwise redirect root's chmod/chown to an
// attacker-chosen target. ensureSidecarDir must refuse it with a forbidden
// error (ErrForbidden lives in package validate).
func TestEnsureSidecarDirRejectsSymlink(t *testing.T) {
	root := t.TempDir()
	target := t.TempDir()
	serverID := "0196f0a2-1111-2222-3333-444444444444"
	if err := os.Symlink(target, filepath.Join(root, serverID)); err != nil {
		t.Fatalf("plant symlink: %v", err)
	}
	d := &DockerRunner{SocketRoot: root}
	err := d.ensureSidecarDir(serverID)
	if err == nil || !errors.Is(err, validate.ErrForbidden) {
		t.Fatalf("expected ErrForbidden for symlinked server dir, got %v", err)
	}
}

// TestRunRNSquadJSRequiresRenderedConfig covers Fix 5: if config.json is
// absent, docker (root) would silently create a DIRECTORY at the :ro bind
// source. RunRNSquadJS must abort before invoking docker when config.json is
// missing or not a regular file.
func TestRunRNSquadJSRequiresRenderedConfig(t *testing.T) {
	root := t.TempDir()
	f := &runnertest.Fake{Stdout: []byte("should-not-run\n")}
	d := NewDocker(f)
	d.SocketRoot = root
	spec := RNSquadJSRunSpec{
		ServerID: "0196f0a2-1111-2222-3333-444444444444",
		Env:      map[string]string{"PANEL_BRIDGE_MODE": "shadow"},
	}
	if _, err := d.RunRNSquadJS(context.Background(), spec); err == nil {
		t.Fatal("expected error when config.json is not rendered")
	}
	if len(f.Calls) != 0 {
		t.Fatalf("docker must NOT be invoked without config.json, got %d calls", len(f.Calls))
	}

	// A directory at config.json (not a regular file) must also be rejected.
	if err := os.MkdirAll(filepath.Join(root, spec.ServerID, "config.json"), 0o750); err != nil {
		t.Fatalf("mkdir fake config dir: %v", err)
	}
	if _, err := d.RunRNSquadJS(context.Background(), spec); err == nil {
		t.Fatal("expected error when config.json is a directory")
	}
	if len(f.Calls) != 0 {
		t.Fatalf("docker must NOT be invoked for non-regular config.json, got %d calls", len(f.Calls))
	}
}

// TestEnsureSidecarDirSetsModeAndToleratesNonRootChown documents the non-root
// contract: the bridge runs as root in production where the Chown to uid 1001
// succeeds. Under a non-root test process the Chown returns EPERM, which
// ensureSidecarDir tolerates (a non-root bridge cannot drive containers
// anyway); the dir and its 0770 mode must still be set so the assertion is on
// the directory state, not the Chown error.
func TestEnsureSidecarDirSetsModeAndToleratesNonRootChown(t *testing.T) {
	root := t.TempDir()
	d := &DockerRunner{SocketRoot: root}
	serverID := "0196f0a2-1111-2222-3333-444444444444"
	if err := d.ensureSidecarDir(serverID); err != nil {
		t.Fatalf("ensureSidecarDir: %v", err)
	}
	serverDir := filepath.Join(root, serverID)
	serverInfo, err := os.Stat(serverDir)
	if err != nil {
		t.Fatalf("stat server dir: %v", err)
	}
	// Server dir: 0o770 (root:panel in production), no setgid.
	if serverInfo.Mode().Perm() != 0o770 || serverInfo.Mode()&os.ModeSetgid != 0 {
		t.Fatalf("server dir mode = %v, want drwxrwx--- (0770, no setgid)", serverInfo.Mode())
	}
	// Sock subdir: 0o770, the only sidecar-writable level, no setgid.
	sockInfo, err := os.Stat(filepath.Join(serverDir, "sock"))
	if err != nil {
		t.Fatalf("stat sock dir: %v", err)
	}
	if sockInfo.Mode().Perm() != 0o770 || sockInfo.Mode()&os.ModeSetgid != 0 {
		t.Fatalf("sock dir mode = %v, want drwxrwx--- (0770, no setgid)", sockInfo.Mode())
	}
}

// TestSidecarDirModesCarryNoSetuidOrSetgid is a regression guard for #267:
// the panel-host-bridge systemd unit runs with RestrictSUIDSGID=yes, under
// which the kernel rejects (EPERM) any mkdir/chmod/open whose raw mode
// argument sets S_ISUID or S_ISGID — unconditionally, on the mode bits alone,
// regardless of whether the target path already exists. That made every
// ensureSidecarDir call fail, which made container_run_rnsquadjs fail, which
// meant the rnsquadjs sidecar (RCON status/roster/chat) never launched for
// any server. Reproduced live against the real hardening with:
//
//	systemd-run --uid=0 --pipe --wait -p RestrictSUIDSGID=yes -- mkdir -m 2750 <path>  # EPERM
//	systemd-run --uid=0 --pipe --wait -p RestrictSUIDSGID=yes -- mkdir -m 0750 <path>  # succeeds
//
// This test can't spin up real systemd/seccomp, but it pins the exact
// property that must hold for ensureSidecarDir to work under that unit: ANDing the raw
// mode constants against S_ISUID|S_ISGID (0o6000) must always be zero.
func TestSidecarDirModesCarryNoSetuidOrSetgid(t *testing.T) {
	const setuidSetgid = 0o6000
	if sidecarServerDirModeRaw&setuidSetgid != 0 {
		t.Errorf("sidecarServerDirModeRaw = %o carries setuid/setgid bits — Mkdirat fails EPERM under RestrictSUIDSGID=yes", sidecarServerDirModeRaw)
	}
	if sidecarSockModeRaw&setuidSetgid != 0 {
		t.Errorf("sidecarSockModeRaw = %o carries setuid/setgid bits — Mkdirat fails EPERM under RestrictSUIDSGID=yes", sidecarSockModeRaw)
	}
}

// --- restic backup / restore (INFRA-8-P1) ---

func TestBackupSnapshotsParsesJSON(t *testing.T) {
	f := &runnertest.Fake{Stdout: []byte(`[
	  {"id":"a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90","short_id":"a1b2c3d4","time":"2026-07-24T03:00:00Z","hostname":"stand-host","paths":["/data"],"tags":["cron"]}
	]`)}
	d := &DockerRunner{Bin: "docker", R: f, ComposeDir: "/opt/squad-admin-panel"}
	snaps, err := d.BackupSnapshots(context.Background())
	if err != nil {
		t.Fatalf("unexpected err: %v", err)
	}
	if len(snaps) != 1 {
		t.Fatalf("expected 1 snapshot, got %d", len(snaps))
	}
	got := snaps[0]
	if got.ShortID != "a1b2c3d4" || got.Hostname != "stand-host" {
		t.Errorf("unexpected snapshot: %+v", got)
	}
	if len(got.Paths) != 1 || got.Paths[0] != "/data" {
		t.Errorf("unexpected paths: %+v", got.Paths)
	}
	// Assert the composed docker compose invocation.
	args := strings.Join(f.Calls[0].Args, " ")
	for _, must := range []string{
		"compose -f /opt/squad-admin-panel/infrastructure/docker/compose.yml",
		"--env-file /opt/squad-admin-panel/.env",
		"--profile backup",
		"run --rm --no-TTY --entrypoint /bin/sh backup -c restic snapshots --json",
	} {
		if !strings.Contains(args, must) {
			t.Errorf("expected args to contain %q, got: %s", must, args)
		}
	}
}

// restic omits `tags` for an untagged snapshot (and may emit null); the panel
// contract is string[], so the bridge must serialise [] rather than null.
func TestBackupSnapshotsSerialiseMissingTagsAndPathsAsEmptyArrays(t *testing.T) {
	f := &runnertest.Fake{Stdout: []byte(`[
	  {"id":"a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90","short_id":"a1b2c3d4","time":"2026-07-24T03:00:00Z","hostname":"h"},
	  {"id":"b1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90","short_id":"b1b2c3d4","time":"2026-07-24T04:00:00Z","hostname":"h","paths":null,"tags":null}
	]`)}
	d := &DockerRunner{Bin: "docker", R: f, ComposeDir: "/opt/squad-admin-panel"}
	snaps, err := d.BackupSnapshots(context.Background())
	if err != nil {
		t.Fatalf("unexpected err: %v", err)
	}
	encoded, err := json.Marshal(snaps)
	if err != nil {
		t.Fatalf("marshal: %v", err)
	}
	if strings.Contains(string(encoded), "null") {
		t.Errorf("snapshots serialised a null array: %s", encoded)
	}
}

func TestBackupSnapshotsEmptyRepoReturnsEmpty(t *testing.T) {
	f := &runnertest.Fake{Stdout: []byte("  \n")}
	d := &DockerRunner{Bin: "docker", R: f, ComposeDir: "/opt/squad-admin-panel"}
	snaps, err := d.BackupSnapshots(context.Background())
	if err != nil {
		t.Fatalf("unexpected err: %v", err)
	}
	if len(snaps) != 0 {
		t.Fatalf("expected 0 snapshots, got %d", len(snaps))
	}
}

func TestBackupSnapshotsNonZeroExitErrors(t *testing.T) {
	f := &runnertest.Fake{Stderr: []byte("Fatal: unable to open config file"), Exit: 1}
	d := &DockerRunner{Bin: "docker", R: f, ComposeDir: "/opt/squad-admin-panel"}
	if _, err := d.BackupSnapshots(context.Background()); err == nil {
		t.Fatalf("expected error on non-zero exit")
	}
}

func TestBackupSnapshotsBadJSONErrors(t *testing.T) {
	f := &runnertest.Fake{Stdout: []byte("not json")}
	d := &DockerRunner{Bin: "docker", R: f, ComposeDir: "/opt/squad-admin-panel"}
	if _, err := d.BackupSnapshots(context.Background()); err == nil {
		t.Fatalf("expected parse error for malformed json")
	}
}

func TestBackupSnapshotsRunErrorPropagates(t *testing.T) {
	f := &runnertest.Fake{Err: errors.New("exec boom")}
	d := &DockerRunner{Bin: "docker", R: f, ComposeDir: "/opt/squad-admin-panel"}
	if _, err := d.BackupSnapshots(context.Background()); err == nil {
		t.Fatalf("expected runner error to propagate")
	}
}

func TestBackupSnapshotsUnconfiguredComposeDirForbidden(t *testing.T) {
	t.Setenv("PANEL_COMPOSE_DIR", "")
	f := &runnertest.Fake{}
	d := &DockerRunner{Bin: "docker", R: f}
	_, err := d.BackupSnapshots(context.Background())
	if err == nil || !errors.Is(err, validate.ErrForbidden) {
		t.Fatalf("expected ErrForbidden for unconfigured compose dir, got %v", err)
	}
	if len(f.Calls) != 0 {
		t.Fatalf("expected no docker invocation when compose dir is unset")
	}
}

func TestBackupSnapshotsComposeDirFromEnv(t *testing.T) {
	t.Setenv("PANEL_COMPOSE_DIR", "/srv/panel")
	f := &runnertest.Fake{Stdout: []byte("[]")}
	d := &DockerRunner{Bin: "docker", R: f}
	if _, err := d.BackupSnapshots(context.Background()); err != nil {
		t.Fatalf("unexpected err: %v", err)
	}
	args := strings.Join(f.Calls[0].Args, " ")
	if !strings.Contains(args, "-f /srv/panel/infrastructure/docker/compose.yml --env-file /srv/panel/.env") {
		t.Errorf("expected env compose dir in args, got: %s", args)
	}
}

func TestBackupSnapshotsRelativeComposeDirForbidden(t *testing.T) {
	f := &runnertest.Fake{}
	d := &DockerRunner{Bin: "docker", R: f, ComposeDir: "relative/dir"}
	_, err := d.BackupSnapshots(context.Background())
	if err == nil || !errors.Is(err, validate.ErrForbidden) {
		t.Fatalf("expected ErrForbidden for relative compose dir, got %v", err)
	}
}

func TestBackupRunComposesBackupCommand(t *testing.T) {
	f := &runnertest.Fake{Stdout: []byte("snapshot saved\n")}
	d := &DockerRunner{Bin: "docker", R: f, ComposeDir: "/opt/squad-admin-panel"}
	var out strings.Builder
	exit, err := d.BackupRun(context.Background(), func(b []byte) { out.Write(b) }, nil)
	if err != nil {
		t.Fatalf("unexpected err: %v", err)
	}
	if exit != 0 {
		t.Errorf("expected exit 0, got %d", exit)
	}
	if out.String() != "snapshot saved\n" {
		t.Errorf("expected streamed stdout, got %q", out.String())
	}
	args := strings.Join(f.Calls[0].Args, " ")
	if !strings.Contains(args, "run --rm --entrypoint /usr/local/bin/backup backup") {
		t.Errorf("expected compose backup run with the entrypoint override, got: %s", args)
	}
}

// The resticker entrypoint forwards any argument to restic, so a trailing
// `backup` after the service name runs a bare `restic backup` (issue #134).
// The one-off must override the entrypoint and pass no command.
func TestBackupRunOverridesEntrypointAndPassesNoCommand(t *testing.T) {
	t.Setenv("PANEL_COMPOSE_FILE", "")
	t.Setenv("PANEL_COMPOSE_ENV_FILES", "")
	f := &runnertest.Fake{}
	d := &DockerRunner{Bin: "docker", R: f, ComposeDir: "/opt/squad-admin-panel"}
	if _, err := d.BackupRun(context.Background(), nil, nil); err != nil {
		t.Fatalf("unexpected err: %v", err)
	}
	want := []string{
		"compose",
		"-f", "/opt/squad-admin-panel/infrastructure/docker/compose.yml",
		"--env-file", "/opt/squad-admin-panel/.env",
		"--profile", "backup",
		"run", "--rm",
		"--entrypoint", "/usr/local/bin/backup",
		"backup",
	}
	if got := f.Calls[0].Args; !reflect.DeepEqual(got, want) {
		t.Errorf("backup run args mismatch\n got: %q\nwant: %q", got, want)
	}
}

func TestBackupRunUnconfiguredComposeDirForbidden(t *testing.T) {
	t.Setenv("PANEL_COMPOSE_DIR", "")
	f := &runnertest.Fake{}
	d := &DockerRunner{Bin: "docker", R: f}
	_, err := d.BackupRun(context.Background(), nil, nil)
	if err == nil || !errors.Is(err, validate.ErrForbidden) {
		t.Fatalf("expected ErrForbidden, got %v", err)
	}
}

func TestBackupRestoreInvokesRestoreScript(t *testing.T) {
	f := &runnertest.Fake{Stdout: []byte("Restore complete.\n")}
	d := &DockerRunner{Bin: "docker", R: f, ComposeDir: "/opt/squad-admin-panel"}
	exit, err := d.BackupRestore(context.Background(), "a1b2c3d4", nil, nil)
	if err != nil {
		t.Fatalf("unexpected err: %v", err)
	}
	if exit != 0 {
		t.Errorf("expected exit 0, got %d", exit)
	}
	call := f.Calls[0]
	if call.Cmd != "bash" {
		t.Errorf("expected bash cmd, got %q", call.Cmd)
	}
	args := strings.Join(call.Args, " ")
	if !strings.Contains(args, "/opt/squad-admin-panel/infrastructure/operations/restore.sh --apply --snapshot a1b2c3d4") {
		t.Errorf("expected restore.sh invocation with snapshot, got: %s", args)
	}
}

func TestBackupRestoreRejectsBadSnapshotID(t *testing.T) {
	f := &runnertest.Fake{}
	d := &DockerRunner{Bin: "docker", R: f, ComposeDir: "/opt/squad-admin-panel"}
	_, err := d.BackupRestore(context.Background(), "; rm -rf /", nil, nil)
	if err == nil || !errors.Is(err, validate.ErrForbidden) {
		t.Fatalf("expected ErrForbidden for bad snapshot id, got %v", err)
	}
	if len(f.Calls) != 0 {
		t.Fatalf("expected no restore invocation for a rejected snapshot id")
	}
}

func TestBackupRestoreUnconfiguredComposeDirForbidden(t *testing.T) {
	t.Setenv("PANEL_COMPOSE_DIR", "")
	f := &runnertest.Fake{}
	d := &DockerRunner{Bin: "docker", R: f}
	_, err := d.BackupRestore(context.Background(), "a1b2c3d4", nil, nil)
	if err == nil || !errors.Is(err, validate.ErrForbidden) {
		t.Fatalf("expected ErrForbidden, got %v", err)
	}
}

// #47: the stand runs infrastructure/docker/compose.stand.yml with .env.stand + .release.env,
// so the backup RPCs must target the compose file and env files the host
// configures instead of hardcoding infrastructure/docker/compose.yml + .env.
func TestBackupSnapshotsUsesConfiguredComposeFileAndEnvFiles(t *testing.T) {
	t.Setenv("PANEL_COMPOSE_DIR", "/srv/panel")
	t.Setenv("PANEL_COMPOSE_FILE", "infrastructure/docker/compose.stand.yml")
	t.Setenv("PANEL_COMPOSE_ENV_FILES", ".env.stand,.release.env")
	f := &runnertest.Fake{Stdout: []byte("[]")}
	d := &DockerRunner{Bin: "docker", R: f}
	if _, err := d.BackupSnapshots(context.Background()); err != nil {
		t.Fatalf("unexpected err: %v", err)
	}
	args := strings.Join(f.Calls[0].Args, " ")
	want := "compose -f /srv/panel/infrastructure/docker/compose.stand.yml --env-file /srv/panel/.env.stand --env-file /srv/panel/.release.env --profile backup"
	if !strings.HasPrefix(args, want) {
		t.Errorf("expected args to start with %q, got: %s", want, args)
	}
}

func TestBackupComposeFileOrEnvFileOutsideComposeDirForbidden(t *testing.T) {
	for name, env := range map[string][2]string{
		"absolute compose file":  {"/etc/compose.yml", ""},
		"escaping compose file":  {"../other/compose.yml", ""},
		"escaping env file":      {"", "../secrets.env"},
		"absolute env file":      {"", "/root/.env"},
		"empty env file in list": {"", ".env,,.release.env"},
	} {
		t.Run(name, func(t *testing.T) {
			t.Setenv("PANEL_COMPOSE_FILE", env[0])
			t.Setenv("PANEL_COMPOSE_ENV_FILES", env[1])
			f := &runnertest.Fake{}
			d := &DockerRunner{Bin: "docker", R: f, ComposeDir: "/opt/squad-admin-panel"}
			_, err := d.BackupSnapshots(context.Background())
			if err == nil || !errors.Is(err, validate.ErrForbidden) {
				t.Fatalf("expected ErrForbidden, got %v", err)
			}
			if len(f.Calls) != 0 {
				t.Fatalf("expected no docker invocation")
			}
		})
	}
}

func TestBackupRestorePassesComposeTargetToRestoreScript(t *testing.T) {
	t.Setenv("PANEL_COMPOSE_FILE", "infrastructure/docker/compose.stand.yml")
	t.Setenv("PANEL_COMPOSE_ENV_FILES", ".env.stand,.release.env")
	f := &runnertest.Fake{}
	d := &DockerRunner{Bin: "docker", R: f, ComposeDir: "/srv/panel"}
	if _, err := d.BackupRestore(context.Background(), "latest", nil, nil); err != nil {
		t.Fatalf("unexpected err: %v", err)
	}
	env := strings.Join(f.Calls[0].Env, "\n")
	for _, must := range []string{
		"COMPOSE_FILE=/srv/panel/infrastructure/docker/compose.stand.yml",
		"COMPOSE_ENV_FILES=/srv/panel/.env.stand,/srv/panel/.release.env",
		"ENV_FILE=/srv/panel/.env.stand",
	} {
		if !strings.Contains(env, must) {
			t.Errorf("expected restore env to contain %q, got:\n%s", must, env)
		}
	}
	if !strings.Contains(env, "PATH=") {
		t.Errorf("expected restore env to keep the bridge environment (PATH), got:\n%s", env)
	}
}

func TestListSidecarContainersKeepsOnlyStrictSidecarNames(t *testing.T) {
	uuid := "019dbb45-3556-751f-9124-d4cf0e6b0053"
	f := &runnertest.Fake{Stdout: []byte("rnsquadjs-" + uuid + "\nrnsquadjs-evil\nxrnsquadjs-" + uuid + "\nsquad-" + uuid + "\n")}
	d := NewDocker(f)
	names, err := d.ListSidecarContainers(context.Background())
	if err != nil {
		t.Fatalf("unexpected err: %v", err)
	}
	if !reflect.DeepEqual(names, []string{"rnsquadjs-" + uuid}) {
		t.Errorf("names = %v", names)
	}
	if args := strings.Join(f.Calls[0].Args, " "); !strings.Contains(args, "--filter name=^rnsquadjs-") {
		t.Errorf("expected a rnsquadjs name filter, got: %s", args)
	}
}
