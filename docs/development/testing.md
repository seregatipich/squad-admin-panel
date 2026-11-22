# Testing

Unit and integration tiers gate every change (pre-push checklist, then `ci` on `master`). The live-stack e2e tier is a manual post-deploy check that no workflow runs; the mocked browser tier runs in the `web-e2e-mocked` job of `ci`. Test database and Redis provisioning: [local-test-setup.md](local-test-setup.md).

## Tiers

### Property-based

`@fast-check/vitest` suites live in `test/property/` of `@squad/web`, `@squad/shared-config` and `@squad/api` (`@squad/api`: audit hash-chain integrity across random batches, `removeBanLines` surgery over random `Bans.cfg` files, the `config_versions` snapshot invariant of config writes). They run with the normal `test` task.

### Tier 1: unit

Pure functions, parsers, validators, reducers; Vitest and `go test -race`; fakes and in-memory runners.

```bash
pnpm turbo run test        # every package; DB/Redis-backed suites need the services
pnpm turbo run test:unit   # only suites that need no services
```

`test:unit` exists in `@squad/shared-config`, `shared-types`, `diag`, `bridge-client`, `chat-ingest`, `steam-api`, `db` (its script unsets `DATABASE_URL`/`TEST_DATABASE_URL` so database suites skip with a warning) and `@squad/api` (a computed subset, below). Workers have none: their contract tests connect to Postgres and Redis. The Go bridge's `test:unit` needs Linux with `go` (it skips elsewhere and fails under `CI` rather than skipping; `apps/bridge/scripts/test-unit.sh`).

**The API's service-free set.** `pnpm --filter @squad/api test:unit` runs [`vitest.unit.config.ts`](../../apps/api/vitest.unit.config.ts) (no `globalSetup`). Membership is computed by [`vitest.test-sets.ts`](../../apps/api/vitest.test-sets.ts): a test file is in the service set when its source, or a test-support file it imports transitively (under `apps/api/test/` or `packages/db/test/helpers/`), names `buildIntegrationApp`, `reusePublicSchema`, `createDatabaseClient`, a `describeIf*` gate, `DATABASE_URL`, `REDIS_URL`, `hostDbUrl` or `ensureWorkerDatabase`; every other file is in the unit set. The match is deliberately over-inclusive. `apps/api/test/test-sets.guard.test.ts` pins that every file is in exactly one set. A unit-set test must stay service-free; using the harness moves it to the service set by itself. The full suite's global setup builds a migrated template database, so even a DB-free file needs Postgres under plain `pnpm --filter @squad/api test`.

**Gating suites that need a service.** Use `describeIfDb`, `describeIfRedis` or `describeIfDbAndRedis` from [`packages/db/test/helpers/describe-if.ts`](../../packages/db/test/helpers/describe-if.ts) (relative import), never a local `DATABASE_URL ? describe : describe.skip`. Without the variable the suite skips locally with a `[skipped]` line and fails at collection when `CI` is set, so a job whose service did not start cannot go green. Every worker or package test file that opens its own Postgres or Redis connection must import the gate (`scripts/toolchain.test.ts`; `contract.test.ts` files are exempt). A skipped suite must not touch a service at collection time: module-scope `new Redis(` uses `lazyConnect: true`. Worker setup never invents a `REDIS_URL`, so the Redis gate skips locally unless you export one (`scripts/toolchain.test.ts`). `apps/workers/test/_shared/` is a hashed input of every `test` task in `turbo.json` (`scripts/toolchain.test.ts`).

### Tier 2: integration

Real Fastify via `inject()` or HTTP, fake bridge, ephemeral Postgres/Redis; proves auth, RBAC, audit, validation and WS plumbing without a Squad container.

```bash
pnpm --filter @squad/api test
```

### Operational script checks

