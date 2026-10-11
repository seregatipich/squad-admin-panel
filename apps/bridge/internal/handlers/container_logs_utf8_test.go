package handlers

import (
	"context"
	"encoding/json"
	"strings"
	"testing"
	"time"

	"github.com/seregatipich/squad-admin-panel/apps/bridge/internal/rpc"
	"github.com/seregatipich/squad-admin-panel/apps/bridge/internal/runner"
	"github.com/seregatipich/squad-admin-panel/apps/bridge/internal/runner/runnertest"
)

// chunkedRunner replays fixed stdout/stderr chunks through Stream, the way the
// real runner delivers 8 KiB pipe reads.
type chunkedRunner struct {
	runnertest.Fake
	stdout [][]byte
	stderr [][]byte
}

func (r *chunkedRunner) Stream(
	_ context.Context, _ string, _ []string, _ []string,
	onStdout, onStderr func([]byte),
) (int, error) {
	for _, c := range r.stdout {
		onStdout(c)
	}
	for _, c := range r.stderr {
		onStderr(c)
	}
	return 0, nil
}

// collectLogs runs container_logs_follow over the given chunks and returns the
// text the client receives per stream.
func collectLogs(t *testing.T, stdout, stderr [][]byte) (string, string) {
	t.Helper()
	d := &Dispatcher{Docker: runner.NewDocker(&chunkedRunner{stdout: stdout, stderr: stderr})}
	params, _ := json.Marshal(map[string]any{"name": "squad-019dbaa5-1234-7abc-8def-0123456789ab"})
	req := &rpc.Request{ID: "req-logs-utf8", Method: "container_logs_follow", Params: params}

	var out, errOut strings.Builder
	done := make(chan rpc.Response, 1)
	go func() {
		done <- d.Handle(context.Background(), req, func(f rpc.StreamFrame) {
			var text string
			if err := json.Unmarshal(f.Data, &text); err != nil {
				t.Errorf("frame data is not a JSON string: %v", err)
			}
			if f.Stream == "stderr" {
				errOut.WriteString(text)
				return
			}
			out.WriteString(text)
		})
	}()
	select {
	case resp := <-done:
		if !resp.OK {
			t.Fatalf("expected success, got %+v", resp.Error)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("container_logs_follow did not finish")
	}
	return out.String(), errOut.String()
}

// A Cyrillic player name cut in the middle of a character by the pipe read
// boundary must arrive intact instead of as U+FFFD.
func TestContainerLogsFollow_KeepsSplitMultibyteCharacters(t *testing.T) {
	line := []byte("2026-10-11T10:00:00Z Игрок Ёжик подключился 😀\n")
	for split := 1; split < len(line); split++ {
		stdout, _ := collectLogs(t, [][]byte{line[:split], line[split:]}, nil)
		if stdout != string(line) {
			t.Fatalf("split at %d: got %q, want %q", split, stdout, line)
		}
	}
}

// Every byte on its own is the worst case for the carry buffer.
func TestContainerLogsFollow_ByteAtATime(t *testing.T) {
	line := []byte("Привет, 世界 😀\n")
	chunks := make([][]byte, len(line))
	for i := range line {
		chunks[i] = line[i : i+1]
	}
	stdout, stderr := collectLogs(t, chunks, chunks)
	if stdout != string(line) || stderr != string(line) {
		t.Fatalf("got stdout %q stderr %q, want %q on both", stdout, stderr, line)
	}
}

// Invalid bytes are emitted (as U+FFFD, like any string conversion) and never
// stall the stream or swallow the text that follows them.
func TestContainerLogsFollow_InvalidBytesDoNotStallOrDropData(t *testing.T) {
	stdout, _ := collectLogs(t, [][]byte{{'a', 0xff, 'b'}, {0xc3}, {'c', '\n'}}, nil)
	if want := "a�b�c\n"; stdout != want {
		t.Fatalf("got %q, want %q", stdout, want)
	}
}

// A sequence truncated by the end of the stream is flushed, not lost.
func TestContainerLogsFollow_FlushesTruncatedTailAtEOF(t *testing.T) {
	stdout, stderr := collectLogs(t, [][]byte{[]byte("ok "), {0xd0}}, [][]byte{{0xe4, 0xb8}})
	if want := "ok �"; stdout != want {
		t.Fatalf("stdout: got %q, want %q", stdout, want)
	}
	if want := "��"; stderr != want {
		t.Fatalf("stderr: got %q, want %q", stderr, want)
	}
}

func TestUtf8Carry_HoldsAtMostThreeBytes(t *testing.T) {
	var c utf8Carry
	if got := c.push([]byte{0xf0, 0x9f, 0x98}); got != nil {
		t.Fatalf("incomplete rune must be held back, got %q", got)
	}
	if len(c.pending) != 3 {
		t.Fatalf("pending = %d bytes, want 3", len(c.pending))
	}
	if got := string(c.push([]byte{0x80})); got != "😀" {
		t.Fatalf("got %q, want the completed rune", got)
	}
	if len(c.pending) != 0 {
		t.Fatalf("pending = %d bytes after a complete rune", len(c.pending))
	}
}
