// Command panel-host-bridge serves privileged operations on behalf of
// the containerised panel over a unix domain socket. It runs as root (see
// deploy/panel-host-bridge.service) and uses systemd socket activation so
// systemd owns the socket: its path, ownership and inode stay stable across
// daemon restarts, and connections queue while the daemon is restarting.
package main

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"log/slog"
	"net"
	"os"
	"os/signal"
	"os/user"
	"strconv"
	"sync"
	"sync/atomic"
	"syscall"
	"time"

	"github.com/coreos/go-systemd/v22/activation"
	"github.com/coreos/go-systemd/v22/daemon"

	"github.com/seregatipich/squad-admin-panel/apps/bridge/internal/auth"
	"github.com/seregatipich/squad-admin-panel/apps/bridge/internal/handlers"
	"github.com/seregatipich/squad-admin-panel/apps/bridge/internal/metrics"
	"github.com/seregatipich/squad-admin-panel/apps/bridge/internal/rpc"
	"github.com/seregatipich/squad-admin-panel/apps/bridge/internal/runner"
	"github.com/seregatipich/squad-admin-panel/apps/bridge/internal/sysd"
)

// Version is baked in by the build.
var Version = "dev"

func main() {
	log := slog.New(slog.NewJSONHandler(os.Stderr, &slog.HandlerOptions{Level: slog.LevelInfo}))
	slog.SetDefault(log)
	handlers.Version = Version

	listeners, err := pickListeners()
	if err != nil {
		log.Error("listen", "err", err)
		os.Exit(1)
	}
	for _, listener := range listeners {
		log.Info("panel-host-bridge listening",
			"version", Version,
			"role", string(listener.role),
			"addr", listener.Addr().String(),
		)
	}

	if missing, err := capabilityDrift(); err != nil {
		log.Warn("cannot verify capabilities", "err", err)
	} else if len(missing) > 0 {
		log.Error("bridge lacks required capabilities: the running unit is older than this binary; run infrastructure/operations/install-host-bridge.sh to reinstall it and restart the service",
			"missing", missing)
	}

	_, _ = daemon.SdNotify(false, daemon.SdNotifyReady)

	disp := &handlers.Dispatcher{
		UFW:          &sysd.UFW{R: runner.Real{}},
		Docker:       runner.NewDocker(runner.Real{}),
		MetricsCache: metrics.NewMetricsCache(nil, nil, 200*time.Millisecond),
	}

	// Shutdown runs in two phases. The signal starts the drain: the listener
	// closes, connections stop reading new requests and log follows end, while
	// requests already running get up to shutdownDrainTimeout to finish. Then
	// hardStop cancels every handler context, and serve gives the handlers
	// shutdownHardStopGrace to unwind before returning, so the process exits
	// well inside systemd's TimeoutStopSec (90 s default) instead of waiting
	// forever for a long handler such as depot_update.
	drain := make(chan struct{})
	hardCtx, hardStop := context.WithCancel(context.Background())
	defer hardStop()

	if interval, enabled := watchdogInterval(); enabled {
		go watchdog(hardCtx, interval)
	}

	sigs := make(chan os.Signal, 1)
	signal.Notify(sigs, syscall.SIGTERM, syscall.SIGINT)
	go func() {
		sig := <-sigs
		handlers.DiagLog("bridge", "bridge.signal.sigterm", "info", "shutdown signal received", map[string]any{
			"signal":  sig.String(),
			"version": Version,
		})
		log.Info("shutdown signal received; draining in-flight requests",
			"signal", sig.String(), "drain_timeout", shutdownDrainTimeout.String())
		// Tell systemd right away that we are stopping, not only after every
		// connection has drained, so the unit reports "deactivating" while it
		// waits instead of looking healthy.
		_, _ = daemon.SdNotify(false, daemon.SdNotifyStopping)
		for _, listener := range listeners {
			_ = listener.Close()
		}
		close(drain)
		time.AfterFunc(shutdownDrainTimeout, hardStop)
	}()

	serveRoles(listeners, log, disp, drain, hardCtx, shutdownHardStopGrace)
}

// shutdownDrainTimeout bounds how long in-flight requests may keep running
// after SIGTERM before their contexts are cancelled.
const shutdownDrainTimeout = 20 * time.Second

// shutdownHardStopGrace bounds how long serve waits, after the hard stop,
// for handlers that do not return promptly on cancellation.
const shutdownHardStopGrace = 5 * time.Second

