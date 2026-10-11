package runner

import (
	"context"
	"errors"
	"strings"
	"testing"

	"github.com/seregatipich/squad-admin-panel/apps/bridge/internal/runner/runnertest"
	"github.com/seregatipich/squad-admin-panel/apps/bridge/internal/validate"
)

const (
	batchA = "squad-019dbb45-3556-751f-9124-d4cf0e6b0053"
	batchB = "squad-019dbb45-3556-751f-9124-d4cf0e6b0054"
	batchC = "squad-019dbb45-3556-751f-9124-d4cf0e6b0055"
)

// scriptedRunner answers each Run call through fn and records the arguments,
// so a test can assert both how many docker forks a batch took and what each
// of them was asked.
type scriptedRunner struct {
	runnertest.Fake
	fn func(args []string) (stdout, stderr string, exit int)
}

func (s *scriptedRunner) Run(ctx context.Context, cmd string, args []string, env []string) ([]byte, []byte, int, error) {
	_, _, _, _ = s.Fake.Run(ctx, cmd, args, env)
	so, se, exit := s.fn(args)
	return []byte(so), []byte(se), exit, nil
}

func statsLine(name, cpu string) string {
	return `{"Name":"` + name + `","CPUPerc":"` + cpu + `%","MemUsage":"1GiB / 4GiB","MemPerc":"25.00%","PIDs":"7"}` + "\n"
}

func inspectLine(name, status string, running bool) string {
	run := "false"
	if running {
		run = "true"
	}
	return `{"Name":"/` + name + `","State":{"Status":"` + status + `","Running":` + run + `,"Pid":3,"ExitCode":0},"Config":{"Image":"img","Labels":{"k":"v"}},"RestartCount":2}` + "\n"
}

func TestStatsBatchUsesOneForkForAllContainers(t *testing.T) {
	s := &scriptedRunner{fn: func(args []string) (string, string, int) {
		return statsLine(batchA, "10.5") + statsLine(batchB, "20.0") + statsLine(batchC, "0.00"), "", 0
	}}
	d := NewDocker(s)
	res, err := d.StatsBatch(context.Background(), []string{batchA, batchB, batchC})
	if err != nil {
		t.Fatalf("StatsBatch: %v", err)
	}
	if len(s.Calls) != 1 {
		t.Fatalf("docker forks: want 1, got %d (%v)", len(s.Calls), s.Calls)
	}
	wantArgs := []string{"stats", "--no-stream", "--format", "{{json .}}", batchA, batchB, batchC}
	if strings.Join(s.Calls[0].Args, " ") != strings.Join(wantArgs, " ") {
		t.Errorf("args: want %v, got %v", wantArgs, s.Calls[0].Args)
	}
	if len(res) != 3 {
		t.Fatalf("results: want 3, got %d", len(res))
	}
	if res[0].Name != batchA || !res[0].Found || res[0].CPUPercent != 10.5 || res[0].Pids != 7 {
		t.Errorf("first result wrong: %+v", res[0])
	}
	if res[1].CPUPercent != 20 || res[2].Name != batchC {
		t.Errorf("order or values wrong: %+v", res)
	}
}

func TestStatsBatchDropsUnknownContainerAndRetries(t *testing.T) {
	s := &scriptedRunner{fn: func(args []string) (string, string, int) {
		for _, a := range args {
			if a == batchB {
				return "", "Error response from daemon: No such container: " + batchB + "\n", 1
			}
		}
		return statsLine(batchA, "1.00") + statsLine(batchC, "3.00"), "", 0
	}}
	d := NewDocker(s)
	res, err := d.StatsBatch(context.Background(), []string{batchA, batchB, batchC})
	if err != nil {
		t.Fatalf("StatsBatch: %v", err)
	}
	if len(s.Calls) != 2 {
		t.Fatalf("docker forks: want 2 (one failed, one retry), got %d", len(s.Calls))
	}
	if !res[0].Found || res[1].Found || !res[2].Found {
		t.Errorf("found flags wrong: %+v", res)
	}
	if res[1].Name != batchB {
		t.Errorf("missing container must keep its name, got %q", res[1].Name)
	}
}

func TestStatsBatchAllMissingNeverLoopsForever(t *testing.T) {
	s := &scriptedRunner{fn: func(args []string) (string, string, int) {
		return "", "Error response from daemon: No such container: " + args[len(args)-1] + "\n", 1
	}}
	d := NewDocker(s)
	res, err := d.StatsBatch(context.Background(), []string{batchA, batchB})
	if err != nil {
		t.Fatalf("StatsBatch: %v", err)
	}
	if len(s.Calls) != 2 {
		t.Errorf("docker forks: want 2, got %d", len(s.Calls))
	}
	if res[0].Found || res[1].Found {
		t.Errorf("nothing should be found: %+v", res)
	}
}

