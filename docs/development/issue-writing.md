# Writing issues

How contributors and agents file, update, work on and close GitHub issues here. Closing comments: [completion-evidence.md](./completion-evidence.md).

An issue is read by a person deciding and by an agent implementing. Both need the same few things: what is wrong, the decided fix, how to check it. Write only that; length is not quality.

## Before filing

1. Search for a duplicate: `gh issue list --state all --search "<terms> in:title,body"`. If one is open, add to it.
2. Reproduce on `origin/dev` (`git rev-parse --short origin/dev`) with the least setup and synthetic data. For a regression, name the last good and first bad commit (`git bisect run`).
3. Find the root cause in the code and raw data (code and tests at that revision, logs, database rows, docs for the installed version). Mark each claim *verified* (with `path:line` or output) or *hypothesis*.
4. Decide the fix. Ask what a specialist would also check: other call sites with the same cause, failure modes, rollback. Put the answers in Solution details, not in separate essays. A choice only the owner can make (scope, money, production) is one **Owner decision** line with a recommendation.
5. Define acceptance criteria as facts that someone other than the author can check: a test that fails before and passes after, a measurement, a CI run, a before/after capture.

Never probe production game servers. A panel issue has no steps that change production; a wanted production change is one Owner decision line.

## Layout

* English, one concern per issue, labels from the existing set.
* **Title:** at most 100 characters, `<area>: <observable wrong behavior>`, e.g. `rbac: explicit-mode roles can change the map`.
* **Problem and Solution:** at most 750 characters each, in plain sentences. Problem says what is wrong, for whom and how often; Solution says the fix, why, and the rejected alternative in a few words.
* **Body:** at most 1,000 words of prose; fenced code (test code, commands) and `<details>` (raw output) do not count. A typical bug fits in 500. Say each explanation once; a `path:line` or a captured failure may appear wherever a step needs it. Over the limit means split into a parent and sub-issues.
* **No secrets or personal data:** no credentials, production addresses, player names, Steam or EOS ids. Scan for IPv4 addresses, `token`, `password`, `key=` and long hex or base64 strings; use synthetic ids of the same shape.

The issue hook rejects a new issue without Problem and Solution, either section over 750 characters, or over 1,000 words of prose.

```
## Problem              ≤750 characters; includes how often
## Solution             ≤750 characters; includes the main rejected alternative
## Reproduction         numbered steps on synthetic data; observed vs expected
## Root cause           each point verified (path:line, output) or hypothesis
## Evidence             the captured output that shows the cause; long output in <details>
## Solution details     the change, other call sites, tests, docs, migration, rollback; any further rejected alternatives
## Acceptance criteria  checkboxes, each one checkable fact
## Out of scope         separate findings, each linked to its own issue (omit if none)
## Executor brief
```

A feature or task replaces Reproduction and Root cause with **Current behavior** and **Proposed behavior**.

Example:

```
## Problem
Unbanning a player in the panel leaves their line in Bans.cfg, so the game keeps the ban after the next map change while the panel shows them unbanned. Hits every unban made from the panel since the bans rewrite (dev @ 1a2b3c4d); the only workaround is editing Bans.cfg by hand.

## Solution
Remove the player's line from Bans.cfg in the same bridge write that marks the ban reverted, and fail the unban if the line is still there on read-back. Doing it in the nightly sync instead was rejected: the player would stay banned until then.
```

Split work: a parent with sub-issues, order as "blocked by", children that can run together marked `parallel` in the parent's checklist (`gh` 2.94 or later; the stand has 2.102):

```bash
gh issue create --parent <parent> --blocked-by <blocker> ...
gh issue edit <parent> --add-sub-issue <child>,<child>
gh issue view <n> --json parent,subIssues,blockedBy,blocking
```

An older `gh` uses REST with the numeric `id`: `gh api "repos/{owner}/{repo}/issues/<parent>/sub_issues" -F sub_issue_id="$(gh api "repos/{owner}/{repo}/issues/<child>" --jq .id)"`.

## Executor brief

For the agent that implements the fix, possibly a smaller model that sees only the issue and the repository rules. The writer makes every decision; the executor follows the steps.

```
## Executor brief
### Base revision  dev @ <short sha>
### Files          path — symbol — what changes; an existing implementation to copy, if any
### Steps          1. failing test <path> › <name>; `<cmd>` fails with <message>
                   2..n. one edit per step: the target signature or the exact old and new text
### Verify         exact commands and expected results, including existing tests that must still pass
### Do not touch   paths outside the change; no new dependencies, migrations or CI files unless listed
### Stop if        anything specific to this issue (the standard conditions below always apply)
```

