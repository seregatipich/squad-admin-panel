package handlers

import (
	"context"
	"encoding/json"
	"strings"
	"testing"

	"github.com/seregatipich/squad-admin-panel/apps/bridge/internal/rpc"
	"github.com/seregatipich/squad-admin-panel/apps/bridge/internal/runner/runnertest"
	"github.com/seregatipich/squad-admin-panel/apps/bridge/internal/sysd"
)

func callUfwRule(t *testing.T, fake *runnertest.Fake, params map[string]any) rpc.Response {
	t.Helper()
	body, err := json.Marshal(params)
	if err != nil {
		t.Fatal(err)
	}
	d := &Dispatcher{UFW: &sysd.UFW{R: fake}}
	return d.Handle(context.Background(), &rpc.Request{ID: "req-ufw", Method: "ufw_rule", Params: body}, func(rpc.StreamFrame) {})
}

// Acceptance criterion of #262: `from` reaches ufw as a source-restricted rule.
func TestUfwRule_FromRestrictsTheRule(t *testing.T) {
	fake := &runnertest.Fake{Stdout: []byte("Rule added")}
	resp := callUfwRule(t, fake, map[string]any{
		"action": "add", "proto": "tcp", "port": 21114, "comment": "squad-rcon-0a1b2c3d", "from": "172.18.0.0/16",
	})
	if !resp.OK {
		t.Fatalf("expected success, got %+v", resp.Error)
	}
	want := "allow from 172.18.0.0/16 to any port 21114 proto tcp comment squad-rcon-0a1b2c3d"
	if got := strings.Join(fake.Calls[0].Args, " "); got != want {
		t.Fatalf("ufw args=%q want %q", got, want)
	}
}

// #262: applying the restriction through the RPC also closes the rule older
// installs left open to everyone.
func TestUfwRule_FromAlsoRemovesTheUnrestrictedRule(t *testing.T) {
	fake := &runnertest.Fake{Stdout: []byte("done")}
	resp := callUfwRule(t, fake, map[string]any{
		"action": "add", "proto": "tcp", "port": 21114, "comment": "squad-rcon-0a1b2c3d", "from": "172.18.0.0/16",
	})
	if !resp.OK {
		t.Fatalf("expected success, got %+v", resp.Error)
	}
	if len(fake.Calls) != 2 {
		t.Fatalf("ufw calls=%d want 2 (restricted add, unrestricted delete)", len(fake.Calls))
	}
	if got := strings.Join(fake.Calls[1].Args, " "); got != "delete allow 21114/tcp comment squad-rcon-0a1b2c3d" {
		t.Fatalf("second ufw call=%q", got)
	}
}

func TestUfwRule_WithoutFromStaysUnrestricted(t *testing.T) {
	fake := &runnertest.Fake{Stdout: []byte("Rule added")}
	resp := callUfwRule(t, fake, map[string]any{"action": "add", "proto": "udp", "port": 7787})
	if !resp.OK {
		t.Fatalf("expected success, got %+v", resp.Error)
	}
	if got := strings.Join(fake.Calls[0].Args, " "); got != "allow 7787/udp" {
		t.Fatalf("ufw args=%q", got)
	}
}

func TestUfwRule_FromThatOpensTheInternetIsForbidden(t *testing.T) {
	for _, from := range []string{"any", "0.0.0.0/0", "::/0", ""} {
		fake := &runnertest.Fake{}
		resp := callUfwRule(t, fake, map[string]any{"action": "add", "proto": "tcp", "port": 21114, "from": from})
		if resp.OK || resp.Error == nil || resp.Error.Code != rpc.CodeForbidden {
			t.Errorf("from %q: expected CodeForbidden, got %+v", from, resp)
		}
		if len(fake.Calls) != 0 {
			t.Errorf("from %q: ufw was invoked", from)
		}
	}
}