// roleListener is a listening socket and the consumer role it serves.
type roleListener struct {
	net.Listener
	role handlers.Role
}

// serve serves listener as the api socket; see serveRoles.
func serve(listener net.Listener, log *slog.Logger, disp *handlers.Dispatcher, drain <-chan struct{}, hardCtx context.Context, hardStopGrace time.Duration) {
	serveRoles([]roleListener{{Listener: listener, role: handlers.RoleAPI}}, log, disp, drain, hardCtx, hardStopGrace)
}

// serveRoles accepts connections on every listener until all of them are
// closed and serves each connection with serveRoleConn(hardCtx, drain, ...)
// for the role of the listener it arrived on. It then waits for the
// connections to finish: without limit until hardCtx is cancelled, and for at
// most hardStopGrace after that, so a handler that ignores cancellation
// cannot keep the process alive. Goroutines still running when it returns die
// with the process.
func serveRoles(listeners []roleListener, log *slog.Logger, disp *handlers.Dispatcher, drain <-chan struct{}, hardCtx context.Context, hardStopGrace time.Duration) {
	var conns, accepting sync.WaitGroup
	for _, listener := range listeners {
		accepting.Add(1)
		go func() {
			defer accepting.Done()
			for {
				conn, err := listener.Accept()
				if err != nil {
					if errors.Is(err, net.ErrClosed) {
						return
					}
					log.Warn("accept", "err", err, "role", string(listener.role))
					continue
				}
				unix, ok := conn.(*net.UnixConn)
				if !ok {
					log.Warn("unexpected conn type", "type", fmt.Sprintf("%T", conn))
					_ = conn.Close()
					continue
				}
				conns.Add(1)
				go func() {
					defer conns.Done()
					serveRoleConn(hardCtx, drain, log, unix, disp, listener.role)
				}()
			}
		}()
	}
	accepting.Wait()

	finished := make(chan struct{})
	go func() {
		conns.Wait()
		close(finished)
	}()
	select {
	case <-finished:
		return
	case <-hardCtx.Done():
	}
	select {
	case <-finished:
	case <-time.After(hardStopGrace):
		log.Warn("handlers still running after the hard stop; exiting without them", "grace", hardStopGrace.String())
	}
}

// listenersWithNames returns the sockets systemd passed, keyed by their
// FileDescriptorName. A variable so tests can hand pickListeners named
// sockets without systemd.
var listenersWithNames = activation.ListenersWithNames

// pickListeners returns the sockets systemd passed, each tagged with the role
// its FileDescriptorName names, or, without socket activation, the
// development fallback socket as the only listener, with role api. It fails
// when systemd passes a socket whose name is not a role, so a misnamed unit
// stops the bridge instead of serving with a guessed set of methods.
func pickListeners() ([]roleListener, error) {
	named, err := listenersWithNames()
	if err != nil {
		return nil, fmt.Errorf("systemd activation: %w", err)
	}
	if len(named) > 0 {
		var tagged []roleListener
		for name, listeners := range named {
			role, ok := handlers.ParseRole(name)
			if !ok {
				return nil, fmt.Errorf("systemd passed socket %q, which names no bridge role (known: %v)", name, handlers.Roles())
			}
			for _, listener := range listeners {
				tagged = append(tagged, roleListener{Listener: listener, role: role})
			}
		}
		return tagged, nil
	}
	// Fallback for local development, when no .socket unit handed us a
	// listener. Production always runs socket-activated.
	sock := os.Getenv("PANEL_BRIDGE_SOCK")
	if sock == "" {
		sock = "/run/panel-host-bridge/bridge.sock"
	}
	slog.Warn("no systemd socket activation; using development socket fallback", "sock", sock)
	if err := removeStaleSocket(sock); err != nil {
		return nil, err
	}
	// Create the socket 0660 directly (umask 0117 on the default 0777) so it
	// is never reachable by other users, not even before a chmod could run.
	// The umask is process-wide, which is safe here: this runs once at
	// startup before any other goroutine creates files.
	prevUmask := syscall.Umask(0o117)
	l, err := net.Listen("unix", sock)
	syscall.Umask(prevUmask)
	if err != nil {
		return nil, fmt.Errorf("listen %q: %w", sock, err)
	}
	// Best effort, mirroring the production .socket unit: a non-root
	// developer usually cannot chgrp to the panel group.
	if g, err := user.LookupGroup(auth.PeerGroup); err == nil {
		if gid, err := strconv.Atoi(g.Gid); err == nil {
			_ = os.Chown(sock, -1, gid)
		}
	}
	return []roleListener{{Listener: l, role: handlers.RoleAPI}}, nil
}