`pnpm test:scripts` is a sequential suite for the management scripts (`bootstrap`, `install-host-bridge`, `deploy-stand`, `deploy-release`, `rebuild`, `restore`, `uninstall`, `verify-bridge`, `pre-push-checklist`, `new-test-db`, ...), one file per script in `scripts/`: preflight and fail-closed boundaries on temporary copies with host commands replaced by logging stubs, the real length-prefixed protocol of `verify-bridge` over a temporary Unix socket, and `verify-audit-chain.ts` plus the real `audit_log` triggers against temporary databases. Shared scaffolding: `scripts/test-helpers/ops.ts`. Every `scripts/*.test.ts` runs; a new file needs no registration. Files run with `--test-concurrency=1` because each script call is limited to 60 s, a hang guard (a run takes about 2 s alone). The suite needs PostgreSQL and Redis; the audit part tolerates a missing database only outside CI.

```bash
DATABASE_URL=<isolated-postgres> TEST_DATABASE_URL=<isolated-postgres> \
REDIS_URL=<isolated-redis> TEST_REDIS_URL=<isolated-redis>/15 pnpm test:scripts
```

`scripts/pre-push-checklist.sh` runs it last, in full when the branch changes `scripts/`, `infrastructure/` or `.github/` against `origin/dev` (a push is blocked when no database can be provisioned; `FULL=1` always runs it; any other change runs only `env-docs`, `images` and `toolchain`, which need no database; see [Git hooks](local-development.md#git-hooks)). TypeScript under `scripts/` has its own `scripts/tsconfig.json`, which turbo's `typecheck` does not cover: `pnpm typecheck:scripts` checks it (it resolves `@squad/*` to `src` through the `development` condition, so it needs no build), and the pre-push checklist and the `ci` `checks` job run it ([#296](https://github.com/seregatipich/squad-admin-panel/issues/296)).

### Repository contract tests

`scripts/infra.test.ts` (the configuration `docker compose config` renders for both deployments with fake variables: hardening, networks, Docker secrets, the one workers image and the stand-versus-install differences; and the Caddyfile, parsed; the rendered suites are skipped without Docker Compose), `scripts/images.test.ts` (Dockerfiles) and `scripts/toolchain.test.ts` (pnpm policy, CI service images, worker test setup) assert the hardening, pinning and dependency invariants. They need no services and run with `pnpm test:scripts`. `bash scripts/test-repo-contracts.sh` runs the shell suites that need real git or gitleaks (git-guard, commit hygiene, verify-done, pre-push checklist, migration lint).

A change under `infrastructure/` is checked here, not by the API suite. No test pins prose in `docs/` beyond `scripts/env-docs.test.ts` (every `process.env` read must be documented in `docs/operations/environment-variables.md` or a component `configuration.md`).

### Tier 3: end-to-end

Drives the live panel over HTTPS with the real bridge, a real Docker container and a booted Squad. **Manual and post-deploy: no workflow runs it.** The 11 files under `apps/api/test/e2e/` need a live panel, Docker, the real bridge and an Owner session cookie. Without `PANEL_TEST_COOKIE` and `PANEL_TEST_URL` the `describe.skipIf` guards skip silently, so a green run proves nothing unless the output shows executed tests. Run it against the development stand after a deploy that touches install/start/stop, the bridge RPC surface or config writes, and put the result in the completion evidence. Steam OpenID cannot be exercised, so tests authenticate with the cookie.

```bash
export PANEL_TEST_URL=https://squad-panel.lan
export PANEL_TEST_COOKIE=<owner session cookie>
pnpm --filter @squad/api test:e2e
```

[`install-lifecycle.e2e.test.ts`](../../apps/api/test/e2e/install-lifecycle.e2e.test.ts) covers create, install (real `depot_update`), start, RCON connect, config save, stop, delete (2-3 min); [`bridge-rpc.e2e.test.ts`](../../apps/api/test/e2e/bridge-rpc.e2e.test.ts) covers success and forbidden paths of every allowlisted method. `vitest.e2e.config.ts` is serial with a 15 min timeout.

Browser flows that need no live stack have Playwright specs against a mocked API in `apps/web/e2e/mocked/`; the `web-e2e-mocked` job of `ci` runs them on every `master` push: `pnpm --filter @squad/web test:e2e:mocked` (once: `pnpm --filter @squad/web exec playwright install chromium`). See [web](../components/web/README.md#testing).

## Coverage

Every TS package with a `vitest.config.ts` has a `coverage.thresholds` block (floors, not targets; ratchet upward). Except `@squad/web` and `@squad/workers`, they build it with `packageTestConfig(thresholds, overrides)` from the shared [`.config/vitest.shared.ts`](../../.config/vitest.shared.ts), which holds the shared defaults (`clearMocks: false`, `exclude`, 10 s timeout, the v8 coverage block); `FULL_COVERAGE` is the 100 % floor of `@squad/shared-config`, `@squad/shared-types`, `@squad/bridge-client` and `@squad/worker-kit`. The Go bridge uses `go test -race`.

```bash
DATABASE_URL=<...> pnpm test:cov                                        # all packages
DATABASE_URL=<...> pnpm --filter @squad/api exec vitest run --coverage  # one package
```

CI runs `pnpm test:cov` unsharded in its `test` job ([ci.md](ci.md#jobs)). The numbers live in each package's `vitest.config.ts`. Web page tests are behavioural: every `page.tsx` has a `page.test.tsx` that renders the real page in happy-dom with a stubbed `fetch` and asserts loading, ready, empty and error states plus one interaction through the visible Russian text (template: `apps/web/src/app/(dashboard)/all-players/page.test.tsx`). Import-only smoke tests are not written.

## Adding tests

- New route: one positive integration test and one negative auth test. A permissioned route needs no registration; the permission matrix (`apps/api/test/security/permission-matrix.*`) probes the real route table (403 without the permission). A handler that adds its own 403 goes into `HANDLER_FORBIDDEN_ROUTES` in `permission-matrix.shared.ts`.
- New bridge RPC method: a Go validator unit test plus a `bridge-rpc.e2e.test.ts` case for success and forbidden paths. Install/start/stop changes update `install-lifecycle.e2e.test.ts`.
- New event type: a producer unit test plus a consumer test that exercises idempotency.
- New `sql.raw(...)` / `.unsafe(...)` in `apps/api/src` or `packages/db/src`: confirm the argument cannot carry request data, then add it with the reason to `REVIEWED_SITES` in `apps/api/test/security/sql-raw-allowlist.test.ts`; otherwise bind a parameter.
- Audit assertions: `assertAuditRow` takes a `targetId` or a `since` mark from `auditLogMark(h.db)` taken before the request, never the action alone.
- Seeding: `apps/api/test/helpers/seed.ts` (`seedPlayer`, `seedServer`, `seedRole`).

## Test isolation

API tests run against Postgres databases cloned from a once-migrated template, so a run never mutates a real database. `worker-setup.ts` gives each file its own database (cloned only when its source reads those variables, calls `hostDbUrl()` or builds a `reusePublicSchema` harness) and every `buildIntegrationApp()` clones one too. Redis has no default: `TEST_REDIS_URL` must name an isolated Redis, and `hostRedisUrl()` (`apps/api/test/integration/isolated-db.ts`) throws when unset because the harness flushes logical databases. `eval "$(bash scripts/new-test-db.sh <slug>)"` provisions a migrated `test_<slug>` database and a `TEST_REDIS_URL` with a database index in 8-15 chosen from the slug; the api harness uses that index as the base of its worker slots (`workerRedisDatabase` in `isolated-db.ts`), so two worktrees whose bases are at least `VITEST_MAX_FORKS` apart can run at once, otherwise give each its own stack with `COMPOSE_PROJECT_NAME` and `REDIS_HOST_PORT`. `scripts/prune-test-dbs.sh` removes databases of deleted worktrees. Details: [local-development.md](local-development.md#develop-and-run-tests-macos-or-linux).

Database-heavy package suites (`@squad/db` and the workers `automation`, `event-partition`, `log-ingest`, `rcon`, `role-expirer`, `scheduler`) run files in parallel, each Vitest slot on its own clone of one migrated template: `setupPackageTemplateDatabase()` (`packages/db/test/helpers/package-template.ts`) in `globalSetup`, then `clone-per-worker.ts` points `DATABASE_URL`/`TEST_DATABASE_URL` at `<template>__w<VITEST_POOL_ID>`. Teardown drops the template and clones; the next run sweeps leftovers of a crashed one. Worker packages also use `apps/workers/test/_shared/redis-per-worker.ts`: each slot gets a Redis logical database 1-7 (0 is the local stack, 8-15 the API suite) through `REDIS_URL`, `TEST_REDIS_URL` and `TEST_REDIS_DB`. `worker-ban-sync` has no database of its own; its DB-backed files use uniquely named rows they delete afterwards. `VITEST_MAX_FORKS` (default 4) bounds slots, clones and connections.

Upgrade tests build a database at their own point of the chain with `createIsolatedPackageTestDatabase(url, ns, { throughMigration: '<tag>' })`. Every 16th journal entry is kept as a migrated checkpoint database `sqsnap_<UTC day>_<index>_<hash>`, the hash covering every migration up to it and the day there because migrations create date partitions around `now()`: a build clones the newest checkpoint before its tag and applies at most 16 migrations, and builds a missing checkpoint first under an advisory lock (into `<name>_b`, renamed when complete). A checkpoint is reused by every run and checkout on the same server that day, never by a changed chain, and the first build of a later day drops it (about 20 MB each).

Module isolation is the other cost of a run: a Vitest worker that gives every file a fresh module graph imports the application, the schema and the DOM environment again for each of them, which was most of the CPU of the `@squad/api`, `@squad/web`, `@squad/workers` and `@squad/db` suites. Each of their configs therefore splits the test files into two projects by reading their source: a file runs with `isolate: false`, sharing the module graph of its Vitest worker, unless it matches the package's isolation pattern (`vi.mock`, `vi.doMock`, `vi.unmock`, `vi.resetModules`, `vi.hoisted`, `vi.importActual`; the node packages also `vi.stubGlobal`, `vi.stubEnv`, `process.env.X =` and `process.exit`) or is named in `LEAKS` in `apps/api/vitest.config.ts`. Those files run in the isolated project, so a new test needs no registration. The projects are `shared` and `isolated` in `@squad/api` and `@squad/web` (in the web config the isolated one runs after the shared one, `sequence.groupOrder`: mixed in the same workers the split cost more CPU than it saved), `db` and `db-isolated` in `@squad/db`, and `<worker>` and `<worker>-isolated` in `@squad/workers` (select both with `--project '<worker>*'`; `clan-priority-expirer` stays one isolated project). `vitest run <file>` and `--coverage` work as before: one run per package.

A file in a shared worker must leave nothing behind: reset module-level state in `beforeEach`, restore what it patches, and never rely on running first or alone. Module state that cannot be reset (a once-per-process warning, planner statistics) belongs in `LEAKS` with the reason, or the file should mock or reset modules so the pattern isolates it. The config test of each package (`vitest-config.regression.test.ts`, `src/vitest-config.test.ts` in `@squad/web`) fails when a file that mocks a module lands in a shared project, so narrowing a pattern cannot go unnoticed.

In `@squad/web`, `next/navigation` is mocked once for every file by `src/test-setup.ts`, so a test never calls `vi.mock('next/navigation')` (which would send it to the isolated project). It imports `setPathname`, `setSearchParams`, `router` (`push`, `replace`, `refresh`, `back`, `forward`, `prefetch`), `redirect` and `notFound` from `src/test-navigation.ts`: the setters decide what the hooks return, the spies record calls, and everything is reset before each test. `redirect` and `notFound` do nothing until the test gives them an implementation (for example one that throws, like Next's).

### Vitest settings the suites depend on

- Each config reads `VITEST_MAX_FORKS` into top-level `maxWorkers` (the API config caps it at 8); `VITEST_POOL_ID` is the slot `1..maxWorkers`, and per-slot databases are keyed on it.
- `clearMocks: false` is set explicitly (Vitest 5 defaults it to `true`) because the suites record calls outside test bodies; `@squad/workers` sets it in every worker project of its `vitest.config.ts`. Packages without a `vitest.config.ts` (`@squad/chat-ingest`, `@squad/diag`, `@squad/steam-api`, `panel-bridge`) run on Vitest's defaults, `clearMocks: true` included.
- `@squad/shared-config` is the only package with mutation tests (`pnpm turbo run test:mutation --filter=@squad/shared-config`, score about 72, break threshold 70). `vitest.stryker.config.ts` excludes the tests that cannot run in Stryker's sandbox copy of the package (`test/bridge-go-parity.test.ts` reads `apps/bridge`).

### Harness lifetime

Build the integration harness once per file (`buildIntegrationApp()` in `beforeAll`, `h.cleanup()` in `afterAll`), never in `beforeEach`: each build clones a database and registers every route. Keep tests independent with unique fixtures (`testSteamId()`, generated names) and, where a test asserts over a whole table, reset exactly its rows in `beforeEach`. `harness-per-file.regression.test.ts` enforces it.

### Waiting in tests

Never sleep for a fixed time; wait for the thing itself.

- Something should happen: `vi.waitFor(() => expect(...))`, or await the event. When a boolean probe is easier than an assertion, use the shared `waitFor(probe, timeoutMs, intervalMs)`: `test/helpers/wait-for.ts` in `apps/api`, `test/_shared/wait-for.ts` in `apps/workers` (which also has `waitForValue(probe, accept, timeoutMs, intervalMs)` to wait for and return rows). Both throw `condition not met in time` and work under fake timers. Never declare a local `waitFor`; pass the file's timeout as an explicit argument instead, so load-sensitive timing is tuned in one place.
- Nothing should arrive on a WebSocket: `wsRoundTrip(ws)` (`test/helpers/ws-round-trip.ts`) resolves after the server has flushed queued frames; for several sockets use a broadcast sentinel (`flushLiveBus` in `media-uploaded-live.test.ts`).
- Nothing should be written to `audit_log`: fire one more audited request and wait for its row (writes are serialised on the hash chain).
- A request parked on a lock: `waitForBlockedBackendOn(h.url, timeout, count)` in `test/helpers/row-lock.ts` (own connection); `raceAgainstOpenTransaction` takes the same `minBlocked`.
- A 409 before anything is claimed: assert the unchanged state right after the reply.
- Web component tests: after awaiting an element that renders before its data (a dialog, a header, a button), assert fetched content with `await findBy*` / `waitFor`, never a synchronous `getBy*` / `queryBy*` or a spy-call count read right after; a `useEffect` side effect (a `setInterval` registration, an observer) is flushed by React in a later task than the DOM it accompanies, so wrap it in `waitFor`. Do not use `retry` to hide a race. To chase a flake, loop the one test (`vitest run -t <name> --repeats 100`; Vitest 5 has no `--repeat`) and capture the message with `--reporter=json --outputFile`.
- Redis TTLs and idle times use Redis's clock: poll for the effect. Timers in code under test: `vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })` and `advanceTimersByTimeAsync`.

### Shared-table scoping

Files sharing a worker's clone can still corrupt each other: `update(players).set({ roleId: null })` without a test-ID filter strips the Owner role from every other test. So:

- Test players use steam ids from the reserved range `76561197999000000`-`76561197999999999` via `testSteamId(suffix)` (`./helpers/snapshot-restore.js`; suffix 0-999999, throws otherwise).
- A test that must mutate `panel_meta.first_owner_claimed` or clear the Owner role uses `snapshotLiveOwnerState` in `beforeAll`, `maskLiveOwners` in `beforeEach` and `restoreLiveOwners` in `afterEach` (`apps/api/test/helpers/snapshot-restore.ts`).
- `apps/api/test/test-isolation.regression.test.ts` greps test files for unguarded `delete(players)` / `update(panelMeta)` and fails the suite; a file using `createIsolatedSchema()` may be added to its exclusion list.

## Linters and type checkers

Part of the suite. Pre-commit runs Biome on staged files and `gofmt -s` plus `go vet` on staged bridge files; the pre-push checklist runs Biome and typechecks changed packages and their dependents; CI runs everything in full ([Git hooks](local-development.md#git-hooks)).

```bash
pnpm exec biome check .
pnpm turbo run typecheck                                # TS strict + `go build` on the bridge
pnpm typecheck:scripts                                  # scripts/*.ts; not part of turbo, run by pre-push and ci
cd apps/bridge && GOOS=linux GOARCH=amd64 go vet ./...
```

Every package's `typecheck` is one incremental `tsc -p tsconfig.json` over `src`, `test` and `*.config.ts` (`@squad/web`: `next typegen && tsc --noEmit` over `src`, `test`, `e2e` and its configs); `build` emits `src` alone through `tsconfig.build.json` (`dist/<worker>/` for `@squad/workers`). Build info goes to the git-ignored `.cache/typecheck.tsbuildinfo`, the default Turbo output of `typecheck` (the Go bridge writes none, so Turbo warns about it). The pair is described in [conventions.md](conventions.md#config-files).

### Quality ratchet

`scripts/quality/ratchet.ts` measures the structure of `apps/api/src`, `apps/workers/src`, `apps/web/src` and `packages/*/src` (tests, `packages/db/drizzle` and the generated files listed in the baseline excluded): runtime import cycles, unused exports, files and dependencies (knip, [`.config/knip.json`](../../.config/knip.json)), functions above Biome cognitive complexity 15, duplicated blocks of 10 lines or more (jscpd, [`.config/jscpd.json`](../../.config/jscpd.json)), files above 400 lines and explicit `any`. Existing debt does not fail it; a change that adds to it does.

```bash
bash scripts/heavy-slot.sh pnpm quality --changed origin/dev   # exit 1 lists each regression
bash scripts/heavy-slot.sh pnpm quality --report               # totals per metric
bash scripts/heavy-slot.sh pnpm quality --report --write       # refresh .config/quality-baseline.json
```

`--changed <ref>` measures the working tree and the merge base of `<ref>` and `HEAD` (extracted with `git archive`, installed offline from the pnpm store) and fails on: a new cycle; a new unused export, file or dependency; in changed files, a new function above 15 or a higher score of one already above it (functions are keyed by file and the text of their first line, so edits above them do not count), a new duplicated block, a file that crossed 400 lines or grew while above it, and more `any` than at base. [`.config/quality-baseline.json`](../../.config/quality-baseline.json) records the totals the remediation programme drives down; refresh it with `--write` when they change. The rules are pinned by `scripts/quality-ratchet.test.ts`, which runs `--changed` on a fixture repository. Biome's `noImportCycles` is not used: over this scope it held about 9 GB for more than 25 minutes; knip finds the same cycles in seconds.

### Remediation verify-task

`scripts/remediation/verify-task.ts` is the deterministic verifier of one remediation subtask: it runs gates 1–11 of [plan.md section 3.5](remediation/plan.md) on the diff between the merge base of `--base` (default `origin/dev`) and `--head` (default `HEAD`), and writes the result file `state.ts verify <id> --result <file>` stores in `evidence.verify` (default `$TMPDIR/remediation-verify/<id>.json`). Run it in the checkout of the change (`--head` must be its `HEAD`, tracked files clean), as one heavy command:

```bash
bash scripts/heavy-slot.sh systemd-run --user --scope -p MemoryMax=3G --quiet \
  pnpm exec tsx scripts/remediation/verify-task.ts T04 --out /tmp/T04.json   # exit 0 passed, 1 a gate failed, 2 usage
node scripts/remediation/state.ts verify T04 --result /tmp/T04.json
```

The result is `{ taskId, base, head, passed, durationMs, gates: [{ id, name, status: pass|fail|not_applicable, command?, output? (last 2000 chars), details? }] }`; every gate runs even after one failed. Each gate is one module in `scripts/remediation/gates/`:

| Gate | Fails when |
|---|---|
| 1 scope | a changed path is outside the task's `allowed_paths` |
| 2 protected paths | a path `scripts/protect-tests-hook.ts` protects (same `decide()`, so one list) or a coverage threshold in a Vitest/Stryker config changed, unless `protected_exceptions` lists it |
| 3 test integrity | a pre-existing test file was deleted or renamed, a test file gained `.skip`/`.only`/`.todo`/`t.Skip` markers, a pre-existing test file lost assertions, or changed test files hold fewer test cases (removals under `protected_exceptions` allowed) |
| 4 fail before, pass after | a new test file passes on base (run in a temporary `git worktree add --detach` of the base, installed offline, only the new test files copied in) or fails on head (a task noted `characterization: <reason>` pins existing behaviour before a refactor, so its tests only have to pass on head); runner: `tsx --test` for `scripts/*.test.ts`, `go test -run` for `apps/bridge/**_test.go`, the package's `vitest run` otherwise |
| 5 no flakiness | a new test file fails any of 3 consecutive runs on head |
| 6 diff budget | added non-test lines or production files with additions exceed `diff_budget`; tests, docs, generated files and `packages/db/drizzle/**` excluded, deleted lines never count |
| 7 typecheck and Biome | `turbo run typecheck` of the touched packages, `typecheck:scripts`, `biome check` of the changed files, or `go vet`/`go test -race` of a changed bridge fails |
| 8 quality ratchet | `scripts/quality/ratchet.ts --changed <base>` reports a regression (not applicable when no measured source or `package.json` changed) |
| 9 diff coverage | a changed line, function or branch under `<package>/src/` is not covered by `vitest related` (coverage-final.json against `git diff -U0`), or a changed bridge `.go` line by `go test -coverprofile` |
| 10 mutation | Stryker, scoped to the changed line ranges, leaves a `Survived` or `NoCoverage` mutant; only `packages/shared-config`, the one package with mutation tests, otherwise not applicable |
| 11 secrets | gitleaks with `.github/gitleaks.toml` finds a secret in `base..head` |

Gate 12 (green `ci` on the promoted sha) is the orchestrator's. Every child process runs without the inherited `GIT_*` variables and `NODE_TEST_CONTEXT`. The fixture tests are `scripts/remediation-verify-task.test.ts`: one violating and one clean fixture repository per gate, with Stryker and the typecheck commands stubbed.

### Turbo caching

- `build` hashes the package except test files and test-only configs; the same list leaves out `@squad/db`'s `drizzle/` and `drizzle.config.ts` and `@squad/web`'s test setup, so a test-only edit or a new migration does not rebuild dependents.
- `test`, `test:unit` and `test:integration` hash the package plus `.config/vitest.shared.ts`, `packages/db/test/helpers`, `apps/workers/test/_shared` and `packages/db/drizzle`, and depend on `^build`. Only `@squad/workers` also depends on its own `build` (contract tests start `dist/<worker>/index.js`), through its root `"@squad/workers#test"` entry; other suites resolve `@squad/*` to source through the `development` export condition. A package whose tests execute `dist/` needs such an entry too.
- The other package-specific entries in the root `turbo.json`: `@squad/api#typecheck` (also waits for `@squad/worker-kit#build`) and `@squad/web#build` (hashes `API_URL`). There is no per-package `turbo.json` ([conventions.md](conventions.md#config-files)).

## Definition of "fixed"

The covering test is in the right tier and passes locally, and `ci` is green on the promoted `master` tip. For install/start/stop, bridge RPC or config-write changes, also run the e2e tier by hand against the stand and report what it executed.
