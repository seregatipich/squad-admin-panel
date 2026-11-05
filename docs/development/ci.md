# CI pipeline and local pre-check

The canonical description of the `ci` workflow ([`.github/workflows/ci.yml`](../../.github/workflows/ci.yml)), the runners it uses and the pre-push checklist; the "CI gate" rules in [`CLAUDE.md`](../../.claude/CLAUDE.md) are the summary. The stand deploy, rollback and the runner install procedure live in [deployment.md](../operations/deployment.md#dev-stand).

## Promotion and the source of truth

Local green is not proof — **`ci` on `master` is the source of truth**. Every push to `dev` deploys the stand without tests; `ci` runs on pushes to `master` (the fast-forward promotion) and on explicit dispatches, never on `pull_request`. Promote right after pushing `dev` — the deploy and `ci` do not depend on each other — and wait for both with one command:

```bash
git fetch origin
git push origin origin/dev:master     # fast-forward only; anything else is refused by the guards
bash scripts/verify-done.sh --wait    # waits for the deploy and ci of this exact tip
```

Nothing deploys from `master` yet (production CD is a later step), so a red tip costs a fix-forward commit on `dev` and another promotion, not an incident. `ci` cancels a superseded run of the same ref.

## Runners and trust model

Both workflows run on self-hosted runners on the stand host, installed by [`infrastructure/operations/install-ci-runner.sh`](../../infrastructure/operations/install-ci-runner.sh) (procedure: [deployment.md](../operations/deployment.md#runners)):

| Runner | Label | User | Used by |
|---|---|---|---|
| `stand-ci-1`, `stand-ci-2` | `squad-ci` | system user `gha-ci` (home `/var/lib/gha-ci`, never sees the stand directory) | the two `ci` jobs |
| `stand-deploy` | `squad-deploy` | the stand owner | `deploy.yml` |

All runners share `actions-runners.slice` (CPUQuota 500 %, MemoryLow 1G, MemoryHigh 5G, MemoryMax 7G, Nice 10); containers a job starts run under dockerd outside the slice, so `ci.yml` gives each its own `--cpus`/`--memory` limits. The stand owner's own sessions (agent sessions and the tests they run in worktrees) are bounded in `app-t3code-agents.slice` of the owner's systemd user manager (CPUQuota 400 %, MemoryHigh 7G, MemoryMax 8G, MemorySwapMax 2G); the bound must not sit on `user-<uid>.slice`, which also holds the T3 server and was throttled together with the sessions on 2026-10-27. Docker containers those sessions start escape that cap (they run under dockerd too), so `runner-maintenance` caps a hand-started Postgres or Redis container without a memory limit at 4 GB and stops one idle for 2 hours ([below](#leftover-containers)): on 2026-10-23 they pushed the host past its 16 GB of RAM and 4 GB of swap, the host thrashed for 12 minutes before the kernel OOM killer fired, and both CI runners lost their jobs with `The self-hosted runner lost communication with the server` ([#244](https://github.com/seregatipich/squad-admin-panel/issues/244)). A session over its cap is now OOM-killed inside its slice, and MemoryLow keeps the runners' listeners in memory so they keep answering GitHub's heartbeat. On 2026-10-27 the host sat at a load of 40 to 60 and was rebooted by hand three times in 22 minutes (each reboot restarted the sessions and the stand deploy, which reproduced the load). `sar` showed 4 GB of swap full for three days, up to 93 % `%system` CPU and 2.2 GB/s of disk reads: the first owner cap (MemoryHigh 5500M, MemorySwapMax 1G) was below the sessions' working set, so the slice lived at MemoryHigh with its swap full and the kernel could only evict, and re-read, file pages (`memory.events` `high` counted 24,549 breaches within three minutes of boot). The release build made it worse: `docker buildx bake` ran four or five image builds in parallel inside dockerd with no CPU or memory limit. Every image build on the host now goes through the bounded `stand-build` BuildKit builder ([`ensure-builder.sh`](../../infrastructure/operations/ensure-builder.sh): 4 cores, 5 GB, 3 parallel steps, layer cache capped at 30 GB by [`buildkitd.toml`](../../infrastructure/docker/buildkitd.toml); `gckeepstorage` must carry a unit (`"30GB"`), a bare `30000` is bytes and made every deploy a cold build until 2026-10-27), which `deploy.yml` and `ci.yml` select with `BUILDX_BUILDER`; `runner-maintenance` still trims only the default builder's cache. Self-hosted minutes are free and the caches below survive between runs; GitHub-hosted minutes had cost about 5,350 minutes in October 2026 until the account's spending limit blocked CI.

**Leftover containers.** <a id="leftover-containers"></a>On 2026-10-27 the host hit a global OOM (00:25) with seven tmpfs Postgres/Redis pairs that agent sessions had started for local tests and never removed, plus the service containers of a CI job lost with its runner, all outside every slice limit (about 5 GB of RAM and 3 GB of swap). Every 10 minutes `runner-maintenance` now removes the containers and network of a job (`github_network_*`) that started more than `RUNNER_ORPHAN_JOB_HOURS` (default 2) ago, caps a container from a `postgres` or `redis` image that has no Compose project and no memory limit at `RUNNER_TEST_DB_MEMORY` (default `4g`, swap included), and stops one that has had no established TCP connection for `RUNNER_TEST_DB_IDLE_HOURS` (default 2; last-seen markers in `/var/lib/runner-maintenance`). It stops, never removes: `docker start <name>` brings one back. Compose containers (the stand, other projects) are never touched. Start your own test database as in [local-test-setup.md](local-test-setup.md#without-env-agent-worktrees).

**A runner that is online but takes no jobs.** A listener can stay alive, report `online` / `busy: false` and stop polling after a job ends ([actions/runner#4444](https://github.com/actions/runner/issues/4444); on 2026-10-21 `stand-deploy` left a deploy `queued` for 25 minutes, issue #229). The unit is active and there is one `Runner.Listener`, so the liveness checks of [`infrastructure/operations/runner-maintenance.sh`](../../infrastructure/operations/runner-maintenance.sh) pass, and the `_diag` log cannot tell it from a healthy idle listener (those are silent for up to about 50 minutes). The script therefore also watches the outcome, when `GH_TOKEN` is set: a runner that GitHub reports `online` and not `busy`, with no local `Runner.Worker`, while a `queued` job whose labels it carries has waited `RUNNER_STALL_MINUTES` (default 5, a whole number from 1 to 999999, anything else falls back to 5 with a warning), is restarted and a `user.warning` naming the run goes to the journal (`journalctl -t runner-maintenance`). A restart does not release a job that is already stuck: cancel that run and dispatch it again (`gh workflow run deploy.yml --ref dev -f sha=<sha>`). When the unit already started after the job was queued, the script only warns, so a job that never moves cannot cause a restart loop. Without `GH_TOKEN` the check is off and `gh` is never called; the token is installed as described in [deployment.md](../operations/deployment.md#runners).

`gha-ci` is in the `docker` group, which is root-equivalent on the host. That is acceptable only because nothing outside the repository reaches a runner: the repository is private, workflows trigger on `push` and `workflow_dispatch` alone, and the repository settings *Require approval for all outside collaborators* and *Workflow permissions: read repository contents* must stay on. Never add a `pull_request`, `pull_request_target` or `workflow_run` trigger.

## Host tuning

Measured on 2026-10-27 (a Lenovo laptop: 4 physical cores / 8 threads, 16 GB, load average up to 130 with three reboots; PSI `memory full` 6 %, the agent slice CPU-throttled in 44 % of its periods and at its `MemoryHigh` 23,500 times, the runner slice throttled 10 times in 28,812 periods, so CI was not the cause). The files under [`infrastructure/host/`](../../infrastructure/host) are what runs on the stand host:

- `zram-swap.service`: 4 GB of compressed RAM swap (zstd, about 5:1) at priority 100, ahead of the 4 GB swap file; `99-zram.conf` sets `vm.swappiness=100`, `vm.page-cluster=0` and `vm.watermark_boost_factor=0` for in-memory swap ([Arch wiki](https://wiki.archlinux.org/title/ZRAM), [kernel vm docs](https://docs.kernel.org/admin-guide/sysctl/vm.html)). A larger swap file only prolongs a thrash.
- `cpu-epp-performance.service`: HWP energy preference `performance`, and turbo allowed but capped (`no_turbo=0`, `max_perf_pct=78`). With `balance_performance` a busy core stayed at 1.1 to 1.2 GHz; with `performance` it runs at the 2.4 GHz base clock. Turbo is available in the firmware (MSR 0x1ad: 4.1 GHz for one or two cores, 4.0 GHz for four; the host had `no_turbo=1` set in Linux, not in the BIOS): uncapped, an all-core load held 4.0 GHz and reached 86 °C within 10 seconds; at 78 % (the setting) it holds 3.2 GHz and 74 °C after 30 seconds, about 33 % more than the base clock; 75 % gave 3.1 GHz and 72 °C, 65 % gave 2.7 GHz and 66 °C, 60 % gave 2.5 GHz and 61 °C.
- `journald-size-cap.conf`: the journal had grown to 2.5 GB.

Install: `sudo cp infrastructure/host/{zram-swap,cpu-epp-performance}.service /etc/systemd/system/ && sudo cp infrastructure/host/99-zram.conf /etc/sysctl.d/ && sudo install -D infrastructure/host/journald-size-cap.conf /etc/systemd/journald.conf.d/50-size-cap.conf && sudo systemctl daemon-reload && sudo systemctl enable --now zram-swap cpu-epp-performance && sudo sysctl --system && sudo systemctl restart systemd-journald`.

Not enabled on purpose: `systemd-oomd` (it kills a whole agent session, and `MemoryMax` on the slice already bounds the damage) and the MGLRU `min_ttl_ms` thrash guard (it triggers the global OOM killer, which could take a stand container). The cap for heavy local runs is [`scripts/heavy-slot.sh`](../../scripts/heavy-slot.sh) ([local-test-setup.md](local-test-setup.md#heavy-runs)).

## Jobs

| Job | Steps |
|---|---|
| `checks` | on a push, fail unless the SHA is an ancestor of `origin/dev`; gitleaks (pinned version + sha256); actionlint and zizmor (digest-pinned images, `--min-severity medium`) over `.github`; `biome check --error-on-warnings`; `turbo run typecheck`; `typecheck:scripts`; `lint:types`; `solve:issues:test`; [`scripts/test-repo-contracts.sh`](../../scripts/test-repo-contracts.sh); warn-only `pnpm audit --prod --audit-level=high`; Go bridge `go vet`, `go test -race`, `govulncheck`, static-link check; `docker buildx bake default` tagged `squad-ci/<image>:<sha>` and [`scripts/smoke-test-images.sh`](../../scripts/smoke-test-images.sh); the backup/restore round trip ([`scripts/test-backup-restore.sh`](../../scripts/test-backup-restore.sh)); Stryker on `packages/shared-config` only when it changed since the newest green `ci` run on `master` (always on a dispatch or when there is none), not since the push's `before` commit: a run cancelled by the next push never tested its commits ([`scripts/ci-mutation-gate.test.ts`](../../scripts/ci-mutation-gate.test.ts)) |
| `test` | Postgres and Redis service containers (the digests `infrastructure/docker/compose.stand.yml` deploys, on tmpfs, `fsync` off, CPU/memory capped); applies the migrations, then `pnpm test:cov` one package suite at a time (`PNPM_WORKSPACE_CONCURRENCY: '1'`; two at once held the shared slice at its limits, #211) between two [pressure snapshots](#pressure-report), then `pnpm test:scripts`, and writes the [weapon icon coverage](../components/web/game-assets.md#coverage-report) of the frozen snapshot into the run summary |
| `web-e2e-mocked` | `playwright install chromium` (cached in the runner user's Playwright cache), then `pnpm --filter @squad/web test:e2e:mocked`: the browser specs of `apps/web/e2e/mocked/` against a stub API and `next dev`, one worker, one retry. No Postgres, Redis or build. A failing spec prints its error in the job log; traces stay in the runner's workspace and are removed by the next checkout (CI keeps no artifacts) |

There are no shards, artifacts or gate job: each package's coverage thresholds apply to its whole suite inside `test:cov`. [`.github/actionlint.yaml`](../../.github/actionlint.yaml) declares the runner labels.

**Caches** (all on the host, outside the checkout): the pnpm store; Turbo's cache in `TURBO_CACHE_DIR=/var/lib/gha-ci/.cache/turbo`, whose entries unused for 7 days are pruned by [`.github/actions/setup-node-pnpm`](../../.github/actions/setup-node-pnpm/action.yml); the Go module and build caches; and Docker's BuildKit layer cache, shared with the deploy — the release images of a commit the stand already deployed are normally a cache hit. The `squad-ci/` images are removed at the end of `checks`, so the deploy's image pruning never sees them.

**Adding a package needs no registration.** `pnpm test:cov` is `turbo run test -- --coverage` over every package with a `test` script (the Go bridge excluded), and `pnpm lint:types` is the `lint:types` Turbo task; both are cached by their inputs in the runner's persistent Turbo cache, so CI re-runs only the packages a push affected. Neither does a script contract: `pnpm test:scripts` runs every `scripts/*.test.ts`. Only the shell suites of the git harness (branch guard, commit hygiene, `verify-done.sh`, the pre-push checklist with real gitleaks, the migration lint) are listed, in the `SUITES` of `scripts/test-repo-contracts.sh`, which runs all of them and lists every failure at the end.

**`pnpm test:scripts` is deliberately unconditional and uncached** (77 to 134 s per run on master, 2026-10-27, [#294](https://github.com/seregatipich/squad-admin-panel/issues/294)). It is a plain `tsx --test` script, not a Turbo task, and its tests read most of the tree: `env-docs.test.ts` scans every non-test source under `apps/`, `packages/`, `infrastructure/` and `scripts/` plus `docs/`, `README.md` and `.env.example`; `images.test.ts` and `toolchain.test.ts` read the runtime imports and tests of `apps/api`, `apps/workers` and `packages/*`. A push that touches only app code can therefore break it, so a path-based `if:` would hide regressions, and a Turbo root task with a complete `inputs` list would have hit on about 9 % of master pushes between 2026-10-17 and 2026-10-27 (about 10 s per run on average, no wall-clock gain while `checks` is the longer job). Before caching it, prove the input set complete: run the suite once under `strace -f -qq -e trace=openat,openat2,statx,newfstatat,readlink,execve`, require every repository path read outside `node_modules` and the tests' temporary roots to match a declared glob, and check that touching one file per glob changes the task hash (`turbo run //#test:scripts --dry=json`).

## Pressure report

The `test` job brackets `pnpm test:cov` with [`scripts/ci-pressure-snapshot.sh`](../../scripts/ci-pressure-snapshot.sh) to make a stalled test (a 5 s timeout on a file that takes 2 s alone, `Timeout waiting for worker to respond`; [#211](https://github.com/seregatipich/squad-admin-panel/issues/211)) diagnosable. The step *Report the pressure during the test suites* runs even when the suites fail and prints, for the window of the suites, the before, after and delta of:

- the runner slice (found from `/proc/self/cgroup`, so it is the slice of whichever runner ran the job): `memory.events` (`high` counts reclaim throttling at MemoryHigh, `max`/`oom_kill` the hard cap), `cpu.stat` (`nr_throttled`, `throttled_usec` against the CPU quota) and the `total=` stall times of `memory.pressure`, `cpu.pressure` and `io.pressure`;
- the whole host: `/proc/pressure/{cpu,memory,io}`, which also covers the job's service containers and the deploy's image builds outside the slice.

Stall times are in microseconds and also shown as a share of the window. A large `cgroup.memory.pressure.full_total_us` or `memory.events.high` delta in a red run points at the slice's memory limit; `throttled_usec` at its CPU quota; host pressure with a quiet slice at something outside it. The counters are read only (see the [cgroup v2](https://docs.kernel.org/admin-guide/cgroup-v2.html) and [PSI](https://docs.kernel.org/accounting/psi.html) docs) and both steps end in `|| true`, so they never fail the job; `scripts/ci-pressure-snapshot.test.ts` covers the script and that wiring.

## A red run

```bash
gh run list --branch master --workflow ci.yml --limit 1 --json databaseId,conclusion
gh run view <run-id> --log-failed          # logs of the failing step
gh run rerun <run-id> --failed             # rerun only the failed job (a flake, a runner restart)
gh workflow run ci.yml --ref dev           # check a dev commit before promoting it
```

Fix a real failure forward on `dev`. A job that stays `queued` means a runner is offline or stalled: `systemctl status 'actions-runner-*'` and `journalctl -t runner-maintenance` on the stand host (see "A runner that is online but takes no jobs" above), then reinstall it if needed ([deployment.md](../operations/deployment.md#runners)).

**Dependabot branches.** Dependabot opens pull requests against `dev`, and no workflow runs on them, so such a PR must not be merged from the GitHub UI (that would deploy the stand untested). Verify and land it through a work branch:

```bash
gh workflow run ci.yml --ref dependabot/<ecosystem>/<name>
git switch -c chore/<slug> origin/dev
git merge origin/dependabot/<ecosystem>/<name>
# merge into dev, push, promote and verify as CLAUDE.md describes, then close the Dependabot PR
```

Merge only when the dispatched `ci` is green. A major bump of the runtime or a datastore (`node`, `postgres` or `redis` image, `zod`) needs a human decision and a rollback note, not just a green run.

## Pins and supply chain

- Every remote `uses:` (workflows and the local composite action) is pinned to a 40-hex commit SHA; zizmor and actionlint enforce this and the rest of the workflow hygiene.
- Every `actions/checkout` sets `persist-credentials: false` (zizmor's `artipacked` audit fails the run otherwise), and the CI service images use the stand's digests ([`scripts/toolchain.test.ts`](../../scripts/toolchain.test.ts)).
- Pins Dependabot cannot follow are bumped by hand with their checksum: `GITLEAKS_VERSION`/`GITLEAKS_SHA256`, the actionlint and zizmor image digests, `govulncheck@v1.7.0`, `RUNNER_VERSION`/`RUNNER_SHA256` in `install-ci-runner.sh`, and `RNSQUADJS_SHA` in `infrastructure/docker/rnsquadjs.Dockerfile`.

## Type-aware lint

`pnpm run lint:types` runs typescript-eslint with type information over `src` of `apps/api`, `apps/web`, `apps/workers` and `packages/*` as a cached Turbo task, four packages at a time (`PNPM_WORKSPACE_CONCURRENCY` overrides), zero warnings. It runs after `typecheck` because it needs the declaration output, and catches what Biome does not (floating promises, async timer callbacks, non-exhaustive `switch`, `any` from `JSON.parse`). Rules and the suppression policy: [code-style.md](code-style.md#type-aware-lint-typescript-eslint). A cold run of one package takes one to six minutes, so the pre-push checklist does not run it; run it locally with `pnpm run lint:types` or `pnpm --filter <pkg> exec eslint src`.

## Local pre-check

The lefthook `pre-push` hook runs [`scripts/pre-push-checklist.sh`](../../scripts/pre-push-checklist.sh) before every push **that updates `dev`**; work-branch pushes and the `dev`→`master` promotion skip it. It checks only what the branch changed, but it never skips a step that applies to the diff: a step it cannot run (no database, no gitleaks) blocks the push instead of passing with a warning, because a push that ran only Biome and gitleaks let a build change reach the stand untested on 2026-10-27. It starts by putting the Node that `engines.node` declares first on `PATH` (`$HOME/.local/node<major>/bin`, then nvm; agent sessions and git hooks run non-login shells that never read the profile), and only one checklist runs per host at a time (a `flock` on `/tmp/squad-prepush.lock`, `PREPUSH_LOCK` overrides; a checklist started from inside another, as `test:scripts` does, does not wait for its parent), so parallel agent pushes queue instead of overloading the 8 cores. Any failed item blocks the push (bypass in an emergency with `git push --no-verify`). In order:

1. `git fetch origin dev` (offline, the local `origin/dev` ref is used as is). "Changed" below is measured from the merge base with `origin/dev`.
2. `biome check --error-on-warnings` over the source tree; fix with `pnpm exec biome check --write <file>`.
3. gitleaks over `origin/dev..HEAD` (the push fails when `gitleaks` is not installed).
4. `turbo run typecheck` and `turbo run lint:types` (type-aware ESLint) for the changed packages and their dependents; `pnpm typecheck:scripts` when a `scripts/**/*.ts` file or `scripts/tsconfig.json` changed (no database).
5. Tests of the changed packages only. Suites that need `DATABASE_URL`/`REDIS_URL` run against `DATABASE_URL` or a database provisioned for the worktree (see [local-test-setup.md](local-test-setup.md)); when none can be provisioned the push fails. For `apps/api`, the touched test files run against the database, and any change under `apps/api` also runs the service-free half in full (`pnpm --filter @squad/api test:unit`, see [testing.md](testing.md#tier-1-unit)).
6. `pnpm test:scripts` when `scripts/`, `infrastructure/` or `.github/` changed; for any other non-empty diff only `env-docs`, `images` and `toolchain` (`pnpm exec tsx --test`, about 18 s, no database), the suites that read the whole tree: an undocumented `process.env` read or an undeclared runtime import would otherwise first fail in master `ci` ([#295](https://github.com/seregatipich/squad-admin-panel/issues/295)).

At most two affected-package suites run at a time (`PREPUSH_TURBO_CONCURRENCY`, default `2`). `FULL=1 bash scripts/pre-push-checklist.sh` runs the full gate (full typecheck including `typecheck:scripts`, build, `test:scripts`, `test:cov`, mutation tests). Not run locally: the Go bridge (Linux only: `go vet ./... && go test -race ./...`) and image builds. The branch model is enforced independently by the git-guard hooks ([agent-harness.md](agent-harness.md)).

git opens the SSH connection to GitHub before the hook runs, and GitHub closes it after about 6 idle minutes; behind the per-host lock the checklist often runs longer. A push over SSH therefore needs keepalives: `git config core.sshCommand "ssh -o ServerAliveInterval=30 -o ServerAliveCountMax=10"` (`git-guard doctor`, and with it `verify-done.sh`, warns without one). `git push` exiting 141 right after a green checklist means the session was lost and nothing was pushed: set it and push again ([#298](https://github.com/seregatipich/squad-admin-panel/issues/298)).