// removeStaleSocket clears a socket file left behind by a previous bridge
// process so the development fallback can listen again. It refuses to touch
// a path that is not a socket, or a socket that another listener is still
// serving (a successful probe dial), instead of silently stealing it.
func removeStaleSocket(sock string) error {
	st, err := os.Lstat(sock)
	if errors.Is(err, fs.ErrNotExist) {
		return nil
	}
	if err != nil {
		return fmt.Errorf("stat %q: %w", sock, err)
	}
	if st.Mode().Type() != fs.ModeSocket {
		return fmt.Errorf("%q exists and is not a socket", sock)
	}
	if conn, err := net.DialTimeout("unix", sock, time.Second); err == nil {
		_ = conn.Close()
		return fmt.Errorf("socket %q is already served by another listener", sock)
	}
	if err := os.Remove(sock); err != nil && !errors.Is(err, fs.ErrNotExist) {
		return fmt.Errorf("remove stale socket %q: %w", sock, err)
	}
	return nil
}

// watchdogInterval reports how often to ping the systemd watchdog: half of
// the WatchdogSec= systemd advertises through WATCHDOG_USEC/WATCHDOG_PID, the
// margin sd_watchdog_enabled(3) recommends. enabled is false when systemd
// did not request watchdog pings for this process.
func watchdogInterval() (interval time.Duration, enabled bool) {
	timeout, err := daemon.SdWatchdogEnabled(false)
	if err != nil || timeout <= 0 {
		return 0, false
	}
	return timeout / 2, true
}

// watchdog pings the systemd watchdog every interval until ctx is cancelled.
func watchdog(ctx context.Context, interval time.Duration) {
	ticker := time.NewTicker(interval)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			_, _ = daemon.SdNotify(false, daemon.SdNotifyWatchdog)
		}
	}
}

// frameReadTimeout bounds how long the rest of a frame may take to arrive once
// its first byte has been read. ReadFrame allocates the declared payload
// (up to rpc.MaxFrame) before reading it, so without the bound a peer that
// declares a large frame and then stalls would pin that buffer indefinitely.
// An idle connection is deliberately not limited: the API keeps one
// long-lived connection, and a long-running RPC leaves the read side idle for
// as long as it runs. A var so tests can shorten it.
var frameReadTimeout = 30 * time.Second

// errFrameReadTimeout reports that a frame stopped arriving mid-way.
var errFrameReadTimeout = errors.New("timed out reading the rest of a frame")

// readRequestFrame waits without a deadline for the next frame to start and
// then requires all of it within frameReadTimeout. It must not clobber the
// expired deadline a shutdown drain sets to stop the read loop, so it
// re-applies that deadline whenever draining is set.
func readRequestFrame(conn net.Conn, reader *bufio.Reader, draining *atomic.Bool) ([]byte, error) {
	if _, err := reader.Peek(1); err != nil {
		return nil, err
	}
	_ = conn.SetReadDeadline(time.Now().Add(frameReadTimeout))
	payload, err := rpc.ReadFrame(reader)
	_ = conn.SetReadDeadline(time.Time{})
	if draining.Load() {
		_ = conn.SetReadDeadline(time.Now())
	}
	if errors.Is(err, os.ErrDeadlineExceeded) && !draining.Load() {
		return nil, errFrameReadTimeout
	}
	return payload, err
}

// serveConn serves conn as a connection of the api socket; see serveRoleConn.
func serveConn(ctx context.Context, drain <-chan struct{}, log *slog.Logger, conn *net.UnixConn, disp *handlers.Dispatcher) {
	serveRoleConn(ctx, drain, log, conn, disp, handlers.RoleAPI)
}

