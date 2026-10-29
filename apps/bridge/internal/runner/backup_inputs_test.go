package runner

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"testing"

	"github.com/seregatipich/squad-admin-panel/apps/bridge/internal/runner/runnertest"
	"github.com/seregatipich/squad-admin-panel/apps/bridge/internal/validate"
)

// userOwnedComposeDir is a deploy dir with the compose file, the env file and
// restore.sh, owned by the (non-root) test user below /tmp: exactly the kind
// of tree the root-owned check must refuse (A-BR-2).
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

func TestBackupRPCsRefuseComposeDirThatIsNotRootOwned(t *testing.T) {
	calls := map[string]func(d *DockerRunner) error{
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
	for name, call := range calls {
		t.Run(name, func(t *testing.T) {
			f := &runnertest.Fake{Stdout: []byte("[]")}
			d := NewDocker(f)
			d.ComposeDir = userOwnedComposeDir(t)
			err := call(d)
			if !errors.Is(err, validate.ErrForbidden) {
				t.Fatalf("expected ErrForbidden for a compose dir that is not root-owned, got %v", err)
			}
			if len(f.Calls) != 0 {
				t.Fatalf("expected no command to run, got %+v", f.Calls)
			}
		})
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
