package handlers

import (
	"encoding/json"

	"github.com/seregatipich/squad-admin-panel/apps/bridge/internal/rpc"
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
