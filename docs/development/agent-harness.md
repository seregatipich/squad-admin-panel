# Agent enforcement harness

The branch model in [`CLAUDE.md`](../../.claude/CLAUDE.md) (`master` fed only by fast-forward from `dev`, `dev` fed only by work-branch merges, no `main` branch) is enforced mechanically, in depth, for every coding agent and human contributor.

## The shared guard

[`scripts/git-guard.sh`](../../scripts/git-guard.sh) is the single source of truth; every layer is a thin adapter. Exit `0` allows, `2` denies with the reason on stderr.

| Subcommand | Used by | What it does |
| --- | --- | --- |
| `check-command "<shell string>"` | Claude Code PreToolUse hook | Denies branch-model violations in a proposed shell command |
| `check-commit` | lefthook `pre-commit` | Denies direct commits on `master`, `dev` (except mid-merge conflict resolution) or `main` |
| `check-push` | lefthook `pre-push` | Reads the pre-push refspec lines and denies pushes that violate the model |
| `doctor` | humans | Reports wiring problems in the current clone (never blocks) |

`check-command` blocks: creating, checking out, renaming to, tracking or pushing any `main` ref; `git commit` on `master`, or on `dev` outside merge-conflict resolution; `git merge <work-branch>` on `master`; pushing a SHA to `master` that is not reachable from `dev`; creating work branches from `master`/`origin/master`; force-pushing or deleting `master`/`dev` (including via the refspecs `HEAD`, `@`, `+HEAD`, `+@`) and `git push --all/--mirror`. Read-only `git branch` queries are allowed. `check-push` also denies a non-fast-forward update of `master`/`dev` and fails closed when the remote tip is missing locally (run `git fetch`). `--no-verify` is deliberately not blocked: the pre-push test gate depends on the environment, CI is the source of truth, and the agent hooks and rulesets still check every command and push.

Test suite: [`scripts/test-git-guard.sh`](../../scripts/test-git-guard.sh) (runs in `ci` through `scripts/test-repo-contracts.sh`) asserts the allow/deny decision for throwaway repositories; run it with `bash scripts/test-git-guard.sh`.

## Layers

