package main

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"net"
	"path/filepath"
	"sync"
	"testing"
	"time"

	"github.com/seregatipich/squad-admin-panel/apps/bridge/internal/handlers"
	"github.com/seregatipich/squad-admin-panel/apps/bridge/internal/rpc"
	"github.com/seregatipich/squad-admin-panel/apps/bridge/internal/runner"
)

const testContainer = "squad-019dbaa5-1234-7abc-8def-0123456789ab"

// gatedRunner stands in for a slow `docker stop`: Run reports the call on
// started and then blocks until release is closed or, unless ignoreCtx is
// set, its context is cancelled. A cancellation is reported on cancelled.
type gatedRunner struct {
	started   chan struct{}
	release   chan struct{}
	cancelled chan struct{}
	ignoreCtx bool
}

func newGatedRunner() *gatedRunner {
	return &gatedRunner{
		started:   make(chan struct{}, 16),
		release:   make(chan struct{}),
		cancelled: make(chan struct{}, 16),
	}
}

func (r *gatedRunner) Run(ctx context.Context, _ string, _ []string, _ []string) ([]byte, []byte, int, error) {
	r.started <- struct{}{}
	if r.ignoreCtx {
		<-r.release
		return nil, nil, 0, nil
	}
	select {
	case <-r.release:
		return nil, nil, 0, nil
	case <-ctx.Done():
		r.cancelled <- struct{}{}
		return nil, nil, -1, ctx.Err()
	}
}

// Stream behaves like `docker logs --follow`: it blocks until its context is
// cancelled and reports that on cancelled.
func (r *gatedRunner) Stream(ctx context.Context, _ string, _ []string, _ []string, _, _ func([]byte)) (int, error) {
	r.started <- struct{}{}
	<-ctx.Done()
	r.cancelled <- struct{}{}
	return -1, ctx.Err()
}

func discardLog() *slog.Logger { return slog.New(slog.NewTextHandler(io.Discard, nil)) }

func writeJSONFrame(t *testing.T, conn net.Conn, v any) {
	t.Helper()
	payload, err := json.Marshal(v)
	if err != nil {
		t.Fatalf("marshal: %v", err)
	}
	if err := rpc.WriteFrame(conn, payload); err != nil {
		t.Fatalf("write frame: %v", err)
	}
}

func sendRequest(t *testing.T, conn net.Conn, id, method string) {
	t.Helper()
	params, _ := json.Marshal(map[string]any{"name": testContainer, "tail": 10})
	writeJSONFrame(t, conn, rpc.Request{ID: id, Method: method, Params: params})
}

// readResponse returns the next non-stream frame as a Response, failing the
// test when none arrives within the timeout.
func readResponse(t *testing.T, conn net.Conn, timeout time.Duration) rpc.Response {
	t.Helper()
	_ = conn.SetReadDeadline(time.Now().Add(timeout))
	defer func() { _ = conn.SetReadDeadline(time.Time{}) }()
	for {
		payload, err := rpc.ReadFrame(conn)
		if err != nil {
			t.Fatalf("read frame: %v", err)
		}
		var probe map[string]json.RawMessage
		_ = json.Unmarshal(payload, &probe)
		if _, isStream := probe["stream"]; isStream {
			continue
		}
		var resp rpc.Response
		if err := json.Unmarshal(payload, &resp); err != nil {
			t.Fatalf("unmarshal response: %v", err)
		}
		return resp
	}
}

func waitSignal(t *testing.T, ch <-chan struct{}, what string) {
	t.Helper()
	select {
	case <-ch:
	case <-time.After(5 * time.Second):
		t.Fatalf("timed out waiting for %s", what)
	}
}

func expectNoSignal(t *testing.T, ch <-chan struct{}, wait time.Duration, what string) {
	t.Helper()
	select {
	case <-ch:
		t.Fatalf("unexpected %s", what)
	case <-time.After(wait):
	}
}

type servedConn struct {
	client *net.UnixConn
	done   chan struct{}
}

func startServeConn(t *testing.T, ctx context.Context, drain <-chan struct{}, fake runner.Runner) servedConn {
	t.Helper()
	trustCurrentUser(t)
	disp := &handlers.Dispatcher{Docker: runner.NewDocker(fake)}
	server, client := connectedPair(t)
	done := make(chan struct{})
	go func() {
		defer close(done)
		serveConn(ctx, drain, discardLog(), server, disp, handlers.RoleAPI)
	}()
	return servedConn{client: client, done: done}
}

