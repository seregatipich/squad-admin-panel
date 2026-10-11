package handlers

import (
	"sync"
	"time"
)

const (
	// logFrameMaxBytes is the buffered text that forces a log frame out at
	// once. With the 8 KiB pipe reads of the runner the largest frame is
	// logFrameMaxBytes plus one read, far below rpc.MaxFrame.
	logFrameMaxBytes = 64 << 10
	// logFrameMaxDelay is how long a log line may wait in the buffer for
	// company before its frame is sent anyway; it bounds the added latency of
	// the live tail.
	logFrameMaxDelay = 50 * time.Millisecond
)

// frameCoalescer merges the text chunks of one pipe into fewer stream frames.
// Every frame costs the bridge a JSON encoding and a socket write and the
// client a JSON parse, and `docker logs --follow` delivers a busy server's
// output in 8 KiB reads; buffering until logFrameMaxBytes or logFrameMaxDelay
// turns a burst into one frame. Chunks are only concatenated, so the text the
// client reassembles is unchanged.
//
// Frames of the two pipes of one process are coalesced independently, so
// stdout text may now reach the client up to logFrameMaxDelay before or after
// stderr text that was written earlier. Nothing orders the two streams across
// a pipe boundary to begin with.
//
// A frameCoalescer is safe for concurrent use; emit is called with its lock
// held, from the caller's goroutine or the delay timer's.
type frameCoalescer struct {
	mu       sync.Mutex
	buf      []byte
	timer    *time.Timer
	closed   bool
	maxBytes int
	maxDelay time.Duration
	emit     func(text []byte)
}

func newFrameCoalescer(emit func(text []byte)) *frameCoalescer {
	return &frameCoalescer{maxBytes: logFrameMaxBytes, maxDelay: logFrameMaxDelay, emit: emit}
}

// add buffers text, sending the buffer as one frame when it has reached the
// size limit and otherwise arming the delay timer.
func (c *frameCoalescer) add(text []byte) {
	if len(text) == 0 {
		return
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.closed {
		return
	}
	c.buf = append(c.buf, text...)
	if len(c.buf) >= c.maxBytes {
		c.flushLocked()
		return
	}
	if c.timer == nil {
		c.timer = time.AfterFunc(c.maxDelay, c.flushOnTimer)
	}
}

func (c *frameCoalescer) flushOnTimer() {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.timer = nil
	c.flushLocked()
}

// flushLocked sends the buffered text, if any, and disarms the timer.
func (c *frameCoalescer) flushLocked() {
	if c.timer != nil {
		c.timer.Stop()
		c.timer = nil
	}
	if len(c.buf) == 0 {
		return
	}
	c.emit(c.buf)
	c.buf = c.buf[:0]
}

// close sends what is buffered plus tail (the bytes a utf8Carry still held at
// end of stream) and turns later add calls into no-ops, so a timer that fires
// after the response was written cannot send a frame behind it.
func (c *frameCoalescer) close(tail []byte) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.closed {
		return
	}
	c.buf = append(c.buf, tail...)
	c.flushLocked()
	c.closed = true
}
