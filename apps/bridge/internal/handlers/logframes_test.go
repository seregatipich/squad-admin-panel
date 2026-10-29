package handlers

import (
	"context"
	"encoding/json"
	"reflect"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/seregatipich/squad-admin-panel/apps/bridge/internal/rpc"
	"github.com/seregatipich/squad-admin-panel/apps/bridge/internal/runner"
	"github.com/seregatipich/squad-admin-panel/apps/bridge/internal/runner/runnertest"
)

// recordedFrames collects what a coalescer emits.
type recordedFrames struct {
	mu     sync.Mutex
	frames []string
}

func (r *recordedFrames) emit(text []byte) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.frames = append(r.frames, string(text))
}

func (r *recordedFrames) snapshot() []string {
	r.mu.Lock()
	defer r.mu.Unlock()
	return append([]string(nil), r.frames...)
}

func TestFrameCoalescer_MergesChunksIntoOneFrameOnTheDelayTimer(t *testing.T) {
	rec := &recordedFrames{}
	c := newFrameCoalescer(rec.emit)
	c.maxDelay = 20 * time.Millisecond
	for i := 0; i < 50; i++ {
		c.add([]byte("line\n"))
	}
	if got := rec.snapshot(); len(got) != 0 {
		t.Fatalf("frames sent before the delay: %d", len(got))
	}
	waitFor(t, func() bool { return len(rec.snapshot()) == 1 })
	if got := rec.snapshot()[0]; got != strings.Repeat("line\n", 50) {
		t.Fatalf("frame = %q", got)
	}
}

func TestFrameCoalescer_SendsAtOnceWhenTheSizeLimitIsReached(t *testing.T) {
	rec := &recordedFrames{}
	c := newFrameCoalescer(rec.emit)
	c.maxBytes = 10
	c.maxDelay = time.Hour
	c.add([]byte("12345"))
	c.add([]byte("67890"))
	if got := rec.snapshot(); len(got) != 1 || got[0] != "1234567890" {
		t.Fatalf("frames = %q, want one full frame", got)
	}
	c.add([]byte("abc"))
	if got := rec.snapshot(); len(got) != 1 {
		t.Fatalf("a short tail must wait for the timer, frames = %q", got)
	}
}

func TestFrameCoalescer_CloseFlushesBufferAndTailAndSilencesTheTimer(t *testing.T) {
	rec := &recordedFrames{}
	c := newFrameCoalescer(rec.emit)
	c.maxDelay = 10 * time.Millisecond
	c.add([]byte("abc"))
	c.close([]byte{0xe4})
	if got := rec.snapshot(); len(got) != 1 || got[0] != "abc\xe4" {
		t.Fatalf("close must flush buffer and tail together, frames = %q", got)
	}
	c.add([]byte("late"))
	time.Sleep(40 * time.Millisecond)
	if got := rec.snapshot(); len(got) != 1 {
		t.Fatalf("a frame was sent after close: %q", got)
	}
	c.close(nil)
}

func TestFrameCoalescer_IsSafeUnderConcurrentAddsAndKeepsEveryByte(t *testing.T) {
	rec := &recordedFrames{}
	c := newFrameCoalescer(rec.emit)
	c.maxBytes = 64
	c.maxDelay = time.Millisecond
	var wg sync.WaitGroup
	for g := 0; g < 8; g++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for i := 0; i < 200; i++ {
				c.add([]byte("x"))
			}
		}()
	}
	wg.Wait()
	c.close(nil)
	total := 0
	for _, f := range rec.snapshot() {
		total += len(f)
	}
	if total != 8*200 {
		t.Fatalf("bytes emitted = %d, want %d", total, 8*200)
	}
}

func waitFor(t *testing.T, cond func() bool) {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for !cond() {
		if time.Now().After(deadline) {
			t.Fatal("condition not met in time")
		}
		time.Sleep(2 * time.Millisecond)
	}
}

// A burst of small pipe reads used to become one frame each.
func TestContainerLogsFollow_CoalescesABurstIntoFewFrames(t *testing.T) {
	const reads = 400
	chunks := make([][]byte, reads)
	var want strings.Builder
	for i := range chunks {
		line := []byte("2026-10-11T10:00:00Z LogSquad: tick " + strings.Repeat("x", 40) + "\n")
		chunks[i] = line
		want.Write(line)
	}
	d := &Dispatcher{Docker: runner.NewDocker(&chunkedRunner{stdout: chunks})}
	params, _ := json.Marshal(map[string]any{"name": "squad-019dbaa5-1234-7abc-8def-0123456789ab"})
	var frames int
	var got strings.Builder
	resp := d.Handle(context.Background(),
		&rpc.Request{ID: "req-burst", Method: "container_logs_follow", Params: params},
		func(f rpc.StreamFrame) {
			frames++
			var text string
			if err := json.Unmarshal(f.Data, &text); err != nil {
				t.Errorf("frame data: %v", err)
			}
			got.WriteString(text)
		})
	if !resp.OK {
		t.Fatalf("expected success, got %+v", resp.Error)
	}
	if got.String() != want.String() {
		t.Fatalf("reassembled text differs (%d vs %d bytes)", got.Len(), want.Len())
	}
	if frames > 3 {
		t.Fatalf("%d reads produced %d frames, want a handful", reads, frames)
	}
}

