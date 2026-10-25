package sysd

import (
	"context"
	"fmt"
	"strconv"
	"strings"

	"github.com/seregatipich/squad-admin-panel/apps/bridge/internal/runner"
	"github.com/seregatipich/squad-admin-panel/apps/bridge/internal/validate"
)

// UFW wraps ufw for adding and removing Squad-server firewall rules.
type UFW struct {
	R runner.Runner
}

// ufwMissingRuleMessage is what ufw prints (and, depending on the version,
// exits non-zero with) when `ufw delete` targets a rule that does not exist.
// The IPv6 twin of a rule gets the same message with a "(v6)" suffix.
const ufwMissingRuleMessage = "Could not delete non-existent rule"

// Rule manipulates a single ufw allow rule for <port>/<proto> with a
// comment tag so the panel can recognise and remove its own rules.
//
// A nil from allows every source. A non-nil from restricts the rule to that
// address or CIDR block (`ufw allow from <from> to any port <port> proto
// <proto>`); it must pass validate.UFWSource, so an empty string or `any`
// cannot reopen the port by accident. Removing a restricted rule needs the
// same from it was added with.
//
// Adding a restricted rule also removes the unrestricted rule for the same
// port and proto, the form the panel created before it could restrict a source
// (#262). Without that, every host that installed a server earlier keeps the
// port open to everyone next to the new rule. The unrestricted rule is removed
// only after the restricted one is in place, so the caller never loses access
// in between, and a failure to remove it is returned: the port would still be
// open to everyone. ufw matches a delete on port, protocol and source, not on
// the comment, so a restricted rule is never matched by that delete.
//
// Removing is idempotent: the RPC is retried on transport errors, so a retry
// after a delete whose reply was lost finds the rule already gone. ufw's
// "Could not delete non-existent rule" is therefore reported as success for
// "remove", whatever exit code the installed ufw version gives it.
func (u *UFW) Rule(ctx context.Context, action, proto string, port int, comment string, from *string) (string, error) {
	out, err := u.run(ctx, action, proto, port, comment, from)
	if err != nil || action != "add" || from == nil {
		return out, err
	}
	legacyOut, err := u.run(ctx, "remove", proto, port, comment, nil)
	if err != nil {
		return out + legacyOut, fmt.Errorf("restricted rule added, but the unrestricted rule could not be removed: %w", err)
	}
	return out + legacyOut, nil
}

// run executes one ufw invocation for Rule after validating every argument.
func (u *UFW) run(ctx context.Context, action, proto string, port int, comment string, from *string) (string, error) {
	if err := validate.UFWAction(action); err != nil {
		return "", err
	}
	if err := validate.UFWProto(proto); err != nil {
		return "", err
	}
	if err := validate.UFWPort(port); err != nil {
		return "", err
	}
	if err := validate.UFWComment(comment); err != nil {
		return "", err
	}
	if from != nil {
		if err := validate.UFWSource(*from); err != nil {
			return "", err
		}
	}

	// Map panel-level action to ufw CLI verb: add → "allow", remove → "delete allow".
	var args []string
	switch action {
	case "add":
		args = []string{"allow"}
	case "remove":
		args = []string{"delete", "allow"}
	}
	if from == nil {
		args = append(args, strconv.Itoa(port)+"/"+proto)
	} else {
		args = append(args, "from", *from, "to", "any", "port", strconv.Itoa(port), "proto", proto)
	}
	if comment != "" {
		args = append(args, "comment", comment)
	}

	so, se, code, err := u.R.Run(ctx, "ufw", args, nil)
	if err != nil {
		return "", fmt.Errorf("ufw: %w", err)
	}
	out := string(so) + string(se)
	if action == "remove" && strings.Contains(out, ufwMissingRuleMessage) {
		return out, nil
	}
	if code != 0 {
		return out, fmt.Errorf("ufw exit %d: %s", code, out)
	}
	return out, nil
}
