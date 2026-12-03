# Contributor rules — squad-admin-panel

These rules are mandatory for every contributor and every coding agent (Claude Code, Codex, Gemini CLI, or any other). This file is the only rulebook: agents that do not load `CLAUDE.md` automatically (the root `AGENTS.md` points them here, to `.claude/CLAUDE.md`) must read it before making any change, and rules are edited here, never duplicated elsewhere. Procedures that would bloat this file live in `docs/development/` and are linked from "Where to find more" below.

## Branch model (HARD RULES)

- **`master` is the verified branch** (`origin/HEAD` → `master`): the only branch `ci` runs on, and the future source of production releases (production CD is not set up yet). It receives commits **only by fast-forward from `dev`** — never direct commits, never merges from work branches, never a branch base for new work.
- **There is no `main` branch. Never create, push, checkout, or target a branch named `main`.** If a tool, template, or CLI defaults to `main`, override it to `master`. If you encounter a `main` ref, do not build on it or merge into it — report it so it can be deleted.
- **`dev` is the integration branch, and every push to it deploys the development stand** (host and origin come from the `stand` environment, never from the code) within minutes, without running tests. All work lands in `dev` via merges from work branches. Never commit directly to `dev`.
- **Work branches are always created from an up-to-date `dev`**, never from `master`. Name them by intent: `feature/<slug>`, `fix/<slug>`, `chore/<slug>`, `docs/<slug>`, `refactor/<slug>`.

## Workflow (every task: issue, fix, feature, module)

The loop is: branch, implement with tests, merge into `dev`. Pushing `dev` and promoting to `master` are not part of it: they happen only when the owner asks. Gates are not repeated by hand — the pre-push hook is the local gate and `ci` on `master` is the authoritative one.

1. Sync and branch off `dev`:
   ```bash
   git fetch origin
   git switch -c feature/<slug> origin/dev
   ```
2. Implement with tests (see Testing policy). Commit locally as you go; the pre-commit hook runs Biome on what you stage. While iterating, run only the affected test files (`pnpm --filter <pkg> exec vitest run <file>`). Pushing the work branch is optional and gated by nothing.
3. Merge into `dev` — this repo uses **direct merges, not pull requests**. **Never merge red:** at this point the affected package's tests, `typecheck` and `biome check` must pass:
   ```bash
   git merge origin/dev                  # on the work branch: sync, resolve conflicts
   git switch dev && git pull origin dev
   git merge --no-ff feature/<slug>
   ```
   Do not run `pnpm test:cov`, a full `typecheck` or `biome check .` by hand first: the pre-push checklist covers what changed and `ci` covers the rest. 
4. Delete the merged work branch.

**Commits: few, whole, checked before they exist.** One commit per logical change, made after the affected tests, `typecheck` and Biome pass locally; a follow-up correction to an unpushed commit is `git commit --amend` (or `git reset --soft <base>` and one new commit), never a `fixup!`/`wip` commit. Progress and bookkeeping files ride with the code they describe: at most one state-only commit per push, and never a push of state alone. The `commit-hygiene` pre-push check enforces this ([agent-harness.md](../docs/development/agent-harness.md)).

## Testing policy (MANDATORY)

- **Every change must be covered by tests.** Code without tests is not done and must not be merged into `dev`.
- **Bug fixes must include a regression test** that reproduces the bug — failing before the fix, passing after it.
- **New pages and features must include tests that exercise them wired into the app**: a rendered page test with a stubbed `fetch`, and a mocked Playwright spec for a browser flow, not only unit tests of the helpers.
- Never skip, disable, `.skip`, or weaken existing tests to get CI green. Fix the code or fix the test's legitimate expectation.

## Definition of done

A task — issue, fix, feature, or module — counts as **done** only when ALL of the following hold: the work is merged into `dev` and **completely covered by tests** (see Testing policy); once the owner has pushed `dev` and promoted it, the `deploy` run and the `ci` run (the full suite, not just your tests) for that tip are green and `bash scripts/verify-done.sh --wait` exits 0; the checks below are backed by evidence; and, for issue-originated work, the `Completion evidence — 100% verified` comment is posted ([completion-evidence.md](../docs/development/completion-evidence.md)). Until then the task is in progress: do not report it as complete and do not close the issue.

## Completion verification (MANDATORY)

"Looks right" is not done, but the checks are proportionate to what the change can break:

