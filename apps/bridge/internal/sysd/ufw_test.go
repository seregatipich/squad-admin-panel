package sysd

import (
	"context"
	"errors"
	"strings"
	"testing"

	"github.com/seregatipich/squad-admin-panel/apps/bridge/internal/runner/runnertest"
	"github.com/seregatipich/squad-admin-panel/apps/bridge/internal/validate"
)

func TestUFWRuleAdd(t *testing.T) {
	fake := &runnertest.Fake{Stdout: []byte("Rule added")}
	u := &UFW{R: fake}
	out, err := u.Rule(context.Background(), "add", "udp", 7787, "squad-game")
	if err != nil {
		t.Fatalf("Rule: %v", err)
	}
	if !strings.Contains(out, "Rule added") {
		t.Fatalf("out=%q", out)
	}
	if len(fake.Calls) != 1 {
		t.Fatalf("calls=%d want 1", len(fake.Calls))
	}
	call := fake.Calls[0]
	if call.Cmd != "ufw" {
		t.Fatalf("cmd=%q want ufw", call.Cmd)
	}
	expected := []string{"allow", "7787/udp", "comment", "squad-game"}
	if len(call.Args) != len(expected) {
		t.Fatalf("args=%v want %v", call.Args, expected)
	}
	for i, want := range expected {
		if call.Args[i] != want {
			t.Fatalf("args[%d]=%q want %q", i, call.Args[i], want)
		}
	}
}

func TestUFWRuleRemove(t *testing.T) {
	fake := &runnertest.Fake{Stdout: []byte("Rule deleted")}
	u := &UFW{R: fake}
	out, err := u.Rule(context.Background(), "remove", "tcp", 21114, "")
	if err != nil {
		t.Fatalf("Rule: %v", err)
	}
	if !strings.Contains(out, "Rule deleted") {
		t.Fatalf("out=%q", out)
	}
	call := fake.Calls[0]
	expected := []string{"delete", "allow", "21114/tcp"}
	if len(call.Args) != len(expected) {
		t.Fatalf("args=%v want %v", call.Args, expected)
	}
}

// A retried remove (the first reply was lost) finds the rule already deleted;
// ufw says so on stdout and, on some versions, exits non-zero.
func TestUFWRuleRemoveMissingRuleIsIdempotent(t *testing.T) {
	for _, exit := range []int{0, 1} {
		fake := &runnertest.Fake{
			Stdout: []byte("Could not delete non-existent rule\nCould not delete non-existent rule (v6)\n"),
			Exit:   exit,
		}
		u := &UFW{R: fake}
		out, err := u.Rule(context.Background(), "remove", "udp", 7787, "squad-game")
		if err != nil {
			t.Fatalf("exit %d: removing a missing rule must succeed, got %v", exit, err)
		}
		if !strings.Contains(out, "non-existent rule") {
			t.Fatalf("exit %d: out=%q", exit, out)
		}
	}
}

func TestUFWRuleAddMissingRuleMessageStillFails(t *testing.T) {
	fake := &runnertest.Fake{Stderr: []byte("Could not delete non-existent rule"), Exit: 1}
	u := &UFW{R: fake}
	if _, err := u.Rule(context.Background(), "add", "udp", 7787, ""); err == nil {
		t.Fatal("the idempotent shortcut is for remove only")
	}
}

func TestUFWRuleRemoveOtherFailureStillFails(t *testing.T) {
	fake := &runnertest.Fake{Stderr: []byte("ERROR: problem running ufw"), Exit: 1}
	u := &UFW{R: fake}
	if _, err := u.Rule(context.Background(), "remove", "udp", 7787, ""); err == nil {
		t.Fatal("expected error for an unrelated ufw failure")
	}
}

func TestUFWRuleInvalidAction(t *testing.T) {
	fake := &runnertest.Fake{}
	u := &UFW{R: fake}
	_, err := u.Rule(context.Background(), "purge", "tcp", 7787, "")
	if err == nil {
		t.Fatal("expected error for invalid action")
	}
	if len(fake.Calls) != 0 {
		t.Fatal("should not call runner on invalid action")
	}
}

func TestUFWRuleInvalidProto(t *testing.T) {
	fake := &runnertest.Fake{}
	u := &UFW{R: fake}
	_, err := u.Rule(context.Background(), "add", "icmp", 7787, "")
	if err == nil {
		t.Fatal("expected error for invalid proto")
	}
}

func TestUFWRuleInvalidPort(t *testing.T) {
	fake := &runnertest.Fake{}
	u := &UFW{R: fake}
	_, err := u.Rule(context.Background(), "add", "udp", 22, "")
	if err == nil {
		t.Fatal("expected error for invalid port")
	}
}

func TestUFWRuleNonZeroExit(t *testing.T) {
	fake := &runnertest.Fake{Exit: 1, Stderr: []byte("permission denied")}
	u := &UFW{R: fake}
	_, err := u.Rule(context.Background(), "add", "tcp", 7787, "test")
	if err == nil {
		t.Fatal("expected error on non-zero exit")
	}
	if !strings.Contains(err.Error(), "ufw exit 1") {
		t.Fatalf("error=%v", err)
	}
}

// Regression for #74 (finding #421): an unsafe comment must be rejected
// before ufw is ever invoked.
func TestUFWRuleRejectsUnsafeComment(t *testing.T) {
	fake := &runnertest.Fake{}
	u := &UFW{R: fake}
	for _, comment := range []string{"--force", "squad\ngame", strings.Repeat("x", 200)} {
		if _, err := u.Rule(context.Background(), "add", "udp", 7787, comment); !errors.Is(err, validate.ErrForbidden) {
			t.Errorf("comment %q: expected ErrForbidden, got %v", comment, err)
		}
	}
	if len(fake.Calls) != 0 {
		t.Fatalf("ufw was invoked %d times for rejected comments", len(fake.Calls))
	}
}
