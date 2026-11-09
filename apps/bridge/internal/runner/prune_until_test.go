package runner

import (
	"context"
	"testing"

	"github.com/seregatipich/squad-admin-panel/apps/bridge/internal/runner/runnertest"
)

// Regression: the stand api's boot-time prune deleted a network a CI job had
// created 0.15 s earlier (ci run 40559494317). Objects younger than an hour,
// longer than any ci job timeout, must survive every prune.
func TestSystemPruneSparesObjectsCreatedInTheLastHour(t *testing.T) {
	f := &runnertest.Fake{}
	d := NewDocker(f)
	if _, err := d.SystemPrune(context.Background(), func([]byte) {}, func([]byte) {}); err != nil {
		t.Fatal(err)
	}
	args := f.Calls[0].Args
	if !containsSeq(args, []string{"--filter", "until=1h"}) {
		t.Fatalf("system prune args lack --filter until=1h: %v", args)
	}
	if !containsSeq(args, []string{"--filter", "label!=panel.preserve=true"}) {
		t.Fatalf("system prune args lost the panel.preserve filter: %v", args)
	}
}