1. **Mechanical state** — once the owner has pushed and promoted, `bash scripts/verify-done.sh --wait` exits 0: clean tree, `dev` pushed, branch model intact (`git-guard doctor`), stand deploy green for the current `dev` tip, and that tip promoted to `master` with a green `ci` run **for that exact SHA**. It covers typecheck, Biome and the full tests — do not re-run them by hand.
2. **Requirements** — re-read the original task/issue and walk it point by point; nothing silently narrowed, reinterpreted, or dropped. If scope changed, say so instead of claiming done.
3. **Tests prove the change** — a fix's regression test fails without the fix (revert, watch it fail, restore); a feature's integration tests exercise the real wiring, not mocks of it.
4. **Diff self-review** — read `git diff origin/dev...HEAD` end to end before merging: no debug leftovers, unrelated or generated files, scope creep, or secrets.
5. **Runtime behavior — only when the change is observable at runtime** (page, route handler, script, deploy): exercise it for real and capture the output. Refactors, test-only, docs-only and CI/config-only changes skip this; say so in the report.
6. **Docs & config** — README/runbooks/`.env.example` updated wherever behavior, setup, or operations changed.
7. **Evidence** — every claim is backed by command output (test counts, run IDs, responses); "should work" is not done.

If any check cannot be satisfied, the task stays in progress and the blocker must be reported — never report around it.

### Parallel-wave handoff (feature-branch terminal state)

When an orchestrator integrates many parallel work branches serially, a task agent's terminal state is a *pushed feature branch*, not a dev merge: done = implemented + tested + committed + pushed, verified with `bash scripts/verify-done.sh --feature` (the default mode does not apply). The judgment checks above still apply in full, the agent posts a `Feature-branch handoff evidence — not yet 100% complete` issue comment, and the orchestrator later merges, promotes, and posts the final completion evidence; a handoff comment never substitutes for it. Required comment contents: [completion-evidence.md](../docs/development/completion-evidence.md).

Task agents of a wave share the stand host with CI. Each agent works only in its own worktree, never in the shared checkout. Benchmarks, load or stress loops and full suites wait while `gh run list --status in_progress` shows a run, and any measurement records the load average next to it. Heavy local runs (`tsc`, `vitest`, `biome`, builds) go through `bash scripts/heavy-slot.sh <command>`, which lets at most two of them run on the host at once, whichever session starts them.

## CI gate

**`ci` on `master` is the source of truth**; local green is not proof. After every promotion, `bash scripts/verify-done.sh --wait` waits for the result, and a red run is fixed forward on `dev`. Hard rules (reasons, commands and the guard scripts behind them: [ci.md](../docs/development/ci.md)):

- Every job runs on the self-hosted runners on the stand host (`runs-on: [self-hosted, squad-ci]`, the deploy on `[self-hosted, squad-deploy]`; installed by `infrastructure/operations/install-ci-runner.sh`), never on GitHub-hosted VMs: they cost money and lose every cache between runs.
- Workflows run only on trusted pushes and explicit dispatches — never `pull_request`: a runner on the stand host must never execute code from outside the repository.
- Every `uses:` line under `.github/workflows/` must be pinned to a 40-hex commit SHA; `actionlint` and `zizmor` enforce this and the rest of the workflow hygiene in the `checks` job.
- `test:cov` and `lint:types` are Turbo tasks: every package with a `test` / `lint:types` script is picked up with nothing to register, and CI replays a package whose inputs did not change from the persistent Turbo cache. 

## Dev stand and promotion

- Every push to `dev` deploys the development stand (nothing is tested on that path); promotion, which the owner requests, is by **fast-forwarding `master`** only (`git push origin origin/dev:master`) — never merge commits, cherry-picks, or direct commits onto `master`.
- Roll back or redeploy with `gh workflow run deploy.yml --ref dev -f sha=<sha>`.

