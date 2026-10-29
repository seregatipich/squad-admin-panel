package runner

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"syscall"
	"testing"

	"github.com/seregatipich/squad-admin-panel/apps/bridge/internal/fsx"
	"github.com/seregatipich/squad-admin-panel/apps/bridge/internal/runner/runnertest"
	"github.com/seregatipich/squad-admin-panel/apps/bridge/internal/validate"
)

// userOwnedComposeDir is a deploy dir with the compose file, the env file and
// restore.sh, owned by the (non-root) test user: the kind of tree the
// root-owned check must refuse (A-BR-2).
func userOwnedComposeDir(t *testing.T) string {
	t.Helper()
	t.Setenv("PANEL_COMPOSE_FILE", "")
	t.Setenv("PANEL_COMPOSE_ENV_FILES", "")
	dir := t.TempDir()
	for _, rel := range []string{defaultComposeFile, defaultComposeEnvFiles, "infrastructure/operations/restore.sh"} {
		path := filepath.Join(dir, rel)
		if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, []byte("x"), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	return dir
}

// ownerCheck is a compose-dir check that looks only at the owner of dir and
// refuses unless it is want, so a refusal can come from nothing but the file
// owner (the real check would already refuse the world-writable /tmp above
// every t.TempDir).
func ownerCheck(want uint32) func(dir string) error {
	return func(dir string) error {
		var st syscall.Stat_t
		if err := syscall.Lstat(dir, &st); err != nil {
			return fmt.Errorf("%w: %s: %v", validate.ErrForbidden, dir, err)
		}
		if st.Uid != want {
			return fmt.Errorf("%w: %s: owned by uid %d, want %d", validate.ErrForbidden, dir, st.Uid, want)
		}
		return nil
	}
}

// notTestUser is a uid that does not own the test's temp dirs.
var notTestUser = uint32(os.Getuid()) + 1

var backupRPCs = map[string]func(d *DockerRunner) error{
	"backup_snapshots": func(d *DockerRunner) error {
		_, err := d.BackupSnapshots(context.Background())
		return err
	},
	"backup_run": func(d *DockerRunner) error {
		_, err := d.BackupRun(context.Background(), nil, nil)
		return err
	},
	"backup_restore": func(d *DockerRunner) error {
		_, err := d.BackupRestore(context.Background(), "latest", nil, nil)
		return err
	},
}

func TestBackupRPCsRefuseComposeDirWithUntrustedOwner(t *testing.T) {
	for name, call := range backupRPCs {
		t.Run(name, func(t *testing.T) {
			f := &runnertest.Fake{Stdout: []byte("[]")}
			dir := userOwnedComposeDir(t)
			d := &DockerRunner{Bin: "docker", R: f, ComposeDir: dir, ComposeTreeCheck: ownerCheck(notTestUser)}
			err := call(d)
			if !errors.Is(err, validate.ErrForbidden) {
				t.Fatalf("expected ErrForbidden for a compose dir with an untrusted owner, got %v", err)
			}
			if !strings.Contains(err.Error(), dir+": owned by uid") {
				t.Fatalf("expected the refusal to name %q and its owner, got %v", dir, err)
			}
			if len(f.Calls) != 0 {
				t.Fatalf("expected no command to run, got %+v", f.Calls)
			}
		})
	}
}

// A runner built without NewDocker (ComposeTreeCheck nil) must still run the
// default check, never skip it.
func TestZeroValueComposeTreeCheckFallsBackToDefault(t *testing.T) {
	var checked []string
	restore := SetComposeTreeCheckForTest(func(dir string) error {
		checked = append(checked, dir)
		return ownerCheck(notTestUser)(dir)
	})
	t.Cleanup(restore)
	for name, call := range backupRPCs {
		t.Run(name, func(t *testing.T) {
			f := &runnertest.Fake{Stdout: []byte("[]")}
			dir := userOwnedComposeDir(t)
			d := &DockerRunner{Bin: "docker", R: f, ComposeDir: dir}
			checked = nil
			if err := call(d); !errors.Is(err, validate.ErrForbidden) {
				t.Fatalf("expected ErrForbidden from the default check, got %v", err)
			}
			if len(checked) != 1 || checked[0] != dir {
				t.Fatalf("expected the default check to see %q once, got %v", dir, checked)
			}
			if len(f.Calls) != 0 {
				t.Fatalf("expected no command to run, got %+v", f.Calls)
			}
		})
	}
}

func TestDefaultComposeTreeCheckIsRequireRootOwnedTree(t *testing.T) {
	got := reflect.ValueOf(productionComposeTreeCheck).Pointer()
	if want := reflect.ValueOf(fsx.RequireRootOwnedTree).Pointer(); got != want {
		t.Fatal("defaultComposeTreeCheck must be fsx.RequireRootOwnedTree")
	}
	if err := productionComposeTreeCheck(userOwnedComposeDir(t)); !errors.Is(err, validate.ErrForbidden) {
		t.Fatalf("the production check must refuse a test temp tree, got %v", err)
	}
}

func TestBackupRPCsCheckTheComposeDir(t *testing.T) {
	f := &runnertest.Fake{Stdout: []byte("[]")}
	d := NewDocker(f)
	d.ComposeDir = userOwnedComposeDir(t)
	var checked []string
	d.ComposeTreeCheck = func(dir string) error {
		checked = append(checked, dir)
		return nil
	}
	if _, err := d.BackupSnapshots(context.Background()); err != nil {
		t.Fatalf("a compose dir that passes the check must run, got %v", err)
	}
	if len(checked) != 1 || checked[0] != d.ComposeDir {
		t.Fatalf("expected the check to see %q once, got %v", d.ComposeDir, checked)
	}
	if len(f.Calls) != 1 {
		t.Fatalf("expected one docker invocation, got %d", len(f.Calls))
	}
}
