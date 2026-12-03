# Testing

Unit tiers gate every change (the pre-push checklist, then `ci` on `master`); the mocked browser tier runs in the `web-e2e-mocked` job of `ci`. There is no database, queue or game server in this repository, so no test needs a service: everything runs on the host with Node 26.

## Tiers

### Unit and component tests (Vitest)

Pure functions, parsers, validators, reducers and rendered pages; fakes and stubbed `fetch`. `@squad/web`, `@squad/api-client`, `@squad/shared-config` and `@squad/shared-types` each have a `vitest.config.ts`.

```bash
pnpm --filter @squad/web exec vitest run <path>   # one file; prefer it over a whole package
pnpm turbo run test                               # every package (builds the libraries it depends on)
```

Property-based suites (`@fast-check/vitest`) live in `test/property/` of `@squad/web` and `@squad/shared-config`.

Web page tests are behavioural: every `page.tsx` has a `page.test.tsx` that renders the real page in happy-dom with a stubbed `fetch` and asserts loading, ready, empty and error states plus one interaction. A file runs under `// @vitest-environment happy-dom` unless it says why it needs `jsdom`.

### Contract with the backend

`apps/web/src/lib/api-contract.test.ts` checks every route and query key the web app calls against the backend's `api-contract.json` (a call garnison-backend does not have fails the test), and `apps/web/test/live-bus-parity.test.ts` pins the live-bus frames the web client expects. Changing the backend contract means updating these in the same change.

### Mocked browser specs (Playwright)

Browser flows run against a stub API in `apps/web/e2e/mocked/`: `next dev` plus `e2e/mocked/stub-api.mjs`, which answers only the session lookup; every other request is mocked per test with `page.route`. The `web-e2e-mocked` job of `ci` runs them on every `master` push.

```bash
pnpm --filter @squad/web exec playwright install chromium   # once
pnpm --filter @squad/web test:e2e:mocked
```

The first visit to each page compiles it under `next dev`, hence the long per-test timeout in `playwright.mocked.config.ts`. See [web](../components/web/README.md).

### Repository tooling tests

`pnpm test:scripts` runs every `scripts/*.test.ts` with Node's test runner, sequentially: the deploy scripts against stand-ins for Docker and curl (`deploy-stand`, `deploy-release`, `deploy-workflow`), the compose files and Caddyfile (`infra`), the Dockerfiles (`images`), the toolchain policy (`toolchain`), the pre-push checklist, the dev launcher, the quality ratchet and the remediation state tools. They drive shell scripts and need a Linux shell with `bash`, `rsync` and `git` (on Windows, WSL).

`bash scripts/test-repo-contracts.sh` runs the shell suites of the git harness (branch guard, commit hygiene, issue-skill hook, completion verifier, the pre-push checklist with real gitleaks); it needs `gitleaks` on `PATH`.

`scripts/env-docs.test.ts` is the only test that pins documentation: every `process.env` read must be documented in `docs/operations/environment-variables.md` or a component `configuration.md`, and every documented variable must be read by something.

## Coverage

Every package with a `vitest.config.ts` has a `coverage.thresholds` block (floors, not targets; ratchet upward). `@squad/shared-config`, `@squad/shared-types` and `@squad/api-client` build theirs with `packageTestConfig(thresholds, overrides)` from the shared [`.config/vitest.shared.ts`](../../.config/vitest.shared.ts); `@squad/web` has its own.

```bash
pnpm test:cov                                        # all packages with coverage
pnpm --filter @squad/web exec vitest run --coverage  # one package
```

