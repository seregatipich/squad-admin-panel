package runner

import (
	"context"
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/seregatipich/squad-admin-panel/apps/bridge/internal/runner/runnertest"
	"github.com/seregatipich/squad-admin-panel/apps/bridge/internal/validate"
)

// gatedRunner blocks every Stream call until release is closed, so a test can
// hold one maintenance operation in flight while it starts a conflicting one.
type gatedRunner struct {
	runnertest.Fake
	started chan struct{}
	release chan struct{}
}

func newGatedRunner() *gatedRunner {
	return &gatedRunner{started: make(chan struct{}, 8), release: make(chan struct{})}
}

func (g *gatedRunner) Stream(
	ctx context.Context, cmd string, args []string, env []string, onStdout, onStderr func([]byte),
) (int, error) {
	g.started <- struct{}{}
	select {
	case <-g.release:
	case <-time.After(time.Second):
	}
	return g.Fake.Stream(ctx, cmd, args, env, onStdout, onStderr)
}

// holdInFlight starts op on a goroutine and returns once its Stream call is
// blocked, plus a func that lets it finish and waits for it to return.
func holdInFlight(t *testing.T, g *gatedRunner, op func() error) (finish func()) {
	t.Helper()
	done := make(chan error, 1)
	go func() { done <- op() }()
	select {
	case <-g.started:
	case <-time.After(5 * time.Second):
		t.Fatal("operation never reached the runner")
	}
	return func() {
		close(g.release)
		if err := <-done; err != nil {
			t.Errorf("held operation failed: %v", err)
		}
	}
}

func newMaintenanceDocker(r Runner) *DockerRunner {
	return &DockerRunner{Bin: "docker", R: r, ComposeDir: "/opt/squad-admin-panel"}
}

func TestDepotUpdateRefusesConcurrentUpdate(t *testing.T) {
	g := newGatedRunner()
	d := newMaintenanceDocker(g)
	finish := holdInFlight(t, g, func() error {
		_, err := d.DepotUpdate(context.Background(), nil, nil)
		return err
	})

	_, err := d.DepotUpdate(context.Background(), nil, nil)
	if !errors.Is(err, ErrBusy) {
		t.Fatalf("second depot update: want ErrBusy, got %v", err)
	}
	finish()

	d.R = &runnertest.Fake{}
	if _, err := d.DepotUpdate(context.Background(), nil, nil); err != nil {
		t.Fatalf("depot update after the first finished must be allowed, got %v", err)
	}
}

func TestBackupRunRefusedWhileRestoreRuns(t *testing.T) {
	g := newGatedRunner()
	d := newMaintenanceDocker(g)
	finish := holdInFlight(t, g, func() error {
		_, err := d.BackupRestore(context.Background(), "latest", nil, nil)
		return err
	})

	_, err := d.BackupRun(context.Background(), nil, nil)
	if !errors.Is(err, ErrBusy) {
		t.Fatalf("backup_run during backup_restore: want ErrBusy, got %v", err)
	}
	if !strings.Contains(err.Error(), "backup_restore") {
		t.Errorf("error should name the running operation, got %q", err)
	}
	finish()

	d.R = &runnertest.Fake{}
	if _, err := d.BackupRun(context.Background(), nil, nil); err != nil {
		t.Fatalf("backup run after the restore finished must be allowed, got %v", err)
	}
}

func TestBackupRestoreRefusedWhileBackupRuns(t *testing.T) {
	g := newGatedRunner()
	d := newMaintenanceDocker(g)
	finish := holdInFlight(t, g, func() error {
		_, err := d.BackupRun(context.Background(), nil, nil)
		return err
	})
	defer finish()

	if _, err := d.BackupRestore(context.Background(), "latest", nil, nil); !errors.Is(err, ErrBusy) {
		t.Fatalf("backup_restore during backup_run: want ErrBusy, got %v", err)
	}
}

func TestDepotUpdateDoesNotBlockBackup(t *testing.T) {
	g := newGatedRunner()
	d := newMaintenanceDocker(g)
	finish := holdInFlight(t, g, func() error {
		_, err := d.DepotUpdate(context.Background(), nil, nil)
		return err
	})
	defer finish()

	other := newMaintenanceDocker(&runnertest.Fake{})
	if _, err := other.BackupRun(context.Background(), nil, nil); err != nil {
		t.Fatalf("backup_run must not conflict with depot_update, got %v", err)
	}
}

func TestMaintenanceGuardReleasedOnRunnerError(t *testing.T) {
	d := newMaintenanceDocker(&runnertest.Fake{Err: errors.New("docker exploded")})
	if _, err := d.BackupRun(context.Background(), nil, nil); err == nil {
		t.Fatal("expected the runner error")
	}
	d.R = &runnertest.Fake{}
	if _, err := d.BackupRun(context.Background(), nil, nil); err != nil {
		t.Fatalf("guard leaked after a failed run: %v", err)
	}
}

func TestDepotUpdateJobNameIsUniquePerCall(t *testing.T) {
	f := &runnertest.Fake{}
	d := newMaintenanceDocker(f)
	for range 2 {
		if _, err := d.DepotUpdate(context.Background(), nil, nil); err != nil {
			t.Fatal(err)
		}
	}
	var names []string
	for _, c := range f.Calls {
		for i, a := range c.Args {
			if a == "--name" {
				names = append(names, c.Args[i+1])
			}
		}
	}
	if len(names) != 2 {
		t.Fatalf("want 2 depot jobs, got %v", names)
	}
	if names[0] == names[1] {
		t.Errorf("job names collide within one second: %q", names[0])
	}
	for _, n := range names {
		if err := validate.ContainerName(n); err != nil {
			t.Errorf("job name %q rejected by validate: %v", n, err)
		}
	}
}
