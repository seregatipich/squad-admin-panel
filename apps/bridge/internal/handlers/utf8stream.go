package handlers

import "unicode/utf8"

// utf8Carry re-assembles a byte stream that is read in arbitrary chunks into
// chunks that end on a UTF-8 character boundary. A multi-byte character split
// across two reads would otherwise be turned into U+FFFD by the string
// conversion each stream frame goes through.
//
// Only an incomplete trailing sequence (at most utf8.UTFMax-1 bytes) is held
// back, so invalid bytes pass through immediately and a stalled stream never
// buffers more than three bytes. A utf8Carry is not safe for concurrent use:
// give each pipe its own.
type utf8Carry struct {
	pending []byte
}

// push returns the part of pending+chunk that ends on a character boundary and
// keeps the incomplete trailing sequence for the next call. It returns nil
// when nothing is ready yet.
func (c *utf8Carry) push(chunk []byte) []byte {
	data := append(c.pending, chunk...)
	cut := len(data)
	for back := 1; back < utf8.UTFMax && back <= len(data); back++ {
		start := len(data) - back
		if !utf8.RuneStart(data[start]) {
			continue
		}
		if !utf8.FullRune(data[start:]) {
			cut = start
		}
		break
	}
	c.pending = append([]byte(nil), data[cut:]...)
	if cut == 0 {
		return nil
	}
	return data[:cut]
}

// flush returns the bytes still held back, which at end of stream can only be
// a truncated sequence, and clears the carry.
func (c *utf8Carry) flush() []byte {
	rest := c.pending
	c.pending = nil
	return rest
}
