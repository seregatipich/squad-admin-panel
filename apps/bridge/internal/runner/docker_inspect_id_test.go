package runner

import (
	"context"
	"testing"

	"github.com/seregatipich/squad-admin-panel/apps/bridge/internal/runner/runnertest"
)

// The container id identifies one container across its restarts and changes
// only when the container is recreated; log-ingest keys its log cursor on it.
func TestDockerInspectReturnsContainerID(t *testing.T) {
	doc := `{"Id":"4f1c0e2b9a7d","Name":"/squad-019dbb45-3556-751f-9124-d4cf0e6b0053","State":{"Status":"running","Running":true,"StartedAt":"2026-10-29T04:01:10Z"},"Config":{"Image":"squad:latest"}}`
	d := NewDocker(&runnertest.Fake{Stdout: []byte(doc + "\n")})
	res, err := d.Inspect(context.Background(), "squad-019dbb45-3556-751f-9124-d4cf0e6b0053")
	if err != nil {
		t.Fatalf("inspect: %v", err)
	}
	if res.ID != "4f1c0e2b9a7d" {
		t.Errorf("id: want 4f1c0e2b9a7d, got %q", res.ID)
	}
}

// InspectBatch parses each document like Inspect, so a batch entry carries the
// id as well; a missing container has none.
func TestDockerInspectBatchReturnsContainerIDs(t *testing.T) {
	s := &scriptedRunner{fn: func(args []string) (string, string, int) {
		return `{"Id":"aa11","Name":"/` + batchA + `","State":{"Status":"running","Running":true}}` + "\n",
			"error: no such object: " + batchB + "\n", 1
	}}
	res, err := NewDocker(s).InspectBatch(context.Background(), []string{batchA, batchB})
	if err != nil {
		t.Fatalf("InspectBatch: %v", err)
	}
	if res[0].ID != "aa11" || res[1].ID != "" {
		t.Errorf("ids: want aa11 and empty, got %q and %q", res[0].ID, res[1].ID)
	}
}