// The client sends {"cancel":"<id>"} when its own timeout fires; the bridge
// must cancel that request's context (killing e.g. the docker CLI) instead of
// letting it run on with side effects the caller has already given up on.
func TestServeConn_CancelFrameCancelsOnlyItsTarget(t *testing.T) {
	fake := newGatedRunner()
	sc := startServeConn(t, context.Background(), nil, fake)

	sendRequest(t, sc.client, "stop-1", "container_stop")
	sendRequest(t, sc.client, "stop-2", "container_stop")
	waitSignal(t, fake.started, "first container_stop to start")
	waitSignal(t, fake.started, "second container_stop to start")

	writeJSONFrame(t, sc.client, map[string]string{"cancel": "stop-1"})
	waitSignal(t, fake.cancelled, "stop-1 context cancellation")
	resp := readResponse(t, sc.client, 5*time.Second)
	if resp.ID != "stop-1" || resp.OK {
		t.Fatalf("first frame after cancel = %+v, want the failed stop-1 response (the cancel frame itself is unanswered)", resp)
	}
	expectNoSignal(t, fake.cancelled, 100*time.Millisecond, "cancellation of stop-2")

	close(fake.release)
	resp = readResponse(t, sc.client, 5*time.Second)
	if resp.ID != "stop-2" || !resp.OK {
		t.Fatalf("stop-2 response = %+v, want success", resp)
	}
}

// A cancel for an id that is unknown (already finished, or never sent) is a
// no-op: no response, no effect on other requests.
func TestServeConn_CancelFrameForUnknownIDIsIgnored(t *testing.T) {
	fake := newGatedRunner()
	sc := startServeConn(t, context.Background(), nil, fake)

	writeJSONFrame(t, sc.client, map[string]string{"cancel": "never-sent"})
	writeJSONFrame(t, sc.client, rpc.Request{ID: "ping-1", Method: "ping"})
	resp := readResponse(t, sc.client, 5*time.Second)
	if resp.ID != "ping-1" || !resp.OK {
		t.Fatalf("response = %+v, want ping-1 ok as the only frame", resp)
	}
}

// Rolling-upgrade guarantee: an old client never sends a cancel frame and
// its request envelope has no `cancel` key. It must be served exactly as
// before, and the wire Request must still decode without the new field.
func TestServeConn_OldClientWithoutCancelFrameIsServedUnchanged(t *testing.T) {
	var req rpc.Request
	if err := json.Unmarshal([]byte(`{"id":"r1","method":"ping"}`), &req); err != nil {
		t.Fatalf("decode legacy request: %v", err)
	}
	if req.Cancel != "" || req.ID != "r1" || req.Method != "ping" {
		t.Fatalf("legacy request decoded as %+v", req)
	}

	fake := newGatedRunner()
	sc := startServeConn(t, context.Background(), nil, fake)
	if err := rpc.WriteFrame(sc.client, []byte(`{"id":"r1","method":"ping"}`)); err != nil {
		t.Fatalf("write: %v", err)
	}
	resp := readResponse(t, sc.client, 5*time.Second)
	if resp.ID != "r1" || !resp.OK {
		t.Fatalf("legacy ping response = %+v", resp)
	}
	sendRequest(t, sc.client, "stop-1", "container_stop")
	waitSignal(t, fake.started, "container_stop to start")
	close(fake.release)
	resp = readResponse(t, sc.client, 5*time.Second)
	if resp.ID != "stop-1" || !resp.OK {
		t.Fatalf("legacy container_stop response = %+v", resp)
	}
}

