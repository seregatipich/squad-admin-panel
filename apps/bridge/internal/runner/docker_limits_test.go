package runner

import (
	"context"
	"errors"
	"slices"
	"testing"

	"github.com/seregatipich/squad-admin-panel/apps/bridge/internal/runner/runnertest"
	"github.com/seregatipich/squad-admin-panel/apps/bridge/internal/validate"
)

func runArgs(t *testing.T, mutate func(*ContainerRunSpec)) []string {
	t.Helper()
	f := &runnertest.Fake{Stdout: []byte("id\n")}
	spec := validRunSpec()
	mutate(&spec)
	if _, err := NewDocker(f).Run(context.Background(), spec); err != nil {
		t.Fatalf("unexpected err: %v", err)
	}
	return f.Calls[0].Args
}

func flagValue(args []string, flag string) (string, bool) {
	i := slices.Index(args, flag)
	if i < 0 || i+1 >= len(args) {
		return "", false
	}
	return args[i+1], true
}

// A spec without limits starts the container unlimited, as every server did
// before the limits existed.
func TestDockerRunWithoutLimitsAddsNoLimitFlags(t *testing.T) {
	args := runArgs(t, func(*ContainerRunSpec) {})
	for _, flag := range []string{"--memory", "--memory-swap", "--memory-reservation", "--pids-limit"} {
		if slices.Contains(args, flag) {
			t.Errorf("%s must not be set without a limit: %v", flag, args)
		}
	}
}

func TestDockerRunAppliesResourceLimits(t *testing.T) {
	args := runArgs(t, func(s *ContainerRunSpec) {
		s.MemoryMB = 8192
		s.MemoryReservationMB = 6144
		s.PidsLimit = 2048
	})
	want := map[string]string{
		"--memory":             "8192m",
		"--memory-swap":        "8192m",
		"--memory-reservation": "6144m",
		"--pids-limit":         "2048",
	}
	for flag, value := range want {
		if got, ok := flagValue(args, flag); !ok || got != value {
			t.Errorf("%s = %q (present %v), want %q: %v", flag, got, ok, value, args)
		}
	}
	image := slices.Index(args, "squad-server:latest")
	for flag := range want {
		if slices.Index(args, flag) > image {
			t.Errorf("%s must precede the image (docker option, not game arg): %v", flag, args)
		}
	}
}

func TestDockerRunAppliesEachLimitIndependently(t *testing.T) {
	args := runArgs(t, func(s *ContainerRunSpec) { s.PidsLimit = 512 })
	if got, ok := flagValue(args, "--pids-limit"); !ok || got != "512" {
		t.Errorf("--pids-limit = %q, want 512: %v", got, args)
	}
	if slices.Contains(args, "--memory") {
		t.Errorf("--memory must stay unset when only pids is limited: %v", args)
	}

	args = runArgs(t, func(s *ContainerRunSpec) { s.MemoryReservationMB = 4096 })
	if got, ok := flagValue(args, "--memory-reservation"); !ok || got != "4096m" {
		t.Errorf("--memory-reservation = %q, want 4096m: %v", got, args)
	}
	if slices.Contains(args, "--memory") || slices.Contains(args, "--memory-swap") {
		t.Errorf("a reservation alone must not impose a hard limit: %v", args)
	}
}

func TestDockerRunRejectsOutOfPolicyLimits(t *testing.T) {
	cases := map[string]func(*ContainerRunSpec){
		"negative memory":            func(s *ContainerRunSpec) { s.MemoryMB = -1 },
		"memory below floor":         func(s *ContainerRunSpec) { s.MemoryMB = validate.MinServerMemoryMB - 1 },
		"memory above ceiling":       func(s *ContainerRunSpec) { s.MemoryMB = validate.MaxServerMemoryMB + 1 },
		"reservation below floor":    func(s *ContainerRunSpec) { s.MemoryReservationMB = 1 },
		"reservation above ceiling":  func(s *ContainerRunSpec) { s.MemoryReservationMB = validate.MaxServerMemoryMB + 1 },
		"pids below floor":           func(s *ContainerRunSpec) { s.PidsLimit = validate.MinServerPids - 1 },
		"pids above ceiling":         func(s *ContainerRunSpec) { s.PidsLimit = validate.MaxServerPids + 1 },
		"negative pids":              func(s *ContainerRunSpec) { s.PidsLimit = -5 },
		"reservation exceeds memory": func(s *ContainerRunSpec) { s.MemoryMB = 1024; s.MemoryReservationMB = 2048 },
	}
	for name, mutate := range cases {
		t.Run(name, func(t *testing.T) {
			f := &runnertest.Fake{}
			spec := validRunSpec()
			mutate(&spec)
			if _, err := NewDocker(f).Run(context.Background(), spec); !errors.Is(err, validate.ErrForbidden) {
				t.Fatalf("expected ErrForbidden, got %v", err)
			}
			if len(f.Calls) != 0 {
				t.Fatalf("docker must not be invoked, got %d calls", len(f.Calls))
			}
		})
	}
}

func TestDockerRunAcceptsReservationEqualToMemory(t *testing.T) {
	args := runArgs(t, func(s *ContainerRunSpec) { s.MemoryMB = 4096; s.MemoryReservationMB = 4096 })
	if got, _ := flagValue(args, "--memory-reservation"); got != "4096m" {
		t.Errorf("--memory-reservation = %q, want 4096m", got)
	}
}
