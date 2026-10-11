package runner

import (
	"context"
	"fmt"
	"slices"
	"strings"

	"github.com/seregatipich/squad-admin-panel/apps/bridge/internal/validate"
)

// MaxBatchContainers bounds how many containers one InspectBatch or
// StatsBatch call covers, keeping the docker argv and its output small.
const MaxBatchContainers = 64

// validateBatchNames checks every name against the container allowlist and
// returns them without duplicates, in first-seen order.
func validateBatchNames(names []string) ([]string, error) {
	if len(names) > MaxBatchContainers {
		return nil, fmt.Errorf("%w: %d containers exceed the batch limit of %d", validate.ErrForbidden, len(names), MaxBatchContainers)
	}
	seen := make(map[string]struct{}, len(names))
	unique := make([]string, 0, len(names))
	for _, name := range names {
		if err := validate.ContainerName(name); err != nil {
			return nil, err
		}
		if _, duplicate := seen[name]; duplicate {
			continue
		}
		seen[name] = struct{}{}
		unique = append(unique, name)
	}
	return unique, nil
}

// isNoSuchObject reports whether docker's stderr says the container is gone;
// the wording differs between `inspect` ("no such object") and the daemon
// ("No such container") and between releases in letter case.
func isNoSuchObject(stderr string) bool {
	lower := strings.ToLower(stderr)
	return strings.Contains(lower, "no such object") || strings.Contains(lower, "no such container")
}

// onlyNoSuchObject reports whether stderr is non-empty and every non-empty
// line of it is a "no such object/container" complaint.
func onlyNoSuchObject(stderr string) bool {
	complaints := 0
	for _, line := range strings.Split(stderr, "\n") {
		line = strings.TrimSpace(line)
		if line == "" {
			continue
		}
		if !isNoSuchObject(line) {
			return false
		}
		complaints++
	}
	return complaints > 0
}

// InspectBatch inspects several containers with a single `docker inspect`
// fork instead of one per container. The result holds one entry per distinct
// name in first-seen order; a container docker does not know is reported with
// State "not_found", exactly like Inspect.
func (d *DockerRunner) InspectBatch(ctx context.Context, names []string) ([]InspectResult, error) {
	names, err := validateBatchNames(names)
	if err != nil {
		return nil, err
	}
	if len(names) == 0 {
		return []InspectResult{}, nil
	}
	args := append([]string{"inspect", "--format={{json .}}"}, names...)
	so, se, exit, err := d.R.Run(ctx, d.Bin, args, nil)
	if err != nil {
		return nil, err
	}
	// docker inspect prints every container it found, then reports the
	// unknown ones on stderr and exits 1. That is a normal outcome; any other
	// stderr line is a real failure.
	if exit != 0 && !onlyNoSuchObject(string(se)) {
		return nil, fmt.Errorf("docker inspect exit %d: %s", exit, strings.TrimSpace(string(se)))
	}
	found := make(map[string]InspectResult, len(names))
	for _, line := range strings.Split(string(so), "\n") {
		if strings.TrimSpace(line) == "" {
			continue
		}
		res, err := parseInspect(line)
		if err != nil {
			return nil, err
		}
		found[res.Name] = *res
	}
	results := make([]InspectResult, 0, len(names))
	for _, name := range names {
		res, ok := found[name]
		if !ok {
			res = InspectResult{Name: name, State: "not_found"}
		}
		results = append(results, res)
	}
	return results, nil
}

// noSuchContainerName extracts X from docker's "No such container: X"
// complaint, or returns "" when stderr says something else.
func noSuchContainerName(stderr string) string {
	const marker = "no such container:"
	idx := strings.Index(strings.ToLower(stderr), marker)
	if idx < 0 {
		return ""
	}
	rest := strings.TrimSpace(stderr[idx+len(marker):])
	if end := strings.IndexAny(rest, " \t\r\n"); end >= 0 {
		rest = rest[:end]
	}
	return rest
}

// StatsBatch samples several containers with one `docker stats --no-stream`
// fork instead of one per container. docker takes about two seconds per call
// however many containers it covers, so a pass over N servers costs one
// sample window instead of N. The result holds one entry per distinct name in
// first-seen order; a container docker does not know is reported with
// Found=false, exactly like Stats.
//
// docker aborts the whole call at the first unknown container and prints no
// samples at all, so each such complaint drops that name from the argument
// list and the call is repeated for the remaining ones.
func (d *DockerRunner) StatsBatch(ctx context.Context, names []string) ([]StatsResult, error) {
	names, err := validateBatchNames(names)
	if err != nil {
		return nil, err
	}
	sampled := make(map[string]StatsResult, len(names))
	remaining := names
	for len(remaining) > 0 {
		args := append([]string{"stats", "--no-stream", "--format", "{{json .}}"}, remaining...)
		so, se, exit, err := d.R.Run(ctx, d.Bin, args, nil)
		if err != nil {
			return nil, err
		}
		if exit != 0 {
			missing := noSuchContainerName(string(se))
			if missing == "" || !slices.Contains(remaining, missing) {
				return nil, fmt.Errorf("docker stats exit %d: %s", exit, strings.TrimSpace(string(se)))
			}
			remaining = slices.DeleteFunc(slices.Clone(remaining), func(name string) bool { return name == missing })
			continue
		}
		for _, line := range strings.Split(string(so), "\n") {
			if strings.TrimSpace(line) == "" {
				continue
			}
			res, err := parseStats(strings.TrimSpace(line))
			if err != nil {
				return nil, err
			}
			sampled[res.Name] = *res
		}
		break
	}
	results := make([]StatsResult, 0, len(names))
	for _, name := range names {
		res, ok := sampled[name]
		if !ok {
			res = StatsResult{Name: name, Found: false}
		}
		results = append(results, res)
	}
	return results, nil
}
