package handlers

import (
	"os"
	"testing"

	"github.com/seregatipich/squad-admin-panel/apps/bridge/internal/runner"
)

// TestMain turns the runner's root-owned compose-dir check off for the
// package's tests: the backup dispatch tests drive the RPCs through a fake
// runner against a compose dir that does not exist (/opt/squad-admin-panel).
// The check itself is tested in internal/fsx and internal/runner.
func TestMain(m *testing.M) {
	runner.SetComposeTreeCheckForTest(func(string) error { return nil })
	os.Exit(m.Run())
}
