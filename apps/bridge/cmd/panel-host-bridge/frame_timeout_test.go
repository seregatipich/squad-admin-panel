package main

import (
	"context"
	"encoding/binary"
	"testing"
	"time"
)

func shortenFrameReadTimeout(t *testing.T, d time.Duration) {
	t.Helper()
	prev := frameReadTimeout
	frameReadTimeout = d
	t.Cleanup(func() { frameReadTimeout = prev })
}

// A peer that declares a large frame and then stalls must not pin the
// 16 MiB payload buffer forever: the connection is closed once the rest of
// the frame fails to arrive in time.
func TestServeConn_StalledFrameClosesConnection(t *testing.T) {
	shortenFrameReadTimeout(t, 150*time.Millisecond)
	sc := startServeConn(t, context.Background(), nil, newGatedRunner())

	var header [4]byte
	binary.BigEndian.PutUint32(header[:], 1<<20)
	if _, err := sc.client.Write(header[:]); err != nil {
		t.Fatalf("write header: %v", err)
	}

	waitSignal(t, sc.done, "serveConn to give up on the stalled frame")
}

// An idle connection is legitimate (the API keeps one open between calls), so
// the frame deadline must not apply before a frame starts, and a request
// served after a long idle period must still be answered.
func TestServeConn_IdleConnectionIsNotClosed(t *testing.T) {
	shortenFrameReadTimeout(t, 100*time.Millisecond)
	fake := newGatedRunner()
	close(fake.release)
	sc := startServeConn(t, context.Background(), nil, fake)

	expectNoSignal(t, sc.done, 400*time.Millisecond, "idle connection being closed")

	sendRequest(t, sc.client, "stop-1", "container_stop")
	resp := readResponse(t, sc.client, 5*time.Second)
	if resp.ID != "stop-1" || !resp.OK {
		t.Fatalf("response = %+v, want stop-1 ok", resp)
	}
}

// A request in flight leaves the read side idle; its long run must not be
// mistaken for a stalled frame, and a drain must still end the read loop
// after the frame deadline was armed and cleared.
func TestServeConn_DrainStillWorksAfterFrameDeadline(t *testing.T) {
	shortenFrameReadTimeout(t, 100*time.Millisecond)
	fake := newGatedRunner()
	drain := make(chan struct{})
	sc := startServeConn(t, context.Background(), drain, fake)

	sendRequest(t, sc.client, "stop-1", "container_stop")
	waitSignal(t, fake.started, "container_stop to start")
	time.Sleep(300 * time.Millisecond)
	close(drain)
	expectNoSignal(t, sc.done, 100*time.Millisecond, "serveConn returning before the request finished")

	close(fake.release)
	resp := readResponse(t, sc.client, 5*time.Second)
	if resp.ID != "stop-1" || !resp.OK {
		t.Fatalf("response = %+v, want stop-1 ok", resp)
	}
	waitSignal(t, sc.done, "serveConn to return after the drain emptied")
}