CI runs `pnpm test:cov` in its `test` job ([ci.md](ci.md#jobs)). `@squad/shared-config` is the only package with mutation tests (`pnpm turbo run test:mutation --filter=@squad/shared-config`, break threshold 70), run by `ci` when the push changed it.

## Adding tests

- **Every change is covered by tests**; a bug fix carries a regression test that fails without the fix. Never skip, disable or weaken a test to get green.
- A new page or component: a rendered test in the real design system with the stubbed `fetch`; a new backend call also needs its route in `api-contract.json`'s coverage (the contract test fails otherwise).
- A new user-visible string is Russian; a test that matches text matches the Russian text.
- A new infrastructure file or workflow change: the matching suite among `infra`, `images`, `deploy-*` and `toolchain`.

## Test isolation (web)

Each Vitest config splits its files into a `shared` project (`isolate: false`: files share a worker's module graph, saving the import cost per file) and an `isolated` one for the files that replace or reload a module (`vi.mock`, `vi.doMock`, `vi.resetModules`, ...), which run after it. A file in a shared worker must leave nothing behind: reset module-level state in `beforeEach`, restore what it patches, and never rely on running first or alone.

`next/navigation` is mocked once for every file by `src/test-setup.ts`, so a test never calls `vi.mock('next/navigation')`; it imports `setPathname`, `setSearchParams`, `router`, `redirect` and `notFound` from the setup instead. `fetch` is reset for every file there too.

Each config reads `VITEST_MAX_FORKS` into `maxWorkers`. `clearMocks: false` is set explicitly (Vitest 5 defaults it to `true`) because the suites record calls outside test bodies.

### Waiting in tests

Never sleep for a fixed time; wait for the thing itself. Something should happen: `vi.waitFor(() => expect(...))` or await the event. In component tests, after awaiting an element that renders before its data, assert fetched content with `await findBy*` / `waitFor`, never a synchronous `getBy*` / `queryBy*`. Timers in code under test: `vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })` and `advanceTimersByTimeAsync`.

## Linters and type checkers

Part of the suite. Pre-commit runs Biome and gitleaks on staged files; the pre-push checklist runs Biome and typechecks changed packages and their dependents; CI runs everything in full ([Git hooks](local-development.md#hooks)).

```bash
pnpm exec biome check .
pnpm turbo run typecheck lint:types
pnpm typecheck:scripts      # scripts/*.ts; not part of turbo, run by pre-push and ci
```

Every package's `typecheck` is one incremental `tsc -p tsconfig.json` over `src`, `test` and `*.config.ts` (`@squad/web`: `next typegen && tsc --noEmit`); `build` emits `src` alone through `tsconfig.build.json`. `lint:types` is type-aware ESLint with `--max-warnings 0`.

### Quality ratchet

`scripts/quality/ratchet.ts` measures the structure of `apps/web/src` and `packages/*/src`: runtime import cycles, unused exports, files and dependencies (knip, [`.config/knip.json`](../../.config/knip.json)), duplicated blocks (jscpd, [`.config/jscpd.json`](../../.config/jscpd.json)), file length and cognitive complexity, against the committed baseline [`.config/quality-baseline.json`](../../.config/quality-baseline.json).

```bash
bash scripts/heavy-slot.sh pnpm quality --changed origin/dev   # exit 1 lists each regression
bash scripts/heavy-slot.sh pnpm quality --report               # totals per metric
bash scripts/heavy-slot.sh pnpm quality --report --write       # refresh the baseline
```

`--changed <ref>` measures the working tree and the merge base of `<ref>` and `HEAD` and fails on a new cycle, a new unused export, file or dependency, and, in changed files, a new function above the complexity limit or a new duplicated block.

### Remediation verify-task

`scripts/remediation/verify-task.ts` is the deterministic verifier of one remediation subtask; see the [remediation plan](remediation/plan.md) for the gates it runs.

### Turbo caching

- `build` hashes the package except test files and test-only configs, so a test-only edit does not rebuild dependents.
- `test`, `test:unit` and `test:integration` hash the package plus `.config/vitest.shared.ts` and depend on `^build`.
- `@squad/web#build` also hashes `API_URL`, which `next build` freezes into the rewrites. There is no per-package `turbo.json` ([conventions.md](conventions.md#config-files)).

## Definition of "fixed"

The covering test is in the right tier and passes, and `ci` is green on the promoted `master` tip. For a change observable in the browser, also open the page against a backend (or the mock mode) and report what you saw.
