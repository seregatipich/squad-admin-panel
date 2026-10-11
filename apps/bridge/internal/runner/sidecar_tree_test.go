package runner

import (
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"strings"
	"syscall"
	"testing"

	"golang.org/x/sys/unix"

	"github.com/seregatipich/squad-admin-panel/apps/bridge/internal/auth"
	"github.com/seregatipich/squad-admin-panel/apps/bridge/internal/runner/runnertest"
	"github.com/seregatipich/squad-admin-panel/apps/bridge/internal/validate"
)

const sidecarTreeServerID = "0196f0a2-1111-2222-3333-444444444444"

// sidecarTreeFixture prepares temp socket/saved roots with an empty per-server
// dir, the state the API leaves before it renders config.json.
func sidecarTreeFixture(t *testing.T) (*DockerRunner, *runnertest.Fake, RNSquadJSRunSpec, string) {
	t.Helper()
	f := &runnertest.Fake{Stdout: []byte("rns\n")}
	d := NewDocker(f)
	d.SocketRoot = t.TempDir()
	d.SavedRoot = t.TempDir()
	spec := RNSquadJSRunSpec{ServerID: sidecarTreeServerID}
	serverDir := filepath.Join(d.SocketRoot, spec.ServerID)
	if err := os.MkdirAll(serverDir, 0o750); err != nil {
		t.Fatal(err)
	}
	return d, f, spec, serverDir
}