// Rolling-upgrade guarantee in the other direction: a bridge that predates
// the cancel frame decodes {"cancel":"<id>"} into its old Request shape (no
// Cancel field) as an empty id and method, and the dispatcher answers that
// with an error for id "" — a response no client has pending, so it is inert.
func TestLegacyBridgeDecodesCancelFrameAsInertUnknownMethod(t *testing.T) {
	var legacy struct {
		ID     string          `json:"id"`
		Method string          `json:"method"`
		Params json.RawMessage `json:"params,omitempty"`
	}
	if err := json.Unmarshal([]byte(`{"cancel":"stop-1"}`), &legacy); err != nil {
		t.Fatalf("legacy decode: %v", err)
	}
	if legacy.ID != "" || legacy.Method != "" {
		t.Fatalf("legacy decode = %+v, want empty id and method", legacy)
	}
	resp := (&handlers.Dispatcher{}).Handle(context.Background(), &rpc.Request{ID: legacy.ID, Method: legacy.Method}, nil)
	if resp.ID != "" || resp.OK || resp.Error == nil || resp.Error.Code != rpc.CodeInvalidArgs {
		t.Fatalf("legacy answer = %+v, want invalid_args for id \"\"", resp)
	}
}

// Shutdown drain: a request already running when the drain starts is not
// cancelled; it finishes, its response still reaches the client, and then
// serveConn returns without waiting for the client to hang up.
func TestServeConn_DrainLetsInFlightRequestFinish(t *testing.T) {
	fake := newGatedRunner()
	drain := make(chan struct{})
	sc := startServeConn(t, context.Background(), drain, fake)

	sendRequest(t, sc.client, "stop-1", "container_stop")
	waitSignal(t, fake.started, "container_stop to start")
	close(drain)
	expectNoSignal(t, fake.cancelled, 150*time.Millisecond, "cancellation during the drain")

	close(fake.release)
	resp := readResponse(t, sc.client, 5*time.Second)
	if resp.ID != "stop-1" || !resp.OK {
		t.Fatalf("response = %+v, want stop-1 ok", resp)
	}
	waitSignal(t, sc.done, "serveConn to return after the drain emptied")
}

// container_logs_follow never ends on its own, so the drain cancels it at
// once instead of holding every bridge restart for the whole drain window.
func TestServeConn_DrainCancelsLogFollowImmediately(t *testing.T) {
	fake := newGatedRunner()
	drain := make(chan struct{})
	sc := startServeConn(t, context.Background(), drain, fake)

	sendRequest(t, sc.client, "follow-1", "container_logs_follow")
	waitSignal(t, fake.started, "container_logs_follow to start")
	close(drain)
	waitSignal(t, fake.cancelled, "follow cancellation on drain")
	waitSignal(t, sc.done, "serveConn to return")
}

// When the drain window ends (ctx cancelled), requests still running are
// cancelled and serveConn returns.
func TestServeConn_HardStopCancelsDrainingRequest(t *testing.T) {
	fake := newGatedRunner()
	drain := make(chan struct{})
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	sc := startServeConn(t, ctx, drain, fake)

	sendRequest(t, sc.client, "stop-1", "container_stop")
	waitSignal(t, fake.started, "container_stop to start")
	close(drain)
	expectNoSignal(t, fake.cancelled, 100*time.Millisecond, "cancellation before the hard stop")
	cancel()
	waitSignal(t, fake.cancelled, "cancellation at the hard stop")
	waitSignal(t, sc.done, "serveConn to return")
}

// A request's concurrency slot must be free by the time its response reaches
// the client: a client that sends its next request as soon as it reads a
// response must never be refused as "bridge busy" while the limit is 1.
func TestServeConn_SlotIsFreeWhenResponseIsDelivered(t *testing.T) {
	prev := maxConcurrentRequests
	maxConcurrentRequests = 1
	t.Cleanup(func() { maxConcurrentRequests = prev })

	fake := newGatedRunner()
	close(fake.release)
	go func() {
		for range fake.started {
		}
	}()
	t.Cleanup(func() { close(fake.started) })
	sc := startServeConn(t, context.Background(), nil, fake)

	for i := 0; i < 500; i++ {
		id := fmt.Sprintf("stop-%d", i)
		sendRequest(t, sc.client, id, "container_stop")
		resp := readResponse(t, sc.client, 5*time.Second)
		if resp.ID != id || !resp.OK {
			t.Fatalf("iteration %d: response = %+v, want ok (slot still held after the response)", i, resp)
		}
	}
}

