# CI gate and local pre-check

Details behind the "CI gate" rules in [`CLAUDE.md`](../../CLAUDE.md). Runner and deploy-pipeline internals live in [agent-harness.md](agent-harness.md); the stand deploy and promotion procedure is in [deploy.md](deploy.md).

## CI gate

Local green is not proof — **`ci` on `master` is the source of truth**. The workflow runs only on pushes to `master` (the fast-forward promotion from `dev`) and on explicit dispatches; `dev` pushes deploy the stand instead. After every promotion, `bash scripts/verify-done.sh --wait` waits for the result. When it reports a red run, fix forward on `dev` until every check passes:

```bash
gh run list --branch master --workflow ci.yml --limit 1 --json databaseId,conclusion
gh run view <run-id> --json jobs --jq '.jobs[] | "\(.conclusion)\t\(.name)"'
gh run view <run-id> --log-failed   # logs of the failing step
```

To check a `dev` commit before promoting it, dispatch the same workflow on it: `gh workflow run ci.yml --ref dev`.

**Dependabot branches (decision for #121: verify by dispatch, land through a work branch).** Dependabot opens its pull requests against `dev`, and no workflow runs on `pull_request`, so such a PR shows no checks and must not be merged from the GitHub UI: a merge into `dev` deploys the stand without running any test. Verify and land the update with the normal loop instead:

```bash
git fetch origin
gh workflow run ci.yml --ref dependabot/<ecosystem>/<name>      # the full ci on the bot's branch
gh run list --workflow ci.yml --branch dependabot/<ecosystem>/<name> --limit 1 --json databaseId,conclusion
git switch -c chore/<slug> origin/dev                           # a work branch, never the bot's branch
git merge origin/dependabot/<ecosystem>/<name>                  # or cherry-pick its commit
# then merge the work branch into dev, push, promote and verify as CLAUDE.md describes, and close the Dependabot PR
```

Merge only when the dispatched `ci` is green for the branch tip. A major bump of the runtime or a datastore (a `node`, `postgres` or `redis` image, `zod`) needs a human decision and a migration or rollback note before it is merged, not just a green run. `.github/dependabot.yml` already groups the npm and Go minor and patch updates into one PR each, which keeps the number of dispatches down; a `pull_request` trigger is deliberately not the answer.

**Speed design (keep these when editing `ci.yml`).** The critical path is setup, then the slowest test shard, then the `gate`; nothing else sits after the shards.

- **Merged coverage has no job of its own.** Every `test-api` / `test-web` shard uploads its blob, then runs [`scripts/ci-merge-coverage.sh`](../../scripts/ci-merge-coverage.sh): the shard that finds every sibling blob already published downloads them and runs `vitest run --merge-reports --coverage`, so the thresholds in each package's `vitest.config.ts` apply to the merged coverage exactly as before; earlier shards exit 0. A passing merge uploads a `coverage-enforced-<package>` marker and the `gate` fails unless both markers exist, so a merge that never ran (every shard saw a sibling still pending) turns the run red instead of leaving coverage unchecked. The sharded jobs and the gate carry `actions: read` to list and download the run's artifacts. Rerunning a single failed shard re-runs the merge only if it is the last to publish.
- **One Node/pnpm setup.** Jobs call the local composite action [`.github/actions/setup-node-pnpm`](../../.github/actions/setup-node-pnpm/action.yml) (setup-node, pnpm, the deliberate second setup-node for `cache: pnpm` (#269), `pnpm install --frozen-lockfile`). Its remote `uses:` lines are SHA-pinned like any workflow's; `test-workflow-pins.sh` scans it and Dependabot watches it.
- **Shard balance.** The `packages` split weighs each package by a start-up cost plus the size of its test source (`scripts/vitest-packages.mjs --weights`), so there is no table to refresh; measured on CI that estimate ranked the suites with a Spearman correlation of about 0.7, which keeps the shards within one suite of each other. A third `test-web` shard was not added: ci already starts 17 jobs at once beside the deploy's four build jobs, the most a 20-job plan allows (`test-ci-runner-strategy.sh` enforces it), and the slowest API/package shards are as long as the web ones.
- **Images job.** `ci-reuse-deploy-images.sh` waits at most 2 minutes for the stand deploy's images and otherwise builds them (a cold deploy takes longer than a build from its cache). The rnsquadjs image is built only when the pushed range touched `docker/rnsquadjs.Dockerfile` (which pins the upstream by SHA) or `docker/rnsquadjs/`, or on a dispatch; otherwise the step is skipped and the job still succeeds.
- **Secrets.** gitleaks is installed and run once, in `branch-guard`.
- **`verify-done.sh --wait`** polls every 3 s (`VERIFY_DONE_POLL_SECS`).

**Measured timings (a baseline to compare against; one sample each, shard times vary by 20-30 s between runs).**

| Run | Wall clock | Notes |
|---|---|---|
| `ci` on `master`, before the speed work (run 37135019427) | 2m34s | critical path: setup, slowest shard, `coverage` job (33 s), `gate` |
| `ci` dispatched on `chore/ci-speed` (run 37235874283) | 2m14s | `coverage` job gone, `gate` starts 6 s after the last shard |
| `ci` on `master` for the second wave (run 37316978136) | 3m09s | a change that touched almost every package: `typecheck` ran cold (93 s in `lint`), `test-packages (3)` took 144 s with the old weights table |
| stand `deploy`, warm cache, before | 1m16s-1m31s | all 22 containers recreated on every push |
| stand `deploy` for the second wave (run 37316957030) | 3m26s | cold build of every image (`web` 136 s, `workers` 97 s, `api` 81 s) because the Dockerfiles changed; the deploy job itself took 61 s against about 80 s |
| `ci` on `master` after the shard weights were refreshed (run 37317919821) | 2m16s | `test-packages` shards 97/107/116 s instead of up to 144 s |
| stand `deploy` of a commit that did not change any image (run 37317908643) | 1m04s | 0 of 24 stand containers recreated: unchanged images keep their digest |

The wall clock of `ci` moves with how much of the monorepo a commit touches (turbo's `typecheck` cache) and with shard balance, so compare like with like: a warm run on a small change is the figure that matters.

**Everything runs on GitHub-hosted VMs (`runs-on: ubuntu-24.04`), including the deploy.** `deploy.yml` builds the images on hosted runners, pushes them to GHCR, and reaches the stand host over SSH with a forced-command key held in the `stand` environment, whose deployment branch policy admits `dev` alone. There is no self-hosted runner. The repository is private on a personal account, so hosted minutes count against the plan's quota and runner groups do not exist — a job that selects `runs-on: group: …` waits in the queue forever. [`scripts/test-ci-runner-strategy.sh`](../../scripts/test-ci-runner-strategy.sh) fails CI if a job leaves the hosted image, the deploy leaves the `stand` environment, or any workflow selects a runner group or a self-hosted runner.

Workflows stay limited to trusted pushes and explicit dispatches — never `pull_request` — and superseded runs are cancelled (a deploy already in flight is never interrupted). [`scripts/test-workflow-security.sh`](../../scripts/test-workflow-security.sh) fails CI if any workflow ever reaches a self-hosted job from a pull-request trigger, by label or by group. Because a fork's pull request can bring its own workflow file, the repository setting *Require approval for all outside collaborators* must stay on. See "CI and deployment runners" in [agent-harness.md](agent-harness.md).

**Adding a package needs no registration.** The api and web suites run as parallel `vitest --shard` slices whose coverage is merged before the thresholds are checked; every other package whose `test` script runs vitest is found in the workspace by `scripts/vitest-packages.mjs`, which both the `test:cov` script and `scripts/ci-test-shard.sh` use, and is split over three `test-packages` shards (`bash scripts/ci-test-shard.sh packages <i> 3`) that balance on a per-package weight computed from the size of its tests (the branch-guard suites run through `scripts/test-repo-contracts.sh`). Until #229 the list was written by hand, and a package missing from it never ran in CI: 16 of 28 suites were invisible this way, and two workers sat broken behind a green dashboard. The Go bridge is deliberately excluded — it has its own `go` job.

**Every `uses:` line under `.github/workflows/` must be SHA-pinned.** A mutable version tag (e.g. `@v4`) can be repointed to execute arbitrary code; the highest-severity case is `deploy.yml`, whose deploy job writes the stand SSH deploy key to disk (#248). [`scripts/test-workflow-pins.sh`](../../scripts/test-workflow-pins.sh) fails CI when any `uses:` line is not a 40-hex-char commit SHA; run it locally any time with `bash scripts/test-workflow-pins.sh`.

**Supply-chain hygiene (checked by [`scripts/test-dependency-pins.sh`](../../scripts/test-dependency-pins.sh)).** Every `actions/checkout` sets `persist-credentials: false`, so later steps (including third-party actions) never find the job token in `.git/config`; the one exception is the `images` job, whose rnsquadjs step fetches the pushed range's base commit with that token and carries a `zizmor: ignore[artipacked]`. `branch-guard` needs no fetch of its own because `fetch-depth: 0` already brought `origin/dev`. The Postgres and Redis service containers are pinned by the same digests as `docker/compose.stand.yml`. The `lint` job runs `pnpm audit --prod --audit-level=high` and an OSV scan of `pnpm-lock.yaml` as warn-only steps, and on `master` publishes a CycloneDX SBOM (`sbom-cyclonedx` artifact, 30 days); see [security.md](../architecture/security.md#regular-hardening-checks). Pins Dependabot cannot follow (`GITLEAKS_VERSION`, `OSV_SCANNER_VERSION`, the `SYFT_IMAGE` digest, `govulncheck@v1.7.0`, `RNSQUADJS_SHA`) are bumped by hand with their checksum.

## Type-aware lint

The `lint` job runs `pnpm run lint:types` after `typecheck` (it needs the declaration output that step builds): typescript-eslint with type information over `apps/api`, `apps/web`, `apps/workers/*` and `packages/*`, four packages at a time (`PNPM_WORKSPACE_CONCURRENCY` overrides), zero warnings. It is a step of the existing job rather than a new one because of the concurrent-job cap above, and it raised the job timeout to 30 minutes. It exists because Biome 2.2 reports nothing for floating promises, async callbacks passed to timers, non-exhaustive `switch` statements and `any` leaking from `JSON.parse`, and each of those had produced a real defect. Rules, rationale and the suppression policy: [code-style.md](code-style.md#type-aware-lint-typescript-eslint). A cold run of one package takes one to six minutes depending on its size (`apps/web` is the slowest), which is why the pre-push checklist does not run it: it stays a `ci` check, and `pnpm run lint:types` (or `pnpm --filter <pkg> exec eslint src`) runs it locally.

## Local pre-check

The lefthook `pre-push` hook runs [`scripts/pre-push-checklist.sh`](../../scripts/pre-push-checklist.sh) automatically before every push **that updates `dev`**; work-branch pushes and the `dev`→`master` promotion skip it (nothing deploys from the former, and the latter promotes a tip the checklist already passed). It is deliberately light — about a minute — because it guards pushes that deploy the stand straight away, while the heavy suite runs in `ci` on promotion. Any failed item blocks the push (bypass in an emergency with `git push --no-verify`).

By default the checklist runs, in order:

1. `git fetch origin dev` (offline, the local `origin/dev` ref is used as is). "Changed" below is measured from the merge base with `origin/dev`, like `git diff origin/dev...`, so commits that landed on `dev` after the branch forked never count as this branch's changes.
2. `biome check` over the source tree — the item that most often breaks after a merge; an `error`-severity diagnostic such as `assist/source/organizeImports` (commonly from union-merged imports) fails it, fix with `pnpm exec biome check --write <file>`. Warnings fail it too (`--error-on-warnings`), so the tree must stay at zero Biome warnings.
3. gitleaks secret scan of `origin/dev..HEAD` (only if `gitleaks` is installed).
4. `turbo run typecheck` for the changed packages and their dependents.
5. Tests of the changed packages only, not their dependents. Suites that read `DATABASE_URL` or `REDIS_URL` run against `DATABASE_URL` or a database provisioned for the worktree, and are skipped with a warning when neither is available. In `apps/api`, the test files the diff touches run when a database is available; otherwise, and when the diff touches no api test file, the checklist runs the service-free half of the suite in full (`pnpm --filter @squad/api test:unit`, see [testing.md](testing.md#the-apis-service-free-set)) — source-reading guards such as the audit-coverage and route-registration tests need no database and are the ones an api source change most often breaks. The touched files that do need a database are reported as skipped; `ci` runs them after promotion.
6. `pnpm test:scripts`, only when `scripts/` or `.github/` changed (it needs the database and Redis too).

`FULL=1 bash scripts/pre-push-checklist.sh` runs the old full gate (full typecheck, build, `test:scripts`, `test:cov`, mutation tests) — use it before a promotion you want to be confident about. Turbo already shares one cache between all worktrees of the clone (the main checkout's `.turbo/cache`), so packages another worktree built or typechecked are cache hits. **Not run locally:** the Go bridge (`apps/bridge` — cannot build on macOS; run `go vet ./... && go test -race ./...` there on Linux) and Docker image builds. The branch model is still enforced independently by the lefthook/`.claude` git-guard hooks (see [agent-harness.md](agent-harness.md)).