// serveRoleConn authenticates one client connection via SO_PEERCRED and then
// dispatches its requests until the client disconnects or ctx is cancelled.
// role is the role of the socket the connection arrived on: a request for a
// method outside it is answered forbidden without reaching a handler (see
// handlers.Authorize).
// A panic while serving one connection is recovered and logged so it cannot
// take down the root daemon and every other in-flight operation with it.
//
// ctx is the hard stop: cancelling it cancels every handler and closes the
// connection. Closing drain starts a graceful stop instead: no new request is
// read, container_logs_follow handlers are cancelled at once (they never end
// on their own), and the other in-flight requests run to completion (or
// until ctx is cancelled) and still get their responses before the
// connection closes. A nil drain never fires.
func serveRoleConn(ctx context.Context, drain <-chan struct{}, log *slog.Logger, conn *net.UnixConn, disp *handlers.Dispatcher, role handlers.Role) {
	defer conn.Close()
	defer func() {
		if r := recover(); r != nil {
			log.Error("serveConn panic recovered", "panic", r)
		}
	}()

	// On shutdown (SIGTERM → ctx.Done()) close the conn so the blocking
	// ReadFrame returns net.ErrClosed and serveConn unwinds. Without this
	// the bridge sits in `deactivating` for the full TimeoutStopSec because
	// the api keeps the connection open across restarts.
	closerDone := make(chan struct{})
	go func() {
		select {
		case <-ctx.Done():
			_ = conn.Close()
		case <-closerDone:
		}
	}()
	defer close(closerDone)

	peer, err := auth.ResolvePeer(conn)
	if err != nil {
		log.Warn("rejected untrusted peer",
			"err", err, "uid", peer.UID, "user", peer.User, "pid", peer.PID)
		handlers.DiagLog("bridge", "bridge.client.disconnected", "warn", "peer rejected — not in panel group", map[string]any{
			"reason": "untrusted_peer",
			"uid":    peer.UID,
			"pid":    peer.PID,
			"user":   peer.User,
			"err":    err.Error(),
		})
		writeError(conn, "", rpc.CodeForbidden, "caller is not in the 'panel' group")
		return
	}
	log.Info("peer connected", "uid", peer.UID, "pid", peer.PID, "user", peer.User)
	handlers.DiagLog("bridge", "bridge.client.connected", "info", "panel peer connected", map[string]any{
		"uid":  peer.UID,
		"pid":  peer.PID,
		"user": peer.User,
	})
	disconnectReason := "eof"
	defer func() {
		handlers.DiagLog("bridge", "bridge.client.disconnected", "info", "panel peer disconnected", map[string]any{
			"reason": disconnectReason,
			"uid":    peer.UID,
			"pid":    peer.PID,
			"user":   peer.User,
		})
	}()

	// connCtx scopes every request on this connection. It is cancelled when
	// the client goes away (EOF / read error) or a response can no longer be
	// written, so streaming handlers (container_logs_follow, file_read_stream)
	// stop and their child processes are killed instead of running until the
	// container stops. The API cancels a follow by ending its dedicated
	// connection, so this is the only cancellation signal it has.
	connCtx, connCancel := context.WithCancel(ctx)

	// Every frame on this connection goes through writeMu so concurrent
	// handlers never interleave their output.
	var writeMu sync.Mutex
	writeFrame := func(payload []byte) {
		writeMu.Lock()
		defer writeMu.Unlock()
		if err := rpc.WriteFrame(conn, payload); err != nil {
			log.Warn("write frame failed; closing connection", "err", err, "pid", peer.PID)
			connCancel()
		}
	}
	writeResp := func(resp rpc.Response) {
		payload, err := encodeResponse(resp, rpc.MaxFrame)
		if err != nil {
			log.Warn("response replaced by an error response", "id", resp.ID, "err", err)
		}
		writeFrame(payload)
	}
	writeStream := func(sf rpc.StreamFrame) {
		payload, err := json.Marshal(sf)
		if err == nil && len(payload) > rpc.MaxFrame {
			err = rpc.ErrFrameTooLarge
		}
		if err != nil {
			// A dropped frame would silently corrupt the stream, so end the
			// connection; the caller sees the disconnect instead of a gap.
			log.Warn("stream frame not sendable; closing connection", "id", sf.ID, "err", err)
			connCancel()
			return
		}
		writeFrame(payload)
	}

	// A drain stops the read loop through an expired read deadline, which
	// leaves the connection open for the responses still to come.
	requests := newRequestRegistry()
	var draining atomic.Bool
	go func() {
		select {
		case <-drain:
		case <-closerDone:
			return
		}
		draining.Store(true)
		_ = conn.SetReadDeadline(time.Now())
		requests.cancelMethod(followMethod)
	}()

	// Each request runs in its own goroutine so a long-running streaming
	// method (container_logs_follow, depot_update) cannot block other
	// requests that arrive on the same connection while it streams. writeMu
	// keeps the wire output frame-aligned when multiple calls interleave.
	// When the client goes away, in-flight handlers are cancelled before
	// serveConn waits for them; when a drain ended the loop they are left to
	// finish, bounded by ctx.
	reader := bufio.NewReader(conn)
	var inflight sync.WaitGroup
	drained := false
	defer func() {
		if !drained {
			connCancel()
		}
		inflight.Wait()
		connCancel()
	}()
	for {
		payload, err := readRequestFrame(conn, reader, &draining)
		if err != nil {
			if errors.Is(err, errFrameReadTimeout) {
				log.Warn("peer stalled mid-frame; closing connection", "pid", peer.PID)
				disconnectReason = "frame_read_timeout"
				return
			}
			if errors.Is(err, os.ErrDeadlineExceeded) && draining.Load() {
				disconnectReason = "shutdown"
				drained = true
				return
			}
			if errors.Is(err, io.EOF) {
				disconnectReason = "eof"
				return
			}
			if errors.Is(err, net.ErrClosed) {
				disconnectReason = "shutdown"
				return
			}
			log.Warn("read frame", "err", err)
			disconnectReason = "read_frame_error"
			return
		}
		var req rpc.Request
		if err := json.Unmarshal(payload, &req); err != nil {
			writeResp(rpc.NewErrorResponse("", rpc.CodeInvalidArgs, "invalid JSON: "+err.Error()))
			continue
		}
		if req.Cancel != "" {
			requests.cancel(req.Cancel)
			continue
		}
		if draining.Load() {
			// Already buffered when the drain began: refuse rather than start
			// work the hard stop may cut short.
			writeResp(rpc.NewErrorResponse(req.ID, rpc.CodeRuntimeError, "bridge is shutting down"))
			continue
		}
		if denied, ok := handlers.Authorize(log, peer, role, &req); !ok {
			writeResp(denied)
			continue
		}
		reqCtx, finish, ok := requests.start(connCtx, &req)
		if !ok {
			writeResp(rpc.NewErrorResponse(req.ID, rpc.CodeRuntimeError,
				fmt.Sprintf("bridge busy: %d requests already running on this connection", maxConcurrentRequests)))
			continue
		}
		if req.Method == followMethod && draining.Load() {
			// The drain's cancelMethod may have run before this follow was
			// registered; it must not survive until the hard stop.
			requests.cancel(req.ID)
		}
		inflight.Add(1)
		go func(req rpc.Request) {
			defer inflight.Done()
			// finish frees the concurrency slot before the response is
			// written: a client that sends its next request on receiving
			// this response must not be refused as busy.
			resp := func() rpc.Response {
				defer finish()
				return handlers.Audited(log, peer, role, &req, func() rpc.Response {
					return disp.Handle(reqCtx, &req, writeStream)
				})
			}()
			writeResp(resp)
		}(req)
	}
}