Two one-line forms replace the whole brief: `not ready: <question>` (no executor may take it) and `owner step: <who does what>` (no agent can do it).

* **Decided and self-contained:** no "investigate" or "consider" steps, nothing that points to a chat. An open question makes it `not ready`.
* **Anchors** are path and symbol; a line number is a hint at the base revision.
* **Verify** checks behavior, not the implementation, and runs on the uncommitted tree (`pnpm --filter <pkg> exec vitest run <file>`, `go test ./internal/<pkg>/... -run <Name>`). CI on `master` belongs to the acceptance criteria, not to Verify.
* **Size:** about 5 files and 200 changed lines at most; otherwise split.
* **Check before filing:** every anchor exists at the base revision, and the step-1 test fails as stated.
* **Standard stop conditions:** a branch for the issue already exists (`git ls-remote --heads origin | grep -E '/(issue-)?<n>-'`); an anchor is missing; the failing test already passes; the fix needs an unlisted file, dependency or migration; a Verify command fails for an unexplained reason. The executor then reports what it found and stops.
* **Report:** starts with `STATUS: DONE` or `STATUS: BLOCKED`, then commands with results and the diff stat; for BLOCKED, the blocker and what was tried.

## Updating

* The body is the current truth; comments are the history. Edit the body, then comment what changed and why. No "Update", "Corrections" or "Status as of" sections; a wrong claim is struck through and marked **refuted** with its evidence.
* Edit through a file with the Edit or Write tool: `gh issue view <n> --json body -q .body > <file>`, edit, `gh issue edit <n> --body-file <file>`, read the body back. The issue hook blocks `sed -i`, heredocs and Python patches.
* When a `Refs #<n>` commit moves an anchored file, re-check the anchors and move the base revision.

## Working on an issue

* No branch for it exists and no handoff is newer than the last completion or status comment. In an older worktree, read the rules from `git show origin/dev:docs/development/issue-writing.md`.
* Reproduce on `origin/dev`. If it no longer reproduces, comment what was run on which revision and change nothing.
* Branch `fix/<n>-<slug>` (or `feature/`, `chore/`); follow the brief; write the failing test first.
* Commits say `Refs #<n>`, never `Fixes`, `Closes` or `Resolves`: GitHub would close the issue on reaching `master`, before CI passes.
* Tick each acceptance criterion when it is shown.

## Findings along the way

* A finding in the same files, subsystem or acceptance criteria is part of the task: fix it and note it in the issue.
* A separate finding is filed in the same turn without asking, and reported as one line with its link.
* A check that has to wait (match end, deploy, timer) goes into the acceptance checklist with its trigger, or into a scheduled task.

## Closing

Completed only when the definition of done in [`CLAUDE.md`](../../.claude/CLAUDE.md) holds and the `Completion evidence — 100% verified` comment is posted ([completion-evidence.md](./completion-evidence.md)). Parallel task agents stop at their handoff comment and never close.

| Outcome | `--reason` | Also |
|---|---|---|
| Done, evidence posted | `completed` | — |
| Duplicate | `not planned` | move anything unique first; `Duplicate of #<m>`; label `duplicate` |
| Filed by mistake | `not planned` | label `invalid`, one-line reason |
| Won't do, superseded, infeasible | `not planned` | label `wontfix` or `Superseded by #<m>`, plus any workaround |
| Cannot reproduce | do not close yet | comment what was tried, where, and what is missing |
| Work remains | do not close | `## Close-out status — not complete` comment |

* "Закрой" means finish the work, then close. Every in-area issue filed during the task is fixed first.
* An acceptance criterion is never reworded at closing. Changing one needs the owner's own words naming it and its new text, quoted in an issue comment before the close. "Закрой" or "сделай все" is not that.
* A criterion that missed its target stays failed until a change aimed at its cause is measured again; both results are recorded.

## Reopening

* A fix reverted or its deploy rolled back (migrations are never undone): reopen with the revert SHA, why, and what the next attempt must handle; un-tick the affected criteria.
* The same bug back from the same cause soon after: reopen with the new evidence. After a release or from another cause: a new issue `Regression of #<n>` with the last good and first bad commit.
* Reopening a not-planned or duplicate close needs new evidence that changes the decision.
