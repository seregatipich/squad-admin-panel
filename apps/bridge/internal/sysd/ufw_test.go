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
	out, err := u.Rule(context.Background(), "add", "udp", 7787, "squad-game", nil)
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
	out, err := u.Rule(context.Background(), "remove", "tcp", 21114, "", nil)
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
		out, err := u.Rule(context.Background(), "remove", "udp", 7787, "squad-game", nil)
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
	if _, err := u.Rule(context.Background(), "add", "udp", 7787, "", nil); err == nil {
		t.Fatal("the idempotent shortcut is for remove only")
	}
}

func TestUFWRuleRemoveOtherFailureStillFails(t *testing.T) {
	fake := &runnertest.Fake{Stderr: []byte("ERROR: problem running ufw"), Exit: 1}
	u := &UFW{R: fake}
	if _, err := u.Rule(context.Background(), "remove", "udp", 7787, "", nil); err == nil {
		t.Fatal("expected error for an unrelated ufw failure")
	}
}

func TestUFWRuleInvalidAction(t *testing.T) {
	fake := &runnertest.Fake{}
	u := &UFW{R: fake}
	_, err := u.Rule(context.Background(), "purge", "tcp", 7787, "", nil)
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
	_, err := u.Rule(context.Background(), "add", "icmp", 7787, "", nil)
	if err == nil {
		t.Fatal("expected error for invalid proto")
	}
}

func TestUFWRuleInvalidPort(t *testing.T) {
	fake := &runnertest.Fake{}
	u := &UFW{R: fake}
	_, err := u.Rule(context.Background(), "add", "udp", 22, "", nil)
	if err == nil {
		t.Fatal("expected error for invalid port")
	}
}

func TestUFWRuleNonZeroExit(t *testing.T) {
	fake := &runnertest.Fake{Exit: 1, Stderr: []byte("permission denied")}
	u := &UFW{R: fake}
	_, err := u.Rule(context.Background(), "add", "tcp", 7787, "test", nil)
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
		if _, err := u.Rule(context.Background(), "add", "udp", 7787, comment, nil); !errors.Is(err, validate.ErrForbidden) {
			t.Errorf("comment %q: expected ErrForbidden, got %v", comment, err)
		}
	}
	if len(fake.Calls) != 0 {
		t.Fatalf("ufw was invoked %d times for rejected comments", len(fake.Calls))
	}
}

func sourcePtr(s string) *string { return &s }

// Regression for #262: a plaintext, password-only protocol (RCON) must be
// opened for the source the panel connects from, not for "Anywhere".
func TestUFWRuleAddWithSource(t *testing.T) {
	fake := &runnertest.Fake{Stdout: []byte("Rule added")}
	u := &UFW{R: fake}
	if _, err := u.Rule(context.Background(), "add", "tcp", 21114, "squad-rcon-0a1b2c3d", sourcePtr("172.18.0.0/16")); err != nil {
		t.Fatalf("Rule: %v", err)
	}
	want := "allow from 172.18.0.0/16 to any port 21114 proto tcp comment squad-rcon-0a1b2c3d"
	if got := strings.Join(fake.Calls[0].Args, " "); got != want {
		t.Fatalf("args=%q want %q", got, want)
	}
}

func TestUFWRuleRemoveWithSource(t *testing.T) {
	fake := &runnertest.Fake{Stdout: []byte("Rule deleted")}
	u := &UFW{R: fake}
	if _, err := u.Rule(context.Background(), "remove", "tcp", 21114, "", sourcePtr("fd00::/8")); err != nil {
		t.Fatalf("Rule: %v", err)
	}
	want := "delete allow from fd00::/8 to any port 21114 proto tcp"
	if got := strings.Join(fake.Calls[0].Args, " "); got != want {
		t.Fatalf("args=%q want %q", got, want)
	}
}

// A source that would reopen the port to everyone, or smuggle a ufw token into
// the privileged argv, is rejected before ufw is invoked.
func TestUFWRuleRejectsUnsafeSource(t *testing.T) {
	fake := &runnertest.Fake{}
	u := &UFW{R: fake}
	for _, source := range []string{"", "any", "0.0.0.0/0", "::/0", "172.18.0.0/16 to any", "--force"} {
		if _, err := u.Rule(context.Background(), "add", "tcp", 21114, "", sourcePtr(source)); !errors.Is(err, validate.ErrForbidden) {
			t.Errorf("source %q: expected ErrForbidden, got %v", source, err)
		}
	}
	if len(fake.Calls) != 0 {
		t.Fatalf("ufw was invoked %d times for rejected sources", len(fake.Calls))
	}
}

// scriptedRunner answers each ufw call with the next scripted reply, so a test
// can give the restricted add and the legacy delete different outcomes.
type scriptedRunner struct {
	calls   [][]string
	replies []scriptedReply
}

type scriptedReply struct {
	stdout string
	exit   int
}