Full procedure: [deployment.md](../docs/operations/deployment.md#dev-stand); CI pipeline and runners: [ci.md](../docs/development/ci.md).

## Enforcement harness

The branch model is machine-enforced (Claude Code `PreToolUse` hook, lefthook `branch-guard`, GitHub rulesets, the master-ancestry step of `ci`); setup and caveats are in [agent-harness.md](../docs/development/agent-harness.md). If the guard denies a command, do not work around it — follow the workflow above; `bash scripts/git-guard.sh doctor` checks your clone's wiring.

## Writing issues (MANDATORY)

Every issue carries the decided fix, not just the symptom: the root cause found in the code and raw data (each claim verified or marked as a hypothesis), the fix a specialist would choose, and acceptance criteria that someone other than the author can check (a failing-then-passing test, a measurement, a CI run). It is short: Problem and Solution at most 750 characters each, at most 1,000 words of prose. Every new issue ends with an **executor brief** (anchors, failing test first, exact verify commands, what must keep working, stop conditions) that a smaller model can follow without this context, or with its one-line `not ready:`, `owner step:` or `implemented:` form; the issue hook enforces both. Search for duplicates first; no secrets, production addresses or personal data; never probe production servers to gather evidence. The full checklist, the required sections and the issue lifecycle (updating, working on, closing, reverting, reopening): [issue-writing.md](../docs/development/issue-writing.md); Claude Code loads it through the `github-issues` skill in `.claude/skills/`.

## Documentation

`docs/` is part of the source of truth: update the affected docs in the same task as the code, schema, configuration or workflow change (code wins when they disagree, and the doc is fixed in the same change). Docs are written in English. Put each doc where the existing structure in [docs/README.md](../docs/README.md) puts it, link new docs from that table of contents, and prefer linking to a doc over restating it.

## Repository hygiene

- Never commit secrets; keep sensitive configuration in environment variables and document required vars in `.env.example`.
- Keep the repository root to the files a tool only finds there; the list, and where every other config goes (`.config/`, `.claude/`), is in [conventions.md](../docs/development/conventions.md#config-files). The only `.md` files at the root are `README.md` and the `AGENTS.md` pointer to this file. Planning notes, roadmaps, handoffs, and other artifacts go in `docs/`.
- Update README/runbooks when behavior, setup, or operations change.
- Write documentation in English; only quoted product UI strings (the web UI is Russian-only) and literals emitted by the code stay Russian.

## Commands

Node >=26 (`node -v` shows v26: Claude Code shells already have `~/.local/node26/bin` first on PATH, so never `export PATH` in a command; the worktree-isolation guard refuses that form), pnpm 9 with Turbo, never npm or yarn. The full list is in [local-development.md](../docs/development/local-development.md) and [testing.md](../docs/development/testing.md); the ones that are easy to get wrong:

```bash
pnpm --filter <pkg> exec vitest run <path>        # one test file; prefer it over `pnpm turbo run test`, which builds every package
pnpm turbo run test                               # every package suite; none needs a database or service
pnpm test:scripts                                 # every scripts/*.test.ts (deploy, compose, workflow, harness); needs a Linux shell, on Windows use WSL
bash scripts/test-repo-contracts.sh               # git-harness shell suites (branch guard, commit hygiene, verify-done, pre-push); needs gitleaks and jq
pnpm --filter @squad/web test:e2e:mocked            # browser specs against a stub API (needs `playwright install chromium` once)
```

## Architecture invariants

The web frontend of the Squad admin panel, deployed as `web` + `caddy` from one Docker Compose stack. **It has no backend of its own**: all data and actions go through [garnison-backend](https://github.com/deadline-squad/garnison-backend) at `API_URL`. Never add a database, queue, worker, host bridge or API route here; that code lives in the backend repository. Read [map.md](../docs/architecture/map.md) for the structure; these are the rules a change breaks without noticing:

- The backend contract is pinned from this side: a route or query key the web calls that garnison-backend lacks fails `apps/web/src/lib/api-contract.test.ts`, and the live-bus frames are pinned by `apps/web/test/live-bus-parity.test.ts`. `packages/shared-types` and `packages/shared-config` mirror backend rules; the backend is the authority.
- The stack is exactly `web` and `caddy` (`scripts/infra.test.ts`); the workspace holds `apps/web` and frontend packages only (`scripts/toolchain.test.ts`); CI starts no service containers. The stand needs `API_URL` in `.env.stand`, and `next build` freezes it into the rewrites.
- Web: no raw `fetch(` outside tests (`src/raw-fetch-ratchet.test.ts`); every user-visible string is Russian.

## Where to find more

- [docs/README.md](../docs/README.md) — table of contents for all docs (architecture, components, operations, development).
- [testing.md](../docs/development/testing.md), [local-development.md](../docs/development/local-development.md) — test tiers, running the app.
- [ci.md](../docs/development/ci.md), [deployment.md](../docs/operations/deployment.md#dev-stand), [agent-harness.md](../docs/development/agent-harness.md) — CI pipeline, runners and pre-check; stand deploy and rollback; branch-model enforcement.
- [completion-evidence.md](../docs/development/completion-evidence.md) — issue evidence comments and the parallel-wave handoff.
- [issue-writing.md](../docs/development/issue-writing.md) — the issue lifecycle: the four-point analysis, required sections and layout, the executor brief, updating, working on, closing, reverts and reopening.
- [conventions.md](../docs/development/conventions.md) (monorepo layout, commit style `<type>(<scope>): <subject>`) and [code-style.md](../docs/development/code-style.md).
- [solve-issues-parallel.md](../docs/development/solve-issues-parallel.md) — fanning the issue backlog out to Managed Agents.
