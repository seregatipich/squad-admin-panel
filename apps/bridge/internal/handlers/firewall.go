package handlers

import (
	"context"

	"github.com/seregatipich/squad-admin-panel/apps/bridge/internal/rpc"
)

// --- firewall ---

type ufwParams struct {
	Action  string `json:"action"`
	Port    int    `json:"port"`
	Proto   string `json:"proto"`
	Comment string `json:"comment,omitempty"`
}

func (d *Dispatcher) ufwRule(ctx context.Context, req *rpc.Request) rpc.Response {
	p, bad := decodeParams[ufwParams](req)
	if bad != nil {
		return *bad
	}
	out, err := d.UFW.Rule(ctx, p.Action, p.Proto, p.Port, p.Comment)
	if err != nil {
		return failure(req.ID, err)
	}
	return success(req.ID, map[string]string{"output": out, "status": "done"})
}
