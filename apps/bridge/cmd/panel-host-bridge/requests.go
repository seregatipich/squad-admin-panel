package main

import (
	"context"
	"sync"

	"github.com/seregatipich/squad-admin-panel/apps/bridge/internal/rpc"
)

// followMethod never ends on its own (it streams until the container stops),
// so it is exempt from maxConcurrentRequests and is cancelled as soon as a
// shutdown drain starts.
const followMethod = "container_logs_follow"

// maxConcurrentRequests caps the requests one connection may have running at
// once, follows excluded. Excess requests are rejected immediately rather
// than queued: a queue would block the read loop, and with it the cancel
// frames that could free a slot. A var so tests can lower it.
var maxConcurrentRequests = 256

// requestRegistry tracks the requests running on one connection so a cancel
// frame or a shutdown drain can cancel them individually. It is safe for
// concurrent use by the read loop and the handler goroutines.
type requestRegistry struct {
	mu      sync.Mutex
	byID    map[string]*trackedRequest
	limited int // running requests that count against maxConcurrentRequests
}

type trackedRequest struct {
	method string
	cancel context.CancelFunc
}

func newRequestRegistry() *requestRegistry {
	return &requestRegistry{byID: make(map[string]*trackedRequest)}
}

// start registers req and returns the context its handler must run under
// (a child of parent) and the function to call when the handler returns.
// ok is false when the connection is already at maxConcurrentRequests; the
// request is then not registered. When two running requests share an id, a
// cancel frame reaches only the most recent one.
func (r *requestRegistry) start(parent context.Context, req *rpc.Request) (ctx context.Context, finish func(), ok bool) {
	counted := req.Method != followMethod
	r.mu.Lock()
	defer r.mu.Unlock()
	if counted && r.limited >= maxConcurrentRequests {
		return nil, nil, false
	}
	ctx, cancel := context.WithCancel(parent)
	entry := &trackedRequest{method: req.Method, cancel: cancel}
	r.byID[req.ID] = entry
	if counted {
		r.limited++
	}
	finish = func() {
		r.mu.Lock()
		if r.byID[req.ID] == entry {
			delete(r.byID, req.ID)
		}
		if counted {
			r.limited--
		}
		r.mu.Unlock()
		cancel()
	}
	return ctx, finish, true
}

// cancel cancels the running request with the given id; an unknown id (the
// request already finished, or never existed) is ignored.
func (r *requestRegistry) cancel(id string) {
	r.mu.Lock()
	entry := r.byID[id]
	r.mu.Unlock()
	if entry != nil {
		entry.cancel()
	}
}

// cancelMethod cancels every running request of the given method.
func (r *requestRegistry) cancelMethod(method string) {
	r.mu.Lock()
	defer r.mu.Unlock()
	for _, entry := range r.byID {
		if entry.method == method {
			entry.cancel()
		}
	}
}