// The API can write the per-server dir, so config.json may be a hard link to
// another file on the same filesystem. Claiming it would chown/chmod that
// other file to root:1001 0640, so the launch must refuse it and leave the
// linked file untouched.
func TestRunRNSquadJSRefusesHardLinkedConfig(t *testing.T) {
	d, f, spec, serverDir := sidecarTreeFixture(t)
	victim := filepath.Join(d.SocketRoot, "victim")
	if err := os.WriteFile(victim, []byte("secret"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.Link(victim, filepath.Join(serverDir, "config.json")); err != nil {
		t.Fatal(err)
	}
	if _, err := d.RunRNSquadJS(context.Background(), spec); !errors.Is(err, validate.ErrForbidden) {
		t.Fatalf("expected ErrForbidden for a hard-linked config.json, got %v", err)
	}
	if len(f.Calls) != 0 {
		t.Fatalf("docker must not run with a hard-linked config.json, got %d calls", len(f.Calls))
	}
	info, err := os.Stat(victim)
	if err != nil {
		t.Fatal(err)
	}
	if info.Mode().Perm() != 0o600 {
		t.Fatalf("linked file mode changed to %o", info.Mode().Perm())
	}
}

// A symlink at config.json must neither be claimed (the chmod would follow it
// to the target) nor mounted.
func TestRunRNSquadJSRefusesSymlinkedConfig(t *testing.T) {
	d, f, spec, serverDir := sidecarTreeFixture(t)
	target := filepath.Join(d.SocketRoot, "target")
	if err := os.WriteFile(target, []byte("{}"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(target, filepath.Join(serverDir, "config.json")); err != nil {
		t.Fatal(err)
	}
	if _, err := d.RunRNSquadJS(context.Background(), spec); err == nil {
		t.Fatal("expected an error for a symlinked config.json")
	}
	if len(f.Calls) != 0 {
		t.Fatalf("docker must not run with a symlinked config.json, got %d calls", len(f.Calls))
	}
	info, err := os.Stat(target)
	if err != nil {
		t.Fatal(err)
	}
	if info.Mode().Perm() != 0o600 {
		t.Fatalf("symlink target mode changed to %o", info.Mode().Perm())
	}
}

// The sidecar root is normalised too, so a host whose tmpfiles.d snippet still
// creates it 0755 gets the group-writable root at the first launch.
func TestEnsureSidecarDirNormalisesRootMode(t *testing.T) {
	root := t.TempDir()
	if err := os.Chmod(root, 0o755); err != nil {
		t.Fatal(err)
	}
	d := &DockerRunner{SocketRoot: root}
	if err := d.ensureSidecarDir(sidecarTreeServerID); err != nil {
		t.Fatalf("ensureSidecarDir: %v", err)
	}
	info, err := os.Stat(root)
	if err != nil {
		t.Fatal(err)
	}
	if info.Mode().Perm() != 0o770 {
		t.Fatalf("sidecar root perm = %o, want 770", info.Mode().Perm())
	}
}

// The boot-time tmpfiles.d line must create the sidecar root with the owner
// and mode ensureSidecarDir asserts, or every reboot would leave a non-root
// api unable to create a server's directory until the first launch.
func TestTmpfilesSnippetMatchesSidecarRoot(t *testing.T) {
	snippet, err := os.ReadFile(filepath.Join("..", "..", "deploy", "panel-host-bridge.tmpfiles.conf"))
	if err != nil {
		t.Fatal(err)
	}
	want := []string{"d", validate.PanelSocketRoot, fmt.Sprintf("%04o", sidecarRootModeRaw), "root", auth.PeerGroup, "-"}
	for _, line := range strings.Split(string(snippet), "\n") {
		fields := strings.Fields(line)
		if len(fields) > 1 && fields[0] != "#" && fields[1] == validate.PanelSocketRoot {
			if !reflect.DeepEqual(fields, want) {
				t.Fatalf("tmpfiles line = %v, want %v", fields, want)
			}
			return
		}
	}
	t.Fatalf("tmpfiles snippet has no line for %s", validate.PanelSocketRoot)
}

// TestSidecarConfigTreeOwnershipAsRoot proves the release-1 ownership model
// end to end with real uids. It needs root and is skipped otherwise; run it
// in a throwaway container with the bridge unit's capability set (no
// CAP_DAC_*), plus SETUID/SETGID to spawn the other uids:
//
//	CGO_ENABLED=0 go test -c -o runner.test ./internal/runner
//	docker run --rm --cap-drop ALL --cap-add CHOWN --cap-add FOWNER \
//	  --cap-add SETUID --cap-add SETGID -v "$PWD/runner.test:/runner.test:ro" \
//	  redis:8-alpine /runner.test -test.run TestSidecarConfigTreeOwnershipAsRoot -test.v
//
// It checks that whichever API wrote config.json — an unprivileged uid in the
// panel group, a uid-0 API without CAP_DAC_OVERRIDE, or an older uid-0 API
// that chowned the file to 1001:1001 0600 — the launch leaves a tree the next
// API of either kind can write and the sidecar (1001:1001) can read but not
// modify.
func TestSidecarConfigTreeOwnershipAsRoot(t *testing.T) {
	if os.Geteuid() != 0 {
		t.Skip("needs root; see the doc comment for the container command")
	}
	if status, err := os.ReadFile("/proc/self/status"); err == nil {
		for _, line := range strings.Split(string(status), "\n") {
			if strings.HasPrefix(line, "CapEff:") {
				t.Log(line)
			}
		}
	}
	const panelGID = 987
	const apiUID = 1000

	// The per-test temp dirs are created 0700; the other uids must traverse
	// them to reach the tree, as they traverse /run on the host.
	base := t.TempDir()
	for _, dir := range []string{filepath.Dir(base), base} {
		if err := os.Chmod(dir, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	root := filepath.Join(base, "rnsquadjs")
	if err := os.Mkdir(root, 0o770); err != nil {
		t.Fatal(err)
	}
	// tmpfiles.d: d /run/squad-panel/rnsquadjs 0770 root panel
	if err := os.Chown(root, 0, panelGID); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(root, 0o770); err != nil {
		t.Fatal(err)
	}
	f := &runnertest.Fake{Stdout: []byte("rns\n")}
	d := NewDocker(f)
	d.SocketRoot = root
	d.SavedRoot = t.TempDir()
	d.PanelGID = panelGID
	// The game server creates its Logs dir; this test is about the config tree.
	if err := os.MkdirAll(filepath.Join(d.SavedRoot, sidecarTreeServerID, "Logs"), 0o755); err != nil {
		t.Fatal(err)
	}
	spec := RNSquadJSRunSpec{ServerID: sidecarTreeServerID}
	serverDir := filepath.Join(root, spec.ServerID)
	configPath := filepath.Join(serverDir, "config.json")

	runAs := func(uid, gid uint32, script string, extra ...*os.File) error {
		cmd := exec.Command("sh", "-c", script)
		cmd.ExtraFiles = extra
		cmd.SysProcAttr = &syscall.SysProcAttr{Credential: &syscall.Credential{Uid: uid, Gid: gid, Groups: []uint32{}}}
		out, err := cmd.CombinedOutput()
		if err != nil {
			return errors.New(strings.TrimSpace(string(out)) + ": " + err.Error())
		}
		return nil
	}
	// apiWrite renders config.json the way writeSidecarConfig does: mkdir,
	// tmp file 0640, rename over the final path.
	apiWrite := func(uid uint32, content string) error {
		return runAs(uid, panelGID, "umask 022 && mkdir -p '"+serverDir+"' && printf '"+content+"' > '"+configPath+".tmp' && chmod 640 '"+configPath+".tmp' && mv '"+configPath+".tmp' '"+configPath+"'")
	}
	launch := func() {
		t.Helper()
		if _, err := d.RunRNSquadJS(context.Background(), spec); err != nil {
			t.Fatalf("RunRNSquadJS: %v", err)
		}
	}
	assertOwner := func(path string, uid, gid int, perm os.FileMode) {
		t.Helper()
		info, err := os.Lstat(path)
		if err != nil {
			t.Fatal(err)
		}
		st := info.Sys().(*syscall.Stat_t)
		if int(st.Uid) != uid || int(st.Gid) != gid || info.Mode().Perm() != perm {
			t.Fatalf("%s = %d:%d %o, want %d:%d %o", path, st.Uid, st.Gid, info.Mode().Perm(), uid, gid, perm)
		}
	}
	// sidecarRead reads config.json as uid/gid 1001 through an inherited
	// O_PATH descriptor, the way the sidecar sees its :ro file bind (dockerd
	// resolves the bind source as root, so only the file's own bits apply).
	sidecarRead := func(want string) {
		t.Helper()
		fd, err := unix.Open(configPath, unix.O_PATH|unix.O_CLOEXEC, 0)
		if err != nil {
			t.Fatal(err)
		}
		file := os.NewFile(uintptr(fd), configPath)
		defer file.Close()
		if err := runAs(sidecarUID, sidecarGID, "[ \"$(cat /proc/self/fd/3)\" = '"+want+"' ]", file); err != nil {
			t.Fatalf("sidecar cannot read config.json: %v", err)
		}
		if err := runAs(sidecarUID, sidecarGID, "printf x >> /proc/self/fd/3", file); err == nil {
			t.Fatal("sidecar could write config.json")
		}
	}

	// 1. An unprivileged API (uid 1000, primary group panel) creates the
	// server dir and renders config.json; the launch claims both.
	if err := apiWrite(apiUID, "one"); err != nil {
		t.Fatalf("uid-1000 api write: %v", err)
	}
	launch()
	assertOwner(root, 0, panelGID, 0o770)
	assertOwner(serverDir, 0, panelGID, 0o770)
	assertOwner(configPath, 0, sidecarGID, 0o640)
	assertOwner(filepath.Join(serverDir, "sock"), sidecarUID, 0, 0o770)
	sidecarRead("one")

	// The sidecar cannot create files in the server dir either.
	dirFd, err := unix.Open(serverDir, unix.O_PATH|unix.O_DIRECTORY|unix.O_CLOEXEC, 0)
	if err != nil {
		t.Fatal(err)
	}
	dirFile := os.NewFile(uintptr(dirFd), serverDir)
	if err := runAs(sidecarUID, sidecarGID, "printf x > /proc/self/fd/3/planted", dirFile); err == nil {
		t.Fatal("sidecar could write into the server dir")
	}
	dirFile.Close()

	// 2. The next uid-1000 API replaces the root-owned config.json.
	if err := apiWrite(apiUID, "two"); err != nil {
		t.Fatalf("uid-1000 api rewrite: %v", err)
	}
	launch()
	sidecarRead("two")

	// 3. A rolled-back uid-0 API without CAP_DAC_OVERRIDE writes as the owner.
	if err := apiWrite(0, "three"); err != nil {
		t.Fatalf("uid-0 api rewrite: %v", err)
	}
	launch()
	assertOwner(configPath, 0, sidecarGID, 0o640)
	sidecarRead("three")

	// 4. An older uid-0 API wrote 0600 and chowned the file to 1001:1001.
	if err := runAs(0, panelGID, "printf four > '"+configPath+".tmp' && chmod 600 '"+configPath+".tmp' && chown 1001:1001 '"+configPath+".tmp' && mv '"+configPath+".tmp' '"+configPath+"'"); err != nil {
		t.Fatalf("old api write: %v", err)
	}
	launch()
	assertOwner(configPath, 0, sidecarGID, 0o640)
	sidecarRead("four")

	// 5. A server dir a uid-1000 API created but no launch has claimed yet
	// (0755 1000:panel) is still claimed by the next launch.
	if err := os.RemoveAll(serverDir); err != nil {
		t.Fatal(err)
	}
	if err := apiWrite(apiUID, "five"); err != nil {
		t.Fatalf("uid-1000 api write into a fresh dir: %v", err)
	}
	assertOwner(serverDir, apiUID, panelGID, 0o755)
	launch()
	assertOwner(serverDir, 0, panelGID, 0o770)
	assertOwner(configPath, 0, sidecarGID, 0o640)
	sidecarRead("five")
}
