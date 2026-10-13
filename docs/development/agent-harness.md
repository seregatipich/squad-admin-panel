# Agent enforcement harness

The branch model in [`CLAUDE.md`](../../CLAUDE.md) — `master` = the verified branch fed only by fast-forward from `dev`, `dev` = integration fed only by work-branch merges, no `main` branch, tests + CI mandatory — is enforced mechanically, in depth, for every coding agent and human contributor. This document describes each layer, how to set it up, and its limits.

## The shared guard

[`scripts/git-guard.sh`](../../scripts/git-guard.sh) is the single source of truth. Every layer is a thin adapter around it. Exit code `0` allows, `2` denies with the reason on stderr.

| Subcommand | Used by | What it does |
| --- | --- | --- |
| `check-command "<shell string>"` | Claude Code PreToolUse hook | Parses a proposed shell command and denies branch-model violations before they run |
| `check-commit` | lefthook `pre-commit` | Denies direct commits on `master`, `dev` (except mid-merge conflict resolution), or `main` |
| `check-push` | lefthook `pre-push` | Reads the native pre-push refspec lines and denies pushes that violate the model |
| `doctor` | humans | Reports enforcement wiring problems in the current clone (never blocks) |

Blocked by `check-command`:

- creating, checking out, renaming to, tracking, or pushing any `main` ref;
- `git commit` while on `master`, or on `dev` outside merge-conflict resolution (`MERGE_HEAD` present);
- `git merge <work-branch>` while on `master` (only `dev` may be merged there);
- pushing a SHA to `master` that is **not reachable from `dev`** (`git merge-base --is-ancestor`) — the exact definition of "master only receives what went through dev";
- creating work branches from `master`/`origin/master` (they must come from `dev`);
- force-pushing or deleting `master`/`dev` — including through the symbolic refspecs `HEAD`, `@`, `+HEAD` and `+@`, which resolve to the checked-out branch — and `git push --all/--mirror`.

`check-push` also denies a non-fast-forward update of `master`/`dev`, and fails closed when the remote tip is missing from the local clone: a fast-forward always builds on the old tip, so an unknown tip means the push would rewrite history (run `git fetch` first).

Deliberately **not** blocked: `--no-verify`. The pre-push test gate is environment-dependent (DB/Redis/Linux-only bridge tests), and CI is the source of truth per `CLAUDE.md`; the agent-layer hooks and GitHub rulesets still check every command and every push regardless.

Read-only `git branch` query forms (`git branch --list main`, `git branch -a`, `git branch --contains …`) are **not** blocked — only create/rename/checkout/push of a `main` ref is. Test suite: [`scripts/test-git-guard.sh`](../../scripts/test-git-guard.sh) (runs in `ci` through `scripts/test-repo-contracts.sh`) builds throwaway repositories and asserts the allow/deny decision for 81 scenarios. Run it locally with `bash scripts/test-git-guard.sh`.

## Layer 1 — Claude Code

[`.claude/settings.json`](../../.claude/settings.json) registers [`scripts/git-guard-hook.sh`](../../scripts/git-guard-hook.sh) as a `PreToolUse` hook for the `Bash` tool. The hook receives the tool-call JSON on stdin, extracts `tool_input.command`, and delegates to `check-command`. A denial (exit 2) is fed back to the model with the reason, so the agent self-corrects onto the documented workflow.

Committed project settings load automatically — no per-user setup.

## Layer 2 — git hooks (lefthook)

[`lefthook.yml`](../../lefthook.yml) runs `branch-guard` as a command on `pre-commit` (`check-commit`) and on `pre-push` (`check-push`, with `use_stdin: true` so it receives the native refspec lines). The pre-push guard runs on every push — including cross-ref pushes such as the dev→master promotion and file-less branch deletions. The `checklist` command is also fed the refspecs (`use_stdin: true`) and runs only for a push that updates `dev`. This layer binds humans and any tool that shells out to git with hooks enabled. Hooks install via the `prepare` script on `pnpm install`; if `core.hooksPath` is set globally it must delegate to lefthook (run `doctor` to check).

## Layer 3 — GitHub rulesets (authoritative)

Client-side layers can be bypassed by a client that doesn't load them (e.g. Codex, Gemini CLI, or cloud/web agents). The rulesets bind **every** client, with no bypass actors — including repository admins:

| Ruleset | Target | Rules |
| --- | --- | --- |
| `block-main` | `refs/heads/main` | creation and update restricted — the branch cannot exist |
| `protect-master` | `refs/heads/master` | no deletion, no force-push |
| `protect-dev` | `refs/heads/dev` | no deletion, no force-push |

`protect-master` requires no status checks. `ci` runs on `master` only after the promotion push has landed, so a check required *before* that push could never be satisfied. What makes a `master` push legitimate is that it fast-forwards to a commit already on `dev`:

```bash
git fetch origin
git push origin origin/dev:master
```

The client hooks deny any other `master` push, and the "Require master to come from dev" step of `ci`'s `checks` job turns the run of that push red when the SHA is not reachable from `dev` — a bypass is detected at once instead of passing silently.