// encodeResponse marshals resp for the wire. When resp cannot be encoded, or
// its encoding exceeds limit (rpc.MaxFrame in production), it returns a
// compact error Response for the same id instead, together with the reason, so
// the caller always gets an answer rather than waiting for its RPC timeout.
func encodeResponse(resp rpc.Response, limit int) ([]byte, error) {
	payload, err := json.Marshal(resp)
	if err != nil {
		fallback, _ := json.Marshal(rpc.NewErrorResponse(resp.ID, rpc.CodeInternal, "encode response: "+err.Error()))
		return fallback, fmt.Errorf("encode response: %w", err)
	}
	if len(payload) > limit {
		msg := fmt.Sprintf("response of %d bytes exceeds the %d-byte frame limit", len(payload), limit)
		fallback, _ := json.Marshal(rpc.NewErrorResponse(resp.ID, rpc.CodeRuntimeError, msg))
		return fallback, fmt.Errorf("%w: %s", rpc.ErrFrameTooLarge, msg)
	}
	return payload, nil
}

// writeError writes a single error Response frame. It is only safe before
// any request goroutine of the connection has started (no writeMu).
func writeError(w io.Writer, id, code, msg string) {
	payload, _ := json.Marshal(rpc.NewErrorResponse(id, code, msg))
	_ = rpc.WriteFrame(w, payload)
}
