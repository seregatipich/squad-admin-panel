package runner

import (
	"os"
	"testing"
)

// productionComposeTreeCheck is defaultComposeTreeCheck as the package
// initialises it, captured before TestMain swaps it out.
var productionComposeTreeCheck = defaultComposeTreeCheck

// TestMain turns the root-owned compose-dir check off for the package's
// tests: they drive the backup RPCs through a fake runner against compose
// dirs that do not exist (/opt/squad-admin-panel). backup_inputs_test.go puts
// a check back where the check itself is under test.
func TestMain(m *testing.M) {
	SetComposeTreeCheckForTest(func(string) error { return nil })
	os.Exit(m.Run())
}
