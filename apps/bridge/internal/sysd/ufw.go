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
// Removing is idempotent: the RPC is retried on transport errors, so a retry
// after a delete whose reply was lost finds the rule already gone. ufw's
// "Could not delete non-existent rule" is therefore reported as success for
// "remove", whatever exit code the installed ufw version gives it.
func (u *UFW) Rule(ctx context.Context, action, proto string, port int, comment string) (string, error) {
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

	// Map panel-level action to ufw CLI verb: add → "allow", remove → "delete allow".
	var args []string
	switch action {
	case "add":
		args = []string{"allow"}
	case "remove":
		args = []string{"delete", "allow"}
	}
	args = append(args, strconv.Itoa(port)+"/"+proto)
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
