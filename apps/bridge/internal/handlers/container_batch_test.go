package handlers

import (
	"context"
	"encoding/json"
	"testing"

	"github.com/seregatipich/squad-admin-panel/apps/bridge/internal/rpc"
	"github.com/seregatipich/squad-admin-panel/apps/bridge/internal/runner"
	"github.com/seregatipich/squad-admin-panel/apps/bridge/internal/runner/runnertest"
)

const (
	batchContainerA = "squad-019dbb45-3556-751f-9124-d4cf0e6b0053"
	batchContainerB = "squad-019dbb45-3556-751f-9124-d4cf0e6b0054"
)

func callBatch(t *testing.T, fake *runnertest.Fake, method string, names []string) rpc.Response {
	t.Helper()
	params, _ := json.Marshal(map[string]any{"names": names})
	d := &Dispatcher{Docker: runner.NewDocker(fake)}
	return d.Handle(context.Background(), &rpc.Request{ID: "req-batch", Method: method, Params: params}, func(rpc.StreamFrame) {})
}

func TestContainerStatsBatch_ReturnsOneEntryPerContainerFromOneFork(t *testing.T) {
	fake := &runnertest.Fake{Stdout: []byte(
		`{"Name":"` + batchContainerA + `","CPUPerc":"12.50%","MemUsage":"1GiB / 4GiB","MemPerc":"25.00%","PIDs":"9"}` + "\n" +
			`{"Name":"` + batchContainerB + `","CPUPerc":"1.00%","MemUsage":"2GiB / 4GiB","MemPerc":"50.00%","PIDs":"3"}` + "\n")}
	resp := callBatch(t, fake, "container_stats_batch", []string{batchContainerA, batchContainerB})
	if !resp.OK {
		t.Fatalf("expected OK, got %+v", resp.Error)
	}
	var got struct {
		Stats []runner.StatsResult `json:"stats"`
	}
	if err := json.Unmarshal(resp.Result, &got); err != nil {
		t.Fatalf("decode: %v", err)
	}
	if len(got.Stats) != 2 || got.Stats[0].Name != batchContainerA || got.Stats[0].CPUPercent != 12.5 || got.Stats[1].Pids != 3 {
		t.Errorf("unexpected stats: %+v", got.Stats)
	}
	if len(fake.Calls) != 1 {
		t.Errorf("docker forks: want 1, got %d", len(fake.Calls))
	}
}

func TestContainerInspectBatch_ReportsMissingAsNotFound(t *testing.T) {
	fake := &runnertest.Fake{
		Stdout: []byte(`{"Name":"/` + batchContainerA + `","State":{"Status":"running","Running":true},"Config":{"Image":"i"}}` + "\n"),
		Stderr: []byte("error: no such object: " + batchContainerB + "\n"),
		Exit:   1,
	}
	resp := callBatch(t, fake, "container_inspect_batch", []string{batchContainerA, batchContainerB})
	if !resp.OK {
		t.Fatalf("expected OK, got %+v", resp.Error)
	}
	var got struct {
		Containers []runner.InspectResult `json:"containers"`
	}
	if err := json.Unmarshal(resp.Result, &got); err != nil {
		t.Fatalf("decode: %v", err)
	}
	if len(got.Containers) != 2 || !got.Containers[0].Running || got.Containers[1].State != "not_found" {
		t.Errorf("unexpected containers: %+v", got.Containers)
	}
	if len(fake.Calls) != 1 {
		t.Errorf("docker forks: want 1, got %d", len(fake.Calls))
	}
}

func TestContainerBatch_ForbiddenNameInvalidParamsAndLimit(t *testing.T) {
	for _, method := range []string{"container_stats_batch", "container_inspect_batch"} {
		fake := &runnertest.Fake{}
		resp := callBatch(t, fake, method, []string{batchContainerA, "evil-container"})
		if resp.OK || resp.Error == nil || resp.Error.Code != rpc.CodeForbidden {
			t.Errorf("%s: expected forbidden for a non-squad name, got %+v", method, resp)
		}
		if len(fake.Calls) != 0 {
			t.Errorf("%s: a rejected batch must not reach docker", method)
		}

		tooMany := make([]string, runner.MaxBatchContainers+1)
		for i := range tooMany {
			tooMany[i] = batchContainerA
		}
		resp = callBatch(t, fake, method, tooMany)
		if resp.OK || resp.Error == nil || resp.Error.Code != rpc.CodeForbidden {
			t.Errorf("%s: expected forbidden over the batch limit, got %+v", method, resp)
		}

		d := &Dispatcher{Docker: runner.NewDocker(fake)}
		resp = d.Handle(context.Background(), &rpc.Request{ID: "r", Method: method, Params: json.RawMessage(`{"names":`)}, func(rpc.StreamFrame) {})
		if resp.OK || resp.Error == nil || resp.Error.Code != rpc.CodeInvalidArgs {
			t.Errorf("%s: expected invalid_args, got %+v", method, resp)
		}
	}
}