// The per-connection limit rejects excess requests with an immediate error
// instead of queueing them (queueing would stall cancel frames behind them),
// and a long-lived log follow does not count against it.
func TestServeConn_ConcurrencyLimitRejectsExcessButExemptsFollow(t *testing.T) {
	prev := maxConcurrentRequests
	maxConcurrentRequests = 1
	t.Cleanup(func() { maxConcurrentRequests = prev })

	fake := newGatedRunner()
	sc := startServeConn(t, context.Background(), nil, fake)

	sendRequest(t, sc.client, "follow-1", "container_logs_follow")
	waitSignal(t, fake.started, "follow to start")
	sendRequest(t, sc.client, "stop-1", "container_stop")
	waitSignal(t, fake.started, "stop-1 to start despite the running follow")
	sendRequest(t, sc.client, "stop-2", "container_stop")
	resp := readResponse(t, sc.client, 5*time.Second)
	if resp.ID != "stop-2" || resp.OK || resp.Error == nil || resp.Error.Code != rpc.CodeRuntimeError {
		t.Fatalf("over-limit response = %+v, want runtime_error for stop-2", resp)
	}

	close(fake.release)
	resp = readResponse(t, sc.client, 5*time.Second)
	if resp.ID != "stop-1" || !resp.OK {
		t.Fatalf("stop-1 response = %+v", resp)
	}
	sendRequest(t, sc.client, "stop-3", "container_stop")
	resp = readResponse(t, sc.client, 5*time.Second)
	if resp.ID != "stop-3" || !resp.OK {
		t.Fatalf("stop-3 after a slot freed = %+v, want ok", resp)
	}
}

// serve must not wait forever for a handler that ignores cancellation: once
// the hard stop fires it gives connections a short grace and then returns so
// the process exits well inside systemd's stop timeout.
func TestServe_ReturnsAfterGraceWhenHandlerIgnoresCancellation(t *testing.T) {
	trustCurrentUser(t)
	fake := newGatedRunner()
	fake.ignoreCtx = true
	t.Cleanup(func() { close(fake.release) })
	disp := &handlers.Dispatcher{Docker: runner.NewDocker(fake)}

	path := filepath.Join(t.TempDir(), "bridge.sock")
	listener, err := net.Listen("unix", path)
	if err != nil {
		t.Fatalf("listen: %v", err)
	}
	drain := make(chan struct{})
	hardCtx, hardStop := context.WithCancel(context.Background())
	defer hardStop()

	done := make(chan struct{})
	go func() {
		defer close(done)
		serve([]roleListener{{Listener: listener, role: handlers.RoleAPI}}, discardLog(), disp, drain, hardCtx, 200*time.Millisecond)
	}()

	client, err := net.Dial("unix", path)
	if err != nil {
		t.Fatalf("dial: %v", err)
	}
	defer client.Close()
	sendRequest(t, client, "stop-1", "container_stop")
	waitSignal(t, fake.started, "container_stop to start")

	_ = listener.Close()
	close(drain)
	hardStop()
	start := time.Now()
	waitSignal(t, done, "serve to return despite the stuck handler")
	if waited := time.Since(start); waited > 2*time.Second {
		t.Fatalf("serve returned after %v, want about the 200ms grace", waited)
	}
}

// serve returns as soon as every connection has finished; it does not sit
// out the grace period when nothing is stuck.
func TestServe_ReturnsPromptlyWhenConnectionsFinish(t *testing.T) {
	trustCurrentUser(t)
	disp := &handlers.Dispatcher{Docker: runner.NewDocker(newGatedRunner())}
	path := filepath.Join(t.TempDir(), "bridge.sock")
	listener, err := net.Listen("unix", path)
	if err != nil {
		t.Fatalf("listen: %v", err)
	}
	drain := make(chan struct{})
	hardCtx, hardStop := context.WithCancel(context.Background())
	defer hardStop()

	var wg sync.WaitGroup
	wg.Add(1)
	go func() {
		defer wg.Done()
		serve([]roleListener{{Listener: listener, role: handlers.RoleAPI}}, discardLog(), disp, drain, hardCtx, time.Hour)
	}()
	client, err := net.Dial("unix", path)
	if err != nil {
		t.Fatalf("dial: %v", err)
	}
	writeJSONFrame(t, client, rpc.Request{ID: "ping-1", Method: "ping"})
	if resp := readResponse(t, client, 5*time.Second); !resp.OK {
		t.Fatalf("ping = %+v", resp)
	}
	_ = listener.Close()
	close(drain)
	finished := make(chan struct{})
	go func() { wg.Wait(); close(finished) }()
	waitSignal(t, finished, "serve to return once the idle connection drained")
	_ = client.Close()
}