The rulesets live as code in [`.github/rulesets/`](../../.github/rulesets/) and are applied (create-or-update by name, idempotent) with:

```bash
scripts/apply-rulesets.sh   # requires gh with admin access
```

> **Applied (2026-09-28):** `scripts/apply-rulesets.sh` has been run against this repository — `gh api repos/seregatipich/squad-admin-panel/rulesets` now lists `block-main`, `protect-dev` and `protect-master`, all `enforcement: active`. Re-run the script after editing any file under `.github/rulesets/` to push the change (idempotent create-or-update by name).

Emergency escape hatch: edit or disable the ruleset in GitHub → Settings → Rules → Rulesets (deliberately manual and audited).

> **Code scanning plan gating (2026-07-29, issue #211):** GitHub's default CodeQL code-scanning setup (the dynamic `github-code-scanning/codeql` workflow, never a repo-committed file) requires **GitHub Advanced Security**, which was not licensed on the former private Free-plan organization repository — `gh api repos/breaking-squad/squad-admin-panel/code-scanning/default-setup` returned HTTP 403, and attempting to disable the workflow via the Actions API (`PUT .../actions/workflows/294697655/disable`) returns HTTP 422 `Unable to disable this workflow`. The dynamic workflow produced zero runs, successful or failed, after 2026-07-16 despite 8+ subsequent `master` pushes through 2026-07-28, so it is already out-of-band disabled and cannot be re-enabled from this repo without GHAS. There is no repo-committed `codeql*.yml`/`codeql*.yaml` workflow — creating one would fail identically. The regression guard [`scripts/test-codeql-default-setup.sh`](../../scripts/test-codeql-default-setup.sh) asserts both facts stay true: no such workflow file exists, and this note is present.

## CI and deployment

The `ci` pipeline, its runners and trust model are described in [ci.md](ci.md); the stand deploy, rollback and runner installation in [deployment.md](../operations/deployment.md#dev-stand).

## Completion verification

The harness also enforces *how tasks end*: CLAUDE.md's **Completion verification** checklist (part of the definition of done) requires agents to verify a finished task from the angles that matter for the change — requirements coverage, tests that provably exercise the change, a diff self-review, docs, runtime evidence when the change is observable at runtime, and mechanical state. The mechanical angles are automated:

```bash
bash scripts/verify-done.sh --wait   # exit 0 required before reporting done
```

`--wait [seconds]` (default 900) polls every `VERIFY_DONE_POLL_SECS` (default 3) until the `deploy` and `ci` runs for the tip have finished, instead of failing on a run that is still in progress. That lets the promotion follow the `dev` push immediately: the stand deploy and `ci` run side by side and one command waits for both. Without `--wait` a run in progress fails the check.

It proves the working tree is clean, `HEAD` is the `origin/dev` tip, `git-guard doctor` is clean, and — via `gh` — that the `deploy` run for the current `origin/dev` SHA succeeded and that this SHA is promoted to `master` with a green `ci` run **for that SHA specifically**, rejecting the classic failure mode of pointing at a green run for an older commit.

Every comparison is against `origin/dev`, never the local `dev` ref, so the check also passes from a **detached `HEAD` at the `origin/dev` tip** — the normal state of a worktree when `dev` is checked out in another one. Any other work branch, and a detached `HEAD` that differs from `origin/dev`, fail.

For the **parallel-wave flow** (many work branches integrated serially by an orchestrator), a task agent's terminal state is a pushed feature branch, not a dev merge — use `bash scripts/verify-done.sh --feature`, which checks the branch is a work branch, the tree is clean, it is pushed (`HEAD == origin/<branch>`), and it was branched off `dev`. The orchestrator runs the default mode after merging. Test suite: [`scripts/test-verify-done.sh`](../../scripts/test-verify-done.sh) (runs in `ci` through `scripts/test-repo-contracts.sh`, with a stubbed `gh`) covers both modes.

Setup helper: [`scripts/new-test-db.sh <slug>`](../../scripts/new-test-db.sh) provisions an isolated, migrated test database (real password from `.env`, `127.0.0.1` host) and prints eval-able `DATABASE_URL` + `TEST_DATABASE_URL` exports — removing the most common per-agent setup friction.

## Diagnosing a clone

```bash
bash scripts/git-guard.sh doctor
```

Warns when: `core.hooksPath` shadows lefthook without delegating to it, a `main` ref exists locally or on origin, `origin/master` has commits not on `origin/dev` (someone bypassed dev — back-merge to reconcile), or `jq` is missing (hook adapters fall back to `python3`).

## Limits

- `check-command` polices **only this repository** (worktrees included, identified by the git common dir). Commands targeting other repos — scratch fixtures under `/tmp`, clones, `git -C <elsewhere>` — are allowed, as are segments following a `cd` to a dynamically computed directory.
- `check-command` tokenizes shell strings heuristically; compound commands, `cd`/`git -C` targets, and env prefixes are handled, but exotic quoting can evade it. That layer exists for fast in-session feedback — the rulesets are the enforcement boundary.
- Client-side layers only bind clients that load them (project settings for Claude Code, installed hooks for git). New machines should run `doctor` once.