func (s *scriptedRunner) Run(_ context.Context, _ string, args []string, _ []string) ([]byte, []byte, int, error) {
	s.calls = append(s.calls, append([]string(nil), args...))
	reply := scriptedReply{}
	if len(s.calls) <= len(s.replies) {
		reply = s.replies[len(s.calls)-1]
	}
	return []byte(reply.stdout), nil, reply.exit, nil
}

func (s *scriptedRunner) Stream(context.Context, string, []string, []string, func([]byte), func([]byte)) (int, error) {
	return 0, errors.New("not used")
}

func joinedCalls(s *scriptedRunner) []string {
	joined := make([]string, len(s.calls))
	for i, args := range s.calls {
		joined[i] = strings.Join(args, " ")
	}
	return joined
}

// Regression for #262: installs made before the source restriction opened the
// port to "Anywhere"; applying the restricted rule must also close that rule,
// otherwise the restriction is decorative on every existing host.
func TestUFWRuleAddWithSourceClosesTheLegacyUnrestrictedRule(t *testing.T) {
	runner := &scriptedRunner{replies: []scriptedReply{{stdout: "Rule added\n"}, {stdout: "Rule deleted\n"}}}
	u := &UFW{R: runner}
	out, err := u.Rule(context.Background(), "add", "tcp", 21114, "squad-rcon-0a1b2c3d", sourcePtr("172.18.0.0/16"))
	if err != nil {
		t.Fatalf("Rule: %v", err)
	}
	want := []string{
		"allow from 172.18.0.0/16 to any port 21114 proto tcp comment squad-rcon-0a1b2c3d",
		"delete allow 21114/tcp comment squad-rcon-0a1b2c3d",
	}
	if got := joinedCalls(runner); strings.Join(got, "|") != strings.Join(want, "|") {
		t.Fatalf("ufw calls=%q want %q", got, want)
	}
	if !strings.Contains(out, "Rule added") || !strings.Contains(out, "Rule deleted") {
		t.Fatalf("out=%q must report both steps", out)
	}
}

// A host without the legacy rule (a fresh install, or a retried call) answers
// "non-existent rule"; that is the expected state, not a failure.
func TestUFWRuleAddWithSourceToleratesNoLegacyRule(t *testing.T) {
	for _, exit := range []int{0, 1} {
		runner := &scriptedRunner{replies: []scriptedReply{
			{stdout: "Rule added\n"},
			{stdout: "Could not delete non-existent rule\nCould not delete non-existent rule (v6)\n", exit: exit},
		}}
		u := &UFW{R: runner}
		if _, err := u.Rule(context.Background(), "add", "tcp", 21114, "squad-rcon-0a1b2c3d", sourcePtr("172.18.0.0/16")); err != nil {
			t.Fatalf("exit %d: a missing legacy rule must not fail the add: %v", exit, err)
		}
	}
}

// If the legacy rule cannot be removed the restricted rule is in place but the
// port is still open to everyone: the caller must hear about it.
func TestUFWRuleAddWithSourceReportsALegacyRuleThatStaysOpen(t *testing.T) {
	runner := &scriptedRunner{replies: []scriptedReply{{stdout: "Rule added\n"}, {stdout: "ERROR: problem running ufw\n", exit: 1}}}
	u := &UFW{R: runner}
	if _, err := u.Rule(context.Background(), "add", "tcp", 21114, "squad-rcon-0a1b2c3d", sourcePtr("172.18.0.0/16")); err == nil {
		t.Fatal("expected an error when the unrestricted rule could not be removed")
	}
}

// The legacy rule is the only access an existing server has: it is closed only
// after the restricted rule is in place.
func TestUFWRuleAddWithSourceKeepsTheLegacyRuleWhenTheAddFails(t *testing.T) {
	runner := &scriptedRunner{replies: []scriptedReply{{stdout: "ERROR: bad rule\n", exit: 1}}}
	u := &UFW{R: runner}
	if _, err := u.Rule(context.Background(), "add", "tcp", 21114, "squad-rcon-0a1b2c3d", sourcePtr("172.18.0.0/16")); err == nil {
		t.Fatal("expected the failed add to fail")
	}
	if len(runner.calls) != 1 {
		t.Fatalf("ufw calls=%q, the unrestricted rule must stay when the add fails", joinedCalls(runner))
	}
}

// Only applying a restriction closes the unrestricted rule: a plain add, and
// the removal of a restricted rule, touch exactly one rule.
func TestUFWRuleOnlyAnAddWithSourceTouchesTheUnrestrictedRule(t *testing.T) {
	cases := []struct {
		action string
		from   *string
	}{
		{"add", nil},
		{"remove", sourcePtr("172.18.0.0/16")},
		{"remove", nil},
	}
	for _, tc := range cases {
		runner := &scriptedRunner{}
		u := &UFW{R: runner}
		if _, err := u.Rule(context.Background(), tc.action, "tcp", 21114, "squad-rcon-0a1b2c3d", tc.from); err != nil {
			t.Fatalf("%s: %v", tc.action, err)
		}
		if len(runner.calls) != 1 {
			t.Errorf("%s from=%v: ufw calls=%q want exactly one", tc.action, tc.from, joinedCalls(runner))
		}
	}
}
