package handlers

import (
	"encoding/json"
	"errors"

	"github.com/seregatipich/squad-admin-panel/apps/bridge/internal/rpc"
	"github.com/seregatipich/squad-admin-panel/apps/bridge/internal/validate"
)

// decodeParams unmarshals the request params into P. On malformed params it
// returns an invalid_args response the handler returns as is.
func decodeParams[P any](req *rpc.Request) (P, *rpc.Response) {
	var p P
	if err := json.Unmarshal(req.Params, &p); err != nil {
		resp := rpc.NewErrorResponse(req.ID, rpc.CodeInvalidArgs, err.Error())
		return p, &resp
	}
	return p, nil
}

// textFrame builds a stream frame whose data is text as a JSON string.
func textFrame(id, stream, text string) rpc.StreamFrame {
	// Encoding a string cannot fail: invalid UTF-8 becomes U+FFFD.
	raw, _ := json.Marshal(text)
	return rpc.StreamFrame{ID: id, Stream: stream, Data: raw}
}

// textStream returns a constructor of per-stream chunk callbacks for the
// streaming methods: each chunk the process writes becomes one stream frame.
func textStream(id string, onStream func(rpc.StreamFrame)) func(stream string) func([]byte) {
	return func(stream string) func([]byte) {
		return func(chunk []byte) { onStream(textFrame(id, stream, string(chunk))) }
	}
}

// failure turns a runner or policy error into an error response: a rejection
// by a validate.* allowlist is forbidden, everything else a runtime error.
func failure(id string, err error) rpc.Response {
	code := rpc.CodeRuntimeError
	if isForbidden(err) {
		code = rpc.CodeForbidden
	}
	return rpc.NewErrorResponse(id, code, err.Error())
}

// success encodes result as the response body. A result that cannot be
// encoded is a bridge bug and surfaces as an internal error instead of an
// empty success.
func success(id string, result any) rpc.Response {
	body, err := json.Marshal(result)
	if err != nil {
		return rpc.NewErrorResponse(id, rpc.CodeInternal, "encode result: "+err.Error())
	}
	return rpc.NewSuccessResponse(id, body)
}

// isForbidden reports whether err is a rejection by a validate.* allowlist.
func isForbidden(err error) bool {
	return errors.Is(err, validate.ErrForbidden)
}
