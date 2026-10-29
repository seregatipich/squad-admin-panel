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
