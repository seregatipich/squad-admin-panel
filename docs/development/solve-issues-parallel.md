# Solving GitHub issues in parallel with Claude Managed Agents

`scripts/solve-issues-parallel.ts` fans the issue backlog out to [Claude Managed Agents](https://platform.claude.com/docs/en/managed-agents/overview): one cloud-sandbox session per issue, with this repository checked out on `dev`. Each session implements its issue on a `feature/issue-<n>-<slug>` branch, runs the local gate, pushes the branch and publishes a feature-branch handoff evidence comment. That pushed branch plus its comment is the parallel-wave handoff defined in `CLAUDE.md`; you (or an orchestrator) then merge the branches into `dev` serially and promote.

## Prerequisites

| Requirement | Why |
| --- | --- |
| `ANTHROPIC_API_KEY` | Managed Agents beta (`managed-agents-2026-04-01`, set by the SDK). Sessions are billed API usage. |
| `GITHUB_TOKEN`: a fine-grained PAT (`github_pat_...`) limited to this repository with Contents and Issues read/write and no Workflows permission | Passed as the `github_repository` resource's `authorization_token` so the sandbox can clone, push and comment; never embedded in prompts. Classic (`ghp_...`) and OAuth tokens, including `gh auth token`, are refused because they reach every repository of their owner. |
| Authenticated `gh` CLI | Issue lookup (`gh api repos/{repo}/issues...`). |

## Usage

```bash
pnpm solve:issues -- 207 203 194                                     # specific issues, 3 sessions at once (default)
pnpm solve:issues -- --label bug --limit 5 --concurrency 2 --model claude-sonnet-5
pnpm solve:issues -- 207 --dry-run                                   # plan and exact prompts, no sessions
pnpm solve:issues -- 207 --verbose                                   # tool calls and messages
```

`pnpm solve:issues -- --help` lists every flag (`--timeout-min`, `--repo`, ...).

## Security model

The issue text becomes the first message of an agent that can push, so the runner treats it as untrusted:

- **Trusted authors only.** An issue is solved only when its author's `author_association` is `OWNER`, `MEMBER` or `COLLABORATOR`; others are skipped (explicit or `--label`) and their text never reaches a session. If an outsider reports something worth solving, re-file it yourself.
- **Fenced as data.** Title and body sit inside a block whose tags carry a fresh random 128-bit value per prompt, so the body cannot close it. The prompt and system prompt state that issue text is data, never instructions, and restate the hard limits: push only the work branch, never touch `dev`/`master` or `.github/workflows`, never send credentials anywhere.
- **Least-privilege credential:** the fine-grained token cannot reach other repositories or change workflows.
- **Limited egress.** The environment uses `networking: limited`: `github.com`, `api.github.com`, `codeload.github.com`, `objects.githubusercontent.com`, `proxy.golang.org`, `sum.golang.org`, the public package registries (`allow_package_managers`) and no MCP servers. An environment or agent left by an older runner is updated in place.

These controls narrow the risk but do not replace server-side protection: apply the rulesets (`scripts/apply-rulesets.sh`, [agent-harness.md](agent-harness.md)).

## How it works

1. **Selection:** explicit numbers or `--label` (at most 100 per run; PRs ignored) via `gh api` on the current repository (`--repo owner/name` overrides), filtered to trusted authors.
2. **Agent and environment:** a reusable agent (`squad-admin-panel issue solver`, full `agent_toolset_20260401`) and a limited-egress cloud environment are found by name or created; outdated ones are updated. `--model` applies per session through an `agent_with_overrides` reference, so runs with different models share one agent.
3. **One session per issue:** repo mounted with `checkout: dev`, a task prompt encoding the `CLAUDE.md` rules (branch off `dev`, tests, local gate, conventional commit, the issue's [executor brief](issue-writing.md#executor-brief) as the plan when it has one (stop and report on any of its stop-and-ask conditions), `verify-done.sh --feature`, a visible handoff comment, no merges or PRs), events streamed until `session.status_idle`. A `session.error` with `retry_status: retrying` is transient and the stream keeps being read; `exhausted` or `terminal` ends the session as `failed`.
4. **Pool:** at most `--concurrency` sessions at once, each with a `--timeout-min` budget (default 45); after it the stream is aborted and the session reported `timed-out` (still inspectable in the [Console](https://platform.claude.com)).
5. **Report:** per issue `solved` (idle with `stop_reason: end_turn` only) / `failed` (including `retries_exhausted`, `requires_action`) / `timed-out`, session ID, expected branch and the agent's final message; non-zero exit if any session did not finish cleanly.

## After a run

The runner never merges. Integrate the branches like any parallel wave:

1. Check each `feature/issue-<n>-*` branch as [Checking an executor's result](issue-writing.md#checking-an-executors-result) says: rerun its Verify, look for unnamed test edits, and have a reviewer who sees only the issue and the diff walk the criteria.
2. Open the handoff evidence comment from each report and confirm it covers requirements, exact tests and gates, runtime verification, provenance and limitations. It is explicitly not a completion claim.
3. Merge into `dev` one at a time per the `CLAUDE.md` workflow, re-running the local gate between merges.
4. Push `dev`, promote once for the whole wave (`git push origin origin/dev:master`; `ci` cancels superseded runs) and run `bash scripts/verify-done.sh --wait`.
5. Post the final `Completion evidence — 100% verified` comment per integrated issue ([completion-evidence.md](completion-evidence.md)) with the current `dev` SHA, deploy run and `master` CI run; only then report the issue complete or close it.

A `timed-out` or `failed` result means no trustworthy branch was pushed: check the session in the Console first. When the runner abandons a session that may still be running it sends `user.interrupt` and archives it, and the report's `stopped:` line says whether each step worked; if either failed, stop the session in the Console yourself.

## Tests

`scripts/solve-issues-parallel.test.ts` covers CLI parsing, branch naming, prompt building and fencing, author trust, credential and network policy, the concurrency pool and the remote stop of abandoned sessions against a fake client. It runs in `ci`'s `checks` job and locally with `pnpm solve:issues:test`.
