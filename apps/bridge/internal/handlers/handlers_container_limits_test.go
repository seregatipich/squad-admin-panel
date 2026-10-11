package handlers

import (
	"context"
	"encoding/json"
	"strings"
	"testing"

	"github.com/seregatipich/squad-admin-panel/apps/bridge/internal/rpc"
	"github.com/seregatipich/squad-admin-panel/apps/bridge/internal/runner"
	"github.com/seregatipich/squad-admin-panel/apps/bridge/internal/runner/runnertest"
)

const limitsTestServerID = "019dbb45-3556-751f-9124-d4cf0e6b0053"

func containerRunParamsFor(extra map[string]any) json.RawMessage {
	params := map[string]any{
		"server_id":    limitsTestServerID,
		"image":        "squad-server:latest",
		"game_port":    7788,
		"query_port":   27166,
		"beacon_port":  15001,
		"rcon_port":    21115,
		"configs_host": "/var/lib/squad-panel/configs/" + limitsTestServerID + "/ServerConfig",
		"saved_host":   "/var/lib/squad-panel/saved/" + limitsTestServerID,
		"depot_volume": "squad-depot",
	}
	for k, v := range extra {
		params[k] = v
	}
	raw, _ := json.Marshal(params)
	return raw
}

func TestContainerRun_ForwardsResourceLimitsToDocker(t *testing.T) {
	fake := &runnertest.Fake{Stdout: []byte("cid\n")}
	d := &Dispatcher{Docker: runner.NewDocker(fake)}
	req := &rpc.Request{ID: "req-limits", Method: "container_run", Params: containerRunParamsFor(map[string]any{
		"memory_mb":             8192,
		"memory_reservation_mb": 6144,
		"pids_limit":            2048,
	})}
	resp := d.Handle(context.Background(), req, func(rpc.StreamFrame) {})
	if !resp.OK {
		t.Fatalf("expected success, got %+v", resp.Error)
	}
	args := strings.Join(fake.Calls[0].Args, " ")
	for _, want := range []string{"--memory 8192m", "--memory-reservation 6144m", "--pids-limit 2048"} {
		if !strings.Contains(args, want) {
			t.Errorf("docker args lack %q: %s", want, args)
		}
	}
}

// Callers that predate the limit fields (an older API) keep working, and an
// explicit null (a newer API with no limit configured) is the same as absent.
func TestContainerRun_WithoutLimitsStartsUnlimited(t *testing.T) {
	for name, extra := range map[string]map[string]any{
		"fields absent": nil,
		"fields null":   {"memory_mb": nil, "memory_reservation_mb": nil, "pids_limit": nil},
	} {
		t.Run(name, func(t *testing.T) {
			fake := &runnertest.Fake{Stdout: []byte("cid\n")}
			d := &Dispatcher{Docker: runner.NewDocker(fake)}
			req := &rpc.Request{ID: "req-nolimits", Method: "container_run", Params: containerRunParamsFor(extra)}
			resp := d.Handle(context.Background(), req, func(rpc.StreamFrame) {})
			if !resp.OK {
				t.Fatalf("expected success, got %+v", resp.Error)
			}
			args := strings.Join(fake.Calls[0].Args, " ")
			for _, flag := range []string{"--memory", "--pids-limit"} {
				if strings.Contains(args, flag) {
					t.Errorf("docker args must not contain %s: %s", flag, args)
				}
			}
		})
	}
}

func TestContainerRun_OutOfRangeLimitReturnsForbidden(t *testing.T) {
	fake := &runnertest.Fake{}
	d := &Dispatcher{Docker: runner.NewDocker(fake)}
	req := &rpc.Request{ID: "req-badlimit", Method: "container_run", Params: containerRunParamsFor(map[string]any{
		"pids_limit": 2,
	})}
	resp := d.Handle(context.Background(), req, func(rpc.StreamFrame) {})
	if resp.OK || resp.Error == nil || resp.Error.Code != rpc.CodeForbidden {
		t.Fatalf("expected CodeForbidden, got %+v", resp)
	}
	if len(fake.Calls) != 0 {
		t.Fatalf("docker must not be invoked, got %d calls", len(fake.Calls))
	}
}