1. **Claude Code.** [`.claude/settings.json`](../../.claude/settings.json) registers [`scripts/git-guard-hook.sh`](../../scripts/git-guard-hook.sh) as a `PreToolUse` hook for `Bash`; it extracts `tool_input.command`, delegates to `check-command`, and a denial is fed back to the model. Loads automatically. Committed skills in [`.claude/skills/`](../../.claude/skills/) load the same way; `github-issues` routes every issue action through [issue-writing.md](issue-writing.md). Because a skill otherwise loads only when the model matches its description, [`scripts/issue-skill-hook.sh`](../../scripts/issue-skill-hook.sh) enforces `github-issues`: on `UserPromptSubmit` it adds a reminder to load the skill when the prompt mentions an issue (`issue`, `ишью`, `#123`), and as a second `PreToolUse` hook for `Bash` it denies a `gh issue` write (`create`, `edit`, `comment`, `close`, `reopen`, ...) until the session or subagent transcript shows the skill was loaded, and was loaded with the `Rules revision:` line of the checkout's current `SKILL.md` (bump that line in every commit that changes the issue rules, so long-running sessions reload them). The same hook denies editing an issue body or comment file under `/tmp` in the shell (`sed -i`, `perl -pi`, a heredoc, a Python patch); those are edited with the Edit or Write tool. On `gh issue create` and `gh issue edit` with a body file it rejects a `## Problem` or `## Solution` section over 750 characters, a new issue without both, and a new issue over 1,000 words outside fenced code and `<details>`; Python on an issue file is blocked only when it writes. It fails open without a readable transcript; `ISSUE_SKILL_LOADED=1` in the command is the escape hatch. Tests: `scripts/test-issue-skill-hook.sh` (part of `test-repo-contracts.sh`). The same file sets `worktree.baseRef` to `head`, so a subagent started with `isolation: worktree` branches from the main checkout's `HEAD` (kept on `dev`) instead of the default branch `master` ([worktrees](https://code.claude.com/docs/en/worktrees#isolate-subagents-with-worktrees)).
2. **Git hooks.** [`.config/lefthook.yml`](../../.config/lefthook.yml) runs `branch-guard` on `pre-commit` (`check-commit`) and `pre-push` (`check-push`, `use_stdin: true`), on every push including the dev-to-master promotion and branch deletions; the `commit-hygiene` command ([`scripts/commit-hygiene.sh`](../../scripts/commit-hygiene.sh), tests `scripts/test-commit-hygiene.sh`) and the `checklist` command get the same refspecs and run only for a push that updates `dev`. `commit-hygiene` refuses a `fixup!`, `squash!`, `amend!` or `wip` commit, more than one commit that touches only `docs/development/remediation/`, and a push made only of such state commits (`COMMIT_HYGIENE_ALLOW_STATE_ONLY=1` for a final handoff). Why: in 2026-10-01..11-05 four sessions made 61 % of the 2,021 commits on `dev` (one orchestrator session alone 397, of which 128 recorded progress, each with its own merge commit and stand deploy), and 35 % of the non-merge commits were `fix`. Hooks install through `pnpm install`'s `prepare` script; a global `core.hooksPath` must delegate to lefthook (`doctor` checks).
3. **GitHub rulesets (authoritative).** Client-side layers can be bypassed by clients that do not load them; rulesets bind every client, admins included. Defined in [`.github/rulesets/`](../../.github/rulesets/), applied idempotently by `scripts/apply-rulesets.sh` (needs `gh` with admin access; re-run after editing them):

   | Ruleset | Target | Rules |
   | --- | --- | --- |
   | `block-main` | `refs/heads/main` | creation and update restricted: the branch cannot exist |
   | `protect-master` | `refs/heads/master` | no deletion, no force-push |
   | `protect-dev` | `refs/heads/dev` | no deletion, no force-push |

   `protect-master` requires no status checks, because `ci` runs on `master` only after the promotion push lands. A `master` push is legitimate because it fast-forwards to a commit already on `dev` (`git fetch origin && git push origin origin/dev:master`); the "Require master to come from dev" step of `ci`'s `checks` job turns a bypass red at once. Emergency escape hatch: edit or disable the ruleset in GitHub Settings, deliberately manual and audited.

**Code scanning.** GitHub's default CodeQL setup (a dynamic `github-code-scanning/codeql` workflow, never a repo file) requires GitHub Advanced Security, which this repository does not have (the default-setup API answers HTTP 403, and the dynamic workflow cannot be disabled through the Actions API). No `codeql*.yml` workflow is committed, and creating one would fail identically.

## CI, deployment and completion

The `ci` pipeline and runner trust model are in [ci.md](ci.md); the stand deploy, rollback and runner installation in [deployment.md](../operations/deployment.md#dev-stand).

`bash scripts/verify-done.sh --wait` is the mechanical half of CLAUDE.md's Completion verification (exit 0 required before reporting done). `--wait [seconds]` (default 900, polling every `VERIFY_DONE_POLL_SECS`, default 3) waits for the `deploy` and `ci` runs of the tip instead of failing on a run in progress, so promotion can follow the `dev` push immediately. It proves: clean working tree, `HEAD` is the `origin/dev` tip, `git-guard doctor` is clean, and (through `gh`) the `push`-triggered `deploy` run for the current `origin/dev` SHA succeeded (a manual `workflow_dispatch` redeploy carries the dev tip as its head SHA while it may deploy another commit, so it never counts) and that SHA is promoted to `master` with a green `ci` run for that exact SHA. Comparisons use `origin/dev`, never the local ref, so a detached `HEAD` at the `origin/dev` tip (a worktree whose `dev` is checked out elsewhere) passes; any other branch fails. For the parallel-wave flow use `--feature`: it checks a work branch, a clean tree, pushed (`HEAD == origin/<branch>`) and branched off `dev`. Tests: [`scripts/test-verify-done.sh`](../../scripts/test-verify-done.sh) (stubbed `gh`, run in `ci` through `test-repo-contracts.sh`). Test database setup: [local-test-setup.md](local-test-setup.md).

## Remediation agents

The architecture remediation programme dispatches two project subagents from [`.claude/agents/`](../../.claude/agents/), always from the orchestrator and never by automatic delegation:

| Agent | Model | Tools | Input | Output |
| --- | --- | --- | --- | --- |
| [`executor`](../../.claude/agents/executor.md) | `sonnet` (Sonnet 5.5 on the Anthropic API) | Read, Edit, Write, Bash, Grep, Glob | one whole `<task>` brief in the first message, one fresh session per subtask | `STATUS: DONE` or `STATUS: BLOCKED`, branch and SHA, raw command output |
| [`reviewer`](../../.claude/agents/reviewer.md) | not set: the orchestrator passes it per task risk | Read, Grep, Glob, Bash (read-only commands only) | the brief and `git diff <base>...<head>`, never the executor's transcript or report | `VERDICT: APPROVE` or `VERDICT: CHANGES`, findings as `severity — file:line — what — why` |

Effort is chosen per dispatch with the Agent tool's `effort` parameter: `low` by default, `medium` for high-risk tasks. On the stand host the owner's user-level policy hook (`~/agent-lab/hooks/subagent-policy.sh`, a `PreToolUse` hook outside this repository) rewrites every dispatch to Sonnet at `high` (owner decision 2026-11-08), so there the per-call value has no effect. Neither file sets the `effort` frontmatter field, because the [subagent docs](https://code.claude.com/docs/en/sub-agents#supported-frontmatter-fields) do not say whether it outranks the per-call value, and a fixed value there could silently override the orchestrator. The format follows the frontmatter reference on that page (Claude Code 2.1.311): `name` and `description` are required; `tools` is a comma-separated allowlist; `model` takes an alias, a full model ID or `inherit`, and an unset `model` resolves to the per-call model, then `CLAUDE_CODE_SUBAGENT_MODEL`, then the main session's model.

### Executor starting context

Measured on 2026-10-28 at `origin/dev` `33d6699c6`. What a custom subagent loads at start ([sub-agents: what loads at startup](https://code.claude.com/docs/en/sub-agents), [memory: how CLAUDE.md files load](https://code.claude.com/docs/en/memory#how-claude-md-files-load)): its own markdown body as the system prompt plus environment details (not the Claude Code system prompt), the task message, every CLAUDE.md the main session loads, a git status snapshot, the skills in its `skills` field (none here), the definitions of its tools, and a roster of sibling agents. It does not load auto memory (`MEMORY.md`) or the output style. In this repository the CLAUDE.md set for a session started in the checkout or in a worktree under `~/wt/` is:

| File | Why it loads | Words | Characters | Tokens (chars ÷ 4) | Tokens (chars ÷ 3.5) |
| --- | --- | ---: | ---: | ---: | ---: |
| `~/.claude/CLAUDE.md` | user instructions (also the `.claude/CLAUDE.md` of the ancestor `~`) | 2,984 | 19,473 | 4,868 | 5,564 |
| `~/CLAUDE.md` | ancestor directory of the checkout | 589 | 3,748 | 937 | 1,071 |
| `.claude/CLAUDE.md` | project instructions | 2,889 | 20,942 | 5,236 | 5,983 |
| **Auto-loaded instructions** | | **6,462** | **44,163** | **11,041** | **12,618** |
| executor system prompt (body of `executor.md`) | subagent definition | 491 | 3,185 | 796 | 910 |
| typical brief (plan section 5.1 limit) | first message | | | 1,000 | 1,000 |
| **Total** | | | | **12,837** | **14,528** |

Update 2026-11-14: `~/.claude/CLAUDE.md` is 117 lines and 12,532 characters (its engineering sections moved to the user skill `engineering-standards`) and `.claude/CLAUDE.md` 131 lines and 16,631 characters (Commands and Architecture condensed to the rules that break silently, with links). With `~/CLAUDE.md` at 4,103 characters, auto-loaded instructions are now 33,266 characters, about 8,300 to 9,500 tokens, against 44,163 above.

Not loaded, checked on the host: `AGENTS.md` (Claude Code reads it only when no CLAUDE.md exists in the working directory or above it), `CLAUDE.local.md` (none), `~/.claude/rules/` and `.claude/rules/` (none), a managed policy file (`/etc/claude-code/` absent); the one `@` token in `.claude/CLAUDE.md` sits in a fenced code block, which import parsing skips.

Method: `wc -w -m` on each file; tokens estimated from characters at 4 per token (common English text) and 3.5 per token (an upper bound for Markdown with code, paths and tables), because no tokenizer runs offline. The table counts the parts this programme controls. On top of it come the six tool definitions, the environment block, the git status snapshot and the sibling roster, which no file on disk holds. As a calibration point, the first request of a `general-purpose` Sonnet subagent dispatched on the same day (all tools, the same CLAUDE.md set, the H07 brief) measured 32,868 input tokens in its transcript (`message.usage` of the first assistant entry in `~/.claude/projects/<project>/<session>/subagents/agent-<id>.jsonl`). Read the executor's real figure the same way after its first dispatch; that number, not this estimate, is what the 16,000-token limit in plan section 5.1 is checked against.

### Proposal: shrinking the always-loaded rules

The estimate stays under 16,000 tokens, but the tool definitions and snapshot come on top and the calibration point shows how far they can push it, so the following is ready for the owner's decision. Nothing here has been changed.

1. **`omitClaudeMd: true` in `executor.md`** ([frontmatter reference](https://code.claude.com/docs/en/sub-agents#supported-frontmatter-fields); Claude Code 2.1.271 or later). The docs recommend it for subagents that take everything from the delegation prompt, which is how briefs are written. It removes about 11,000 to 12,600 tokens at once. The executor body already restates the environment facts it needs; the hooks below keep enforcing the rest.
2. **Rules in `.claude/CLAUDE.md` already enforced mechanically**, which could shrink to one line and a link:
   - Branch model and promotion ("Branch model", most of "Dev stand and promotion"): `scripts/git-guard-hook.sh` (PreToolUse), lefthook `branch-guard`, the GitHub rulesets and the master-ancestry step of `ci`.
   - "CI gate", the pinning bullet: every `uses:` pinned to a commit SHA is enforced by actionlint and zizmor in the `checks` job ([ci.md](ci.md#pins-and-supply-chain)).
   - "Writing issues": the length limits, required sections and skill loading are enforced by `scripts/issue-skill-hook.sh`, and the full text is loaded by the `github-issues` skill.
   - "Never merge red": the pre-push checklist blocks a red `dev` push.
   - Node 26 in "Commands": `.npmrc` `engine-strict` and the pre-push checklist.
   - Architecture rules backed by tests: `audit-coverage.test.ts` in `apps/api` (audit on mutating routes), `apps/workers/test/worker-boundaries.test.ts` (no cross-worker imports), `apps/web/src/raw-fetch-ratchet.test.ts` (no raw `fetch`).
3. **Rules in `~/.claude/CLAUDE.md` (user file, outside the repository) already enforced:** production safety (`guard-production.sh`), the no-offer final reply (`no-offer-stop.sh`), and the Git branching section (the git guard above). The file is the owner's; this is a note, not a change request for the repository.

## Diagnosing a clone

`bash scripts/git-guard.sh doctor` warns when `core.hooksPath` shadows lefthook without delegating, a `main` ref exists locally or on origin, `origin/master` has commits not on `origin/dev` (someone bypassed dev; back-merge to reconcile), `jq` is missing (adapters fall back to `python3`), or the push remote is SSH without a keepalive (`ServerAliveInterval` 0 in `GIT_SSH_COMMAND`, `core.sshCommand` and `ssh -G <host>`), which loses a `dev` push whose checklist outlives GitHub's idle timeout ([#298](https://github.com/seregatipich/squad-admin-panel/issues/298)).

## Limits

- `check-command` polices only this repository (worktrees included, by git common dir); commands targeting other repos (`/tmp` fixtures, `git -C <elsewhere>`) and segments after a `cd` to a computed directory are allowed.
- It tokenizes shell strings heuristically, so exotic quoting can evade it; it exists for fast in-session feedback, and the rulesets are the enforcement boundary.
- Client-side layers bind only clients that load them; run `doctor` once on a new machine.

## Protected paths for remediation executors

`scripts/protect-tests-hook.ts` is a Claude Code `PreToolUse` hook (matcher `Edit|Write|MultiEdit`, registered in `.claude/settings.json`) that stops a remediation executor from rewriting tests to make them pass. It does nothing unless the working tree that holds the target file contains a `.remediation-task` file (git-ignored) with one task id, so other sessions are unaffected.

When active, it denies edits of:

- existing files matching `**/*.test.*`, `**/test/**`, `**/__tests__/**`, `**/e2e/**` (creating a new test file is allowed);
- anything under `.github/workflows/`, `.config/`, `scripts/remediation/`, `scripts/quality/`, `.claude/agents/`, plus `scripts/verify-done.sh`, `biome.json`, `docs/development/remediation/tasks.json` and `.claude/settings.json`.

A task opts a path out through `protected_exceptions` (glob list) on its entry in `docs/development/remediation/tasks.json`; a missing file or task means no exceptions. The denial text tells the executor to return `STATUS: BLOCKED` if the task needs the change.

Limit: only the Edit, Write and MultiEdit tools are checked. Writes through Bash (`sed -i`, redirects) are not this hook's job; `verify-task` catches them later by diffing the protected paths.
