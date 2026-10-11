// Package runnertest holds the in-memory runner.Runner used by the bridge's
// tests. It lives apart from package runner so no test double ships in the
// production code of the privileged daemon.
package runnertest

import (
	"context"
	"sync"
)

// FakeCall records a captured Run/Stream invocation for tests.
type FakeCall struct {
	Cmd  string
	Args []string
	Env  []string
}

// Fake is an in-memory runner.Runner for tests.
type Fake struct {
	mu     sync.Mutex
	Calls  []FakeCall
	Stdout []byte
	Stderr []byte
	Exit   int
	Err    error
	OnRun  func(FakeCall)
}

// Run implements Runner.
func (f *Fake) Run(_ context.Context, cmd string, args []string, env []string) ([]byte, []byte, int, error) {
	call := FakeCall{Cmd: cmd, Args: append([]string(nil), args...), Env: append([]string(nil), env...)}
	f.mu.Lock()
	f.Calls = append(f.Calls, call)
	f.mu.Unlock()
	if f.OnRun != nil {
		f.OnRun(call)
	}
	return f.Stdout, f.Stderr, f.Exit, f.Err
}

// Stream implements Runner.
func (f *Fake) Stream(_ context.Context, cmd string, args []string, env []string, onStdout, onStderr func([]byte)) (int, error) {
	call := FakeCall{Cmd: cmd, Args: append([]string(nil), args...), Env: append([]string(nil), env...)}
	f.mu.Lock()
	f.Calls = append(f.Calls, call)
	f.mu.Unlock()
	if onStdout != nil && len(f.Stdout) > 0 {
		onStdout(f.Stdout)
	}
	if onStderr != nil && len(f.Stderr) > 0 {
		onStderr(f.Stderr)
	}
	return f.Exit, f.Err
}