// Buffered text must not wait for more output: a quiet container's last line
// reaches the client within the delay while the follow is still running.
func TestContainerLogsFollow_FlushesQuietOutputWithoutWaitingForEOF(t *testing.T) {
	seen := make(chan struct{})
	release := make(chan struct{})
	r := &holdingRunner{chunk: []byte("one line\n"), hold: release}
	d := &Dispatcher{Docker: runner.NewDocker(r)}
	params, _ := json.Marshal(map[string]any{"name": "squad-019dbaa5-1234-7abc-8def-0123456789ab"})
	done := make(chan rpc.Response, 1)
	go func() {
		done <- d.Handle(context.Background(),
			&rpc.Request{ID: "req-quiet", Method: "container_logs_follow", Params: params},
			func(f rpc.StreamFrame) {
				select {
				case <-seen:
				default:
					close(seen)
				}
			})
	}()
	select {
	case <-seen:
	case <-time.After(2 * time.Second):
		t.Fatal("the line was held back until the stream ended")
	}
	close(release)
	if resp := <-done; !resp.OK {
		t.Fatalf("expected success, got %+v", resp.Error)
	}
}

// holdingRunner delivers one stdout chunk and then keeps the follow open until
// released, like a container that went quiet.
type holdingRunner struct {
	runnertest.Fake
	chunk []byte
	hold  chan struct{}
}

func (r *holdingRunner) Stream(
	_ context.Context, _ string, _ []string, _ []string,
	onStdout, _ func([]byte),
) (int, error) {
	onStdout(r.chunk)
	<-r.hold
	return 0, nil
}

// drop_stderr: the bridge neither streams nor even subscribes to stderr.
func TestContainerLogsFollow_DropStderrSkipsThatPipe(t *testing.T) {
	r := &pipeProbeRunner{}
	d := &Dispatcher{Docker: runner.NewDocker(r)}
	params, _ := json.Marshal(map[string]any{
		"name":        "squad-019dbaa5-1234-7abc-8def-0123456789ab",
		"drop_stderr": true,
	})
	resp := d.Handle(context.Background(),
		&rpc.Request{ID: "req-drop", Method: "container_logs_follow", Params: params},
		func(rpc.StreamFrame) {})
	if !resp.OK {
		t.Fatalf("expected success, got %+v", resp.Error)
	}
	if !r.stdoutWired || r.stderrWired {
		t.Fatalf("stdoutWired=%v stderrWired=%v, want stdout only", r.stdoutWired, r.stderrWired)
	}

	r2 := &pipeProbeRunner{}
	d = &Dispatcher{Docker: runner.NewDocker(r2)}
	params, _ = json.Marshal(map[string]any{"name": "squad-019dbaa5-1234-7abc-8def-0123456789ab"})
	d.Handle(context.Background(),
		&rpc.Request{ID: "req-keep", Method: "container_logs_follow", Params: params},
		func(rpc.StreamFrame) {})
	if !r2.stderrWired {
		t.Fatal("without drop_stderr the stderr pipe must stay wired")
	}
}

type pipeProbeRunner struct {
	runnertest.Fake
	stdoutWired, stderrWired bool
}

func (r *pipeProbeRunner) Stream(
	_ context.Context, _ string, _ []string, _ []string,
	onStdout, onStderr func([]byte),
) (int, error) {
	r.stdoutWired = onStdout != nil
	r.stderrWired = onStderr != nil
	return 0, nil
}

// since is forwarded to `docker logs --since`; an invalid one fails the call
// before docker runs.
func TestContainerLogsFollow_ForwardsSince(t *testing.T) {
	const name = "squad-019dbaa5-1234-7abc-8def-0123456789ab"
	run := func(since string) (rpc.Response, []runnertest.FakeCall) {
		f := &runnertest.Fake{}
		d := &Dispatcher{Docker: runner.NewDocker(f)}
		params, _ := json.Marshal(map[string]any{"name": name, "tail": 50, "since": since})
		resp := d.Handle(context.Background(),
			&rpc.Request{ID: "req-since", Method: "container_logs_follow", Params: params},
			func(rpc.StreamFrame) {})
		return resp, f.Calls
	}

	t.Run("container_logs_follow forwards since", func(t *testing.T) {
		since := time.Now().Add(-time.Hour).UTC().Format(time.RFC3339Nano)
		resp, calls := run(since)
		if !resp.OK {
			t.Fatalf("expected success, got %+v", resp.Error)
		}
		want := []string{"logs", "--follow", "--timestamps", "--since", since, "--tail", "50", name}
		if len(calls) != 1 || !reflect.DeepEqual(calls[0].Args, want) {
			t.Fatalf("want argv %v, got %+v", want, calls)
		}
	})

	t.Run("container_logs_follow rejects an invalid since", func(t *testing.T) {
		resp, calls := run("yesterday")
		if resp.OK {
			t.Fatal("expected failure for an invalid since")
		}
		if len(calls) != 0 {
			t.Fatalf("docker must not run, got %+v", calls)
		}
	})
}