func TestStatsBatchUnrelatedFailureIsAnError(t *testing.T) {
	s := &scriptedRunner{fn: func([]string) (string, string, int) {
		return "", "Cannot connect to the Docker daemon", 1
	}}
	d := NewDocker(s)
	if _, err := d.StatsBatch(context.Background(), []string{batchA}); err == nil {
		t.Fatal("expected the daemon failure to surface")
	}
}

func TestStatsBatchDeduplicatesAndSkipsForkWhenEmpty(t *testing.T) {
	s := &scriptedRunner{fn: func([]string) (string, string, int) {
		return statsLine(batchA, "1.00"), "", 0
	}}
	d := NewDocker(s)
	res, err := d.StatsBatch(context.Background(), []string{batchA, batchA})
	if err != nil || len(res) != 1 {
		t.Fatalf("want one deduplicated result, got %+v, %v", res, err)
	}
	s.Calls = nil
	res, err = d.StatsBatch(context.Background(), nil)
	if err != nil || len(res) != 0 || len(s.Calls) != 0 {
		t.Fatalf("empty batch must not fork: %+v %v calls=%d", res, err, len(s.Calls))
	}
}

func TestBatchRejectsBadNamesAndOversizedBatches(t *testing.T) {
	d := NewDocker(&runnertest.Fake{})
	if _, err := d.StatsBatch(context.Background(), []string{batchA, "../etc/passwd"}); !errors.Is(err, validate.ErrForbidden) {
		t.Errorf("stats: want ErrForbidden, got %v", err)
	}
	if _, err := d.InspectBatch(context.Background(), []string{"evil"}); !errors.Is(err, validate.ErrForbidden) {
		t.Errorf("inspect: want ErrForbidden, got %v", err)
	}
	tooMany := make([]string, MaxBatchContainers+1)
	for i := range tooMany {
		tooMany[i] = batchA
	}
	if _, err := d.InspectBatch(context.Background(), tooMany); !errors.Is(err, validate.ErrForbidden) {
		t.Errorf("oversized batch: want ErrForbidden, got %v", err)
	}
}

func TestInspectBatchUsesOneForkAndMarksMissingNotFound(t *testing.T) {
	s := &scriptedRunner{fn: func(args []string) (string, string, int) {
		return inspectLine(batchA, "running", true) + inspectLine(batchC, "exited", false),
			"error: no such object: " + batchB + "\n", 1
	}}
	d := NewDocker(s)
	res, err := d.InspectBatch(context.Background(), []string{batchA, batchB, batchC})
	if err != nil {
		t.Fatalf("InspectBatch: %v", err)
	}
	if len(s.Calls) != 1 {
		t.Fatalf("docker forks: want 1, got %d", len(s.Calls))
	}
	if len(res) != 3 {
		t.Fatalf("results: want 3, got %d", len(res))
	}
	if res[0].Name != batchA || res[0].State != "running" || !res[0].Running || res[0].RestartCnt != 2 || res[0].Labels["k"] != "v" {
		t.Errorf("first result wrong: %+v", res[0])
	}
	if res[1].Name != batchB || res[1].State != "not_found" || res[1].Running {
		t.Errorf("missing container must be not_found: %+v", res[1])
	}
	if res[2].State != "exited" {
		t.Errorf("third result wrong: %+v", res[2])
	}
}

func TestInspectBatchRealFailureIsAnError(t *testing.T) {
	s := &scriptedRunner{fn: func([]string) (string, string, int) {
		return "", "Cannot connect to the Docker daemon at unix:///var/run/docker.sock", 1
	}}
	d := NewDocker(s)
	if _, err := d.InspectBatch(context.Background(), []string{batchA}); err == nil {
		t.Fatal("expected the daemon failure to surface")
	}
}

func TestInspectBatchMixedStderrIsAnError(t *testing.T) {
	s := &scriptedRunner{fn: func([]string) (string, string, int) {
		return inspectLine(batchA, "running", true),
			"error: no such object: " + batchB + "\npermission denied\n", 1
	}}
	d := NewDocker(s)
	if _, err := d.InspectBatch(context.Background(), []string{batchA, batchB}); err == nil {
		t.Fatal("a non-missing stderr line must not be swallowed")
	}
}
