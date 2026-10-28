# Writing issues

How contributors and agents file, update, work on and close GitHub issues here. Closing comments: [completion-evidence.md](./completion-evidence.md).

An issue is read by a person deciding and by an agent implementing. Both need the same few things: what is wrong, the decided fix, how to check it. Write only that; length is not quality. Why each rule below exists, with the incident or measurement behind it: [issue-rules-evidence.md](./issue-rules-evidence.md).

## Before filing

1. Search for a duplicate: `gh issue list --state all --search "<terms> in:title,body"`. If one is open, add to it. Search again right before `gh issue create`: parallel sessions have filed the same finding minutes apart.
2. Reproduce on `origin/dev` (`git rev-parse --short origin/dev`) with the least setup and synthetic data. For a regression, name the last good and first bad commit (`git bisect run`).
3. Find the root cause in the code and raw data (code and tests at that revision, logs, database rows, docs for the installed version). Mark each claim *verified* (with `path:line` or output) or *hypothesis*. The decided fix rests only on verified claims: check a hypothesis it needs, or the brief is `not ready: <what to check>`.
4. Decide the fix. Ask what a specialist would also check: every other reader and writer of what changes (find them with a search command, not memory), the existing data the change meets (rows, files, configs written by earlier releases), failure modes, rollback. Put the answers in Solution details and the brief's Keep working, not in separate essays. A choice only the owner can make (scope, money, production) is one **Owner decision** line with a recommendation.
5. Define acceptance criteria as observable behavior that someone other than the author can check: a test that fails before and passes after, a measurement, a CI run, a before/after capture. Each one is reachable without touching a Do not touch path, and every name, string and default a test asserts is written in the issue.

Never probe production game servers. A panel issue has no steps that change production; a wanted production change is one Owner decision line.

## Layout

* English, one concern per issue, labels from the existing set.
* **Title:** at most 100 characters, `<area>: <observable wrong behavior>`, e.g. `rbac: explicit-mode roles can change the map`.
* **Problem and Solution:** at most 750 characters each, in plain sentences. Problem says what is wrong, for whom and how often; Solution says the fix, why, and the rejected alternative in a few words.
* **Body:** at most 1,000 words of prose; fenced code (test code, commands) and `<details>` (raw output) do not count. A typical bug fits in 500. Say each explanation once; a `path:line` or a captured failure may appear wherever a step needs it. Over the limit means split into a parent and sub-issues.
* **No secrets or personal data:** no credentials, production addresses, player names, Steam or EOS ids. Scan for IPv4 addresses, `token`, `password`, `key=` and long hex or base64 strings; use synthetic ids of the same shape.

The issue hook rejects a new issue without Problem and Solution, either section over 750 characters, over 1,000 words of prose, or without an Executor brief that passes the checks in [Executor brief](#executor-brief).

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

## Executor brief

For the agent that implements the fix, possibly a smaller model that sees only the issue and the repository rules. The writer makes every decision; the executor follows the steps. A weak executor drops instructions as their number grows and cannot recover a decision the writer left open, so the brief is short and every step is a transcription, not a judgment.

```
## Executor brief
### Base revision  dev @ <short sha>; written for a small | large model
### Files          path — symbol — what changes; an existing implementation to copy, if any
### Steps          1. failing test <path> › <name>; `<cmd>` fails with <message>
                   2..n. one edit per step: the exact old and new text, or the target signature and its behavior
### Verify         exact commands and the named tests that must pass
### Keep working   behavior and existing data the change must not break, each with the test or command that shows it; the search that found every reader and writer (`rg -n '<symbol>' apps packages`) with its hits in a fenced block
### Do not touch   existing tests other than those named in Steps; paths outside the change; no new dependencies, migrations or CI files unless listed
### Stop if        anything specific to this issue (the standard conditions below always apply)
```

Three one-line forms replace the whole brief: `not ready: <what is missing>`, `owner step: <who does what>` (no agent can do it) and `implemented: <branch or commit>` (the work exists and awaits merge or close). `not ready` names an owner decision, a hypothesis to check or a blocking `#<n>`, and no agent implements it, whatever a delegating prompt says.

* **Decided:** no "investigate", "consider" or "implement the logic" steps, no step that rests on a hypothesis, nothing that points to a chat. `small` means every edit step gives the exact old and new text; anything else is written for a `large` model.
* **Anchors** are path and symbol, and an edit quotes the old text the executor searches for; a line number is a hint at the base revision.
* **Verify** checks behavior, not the implementation, and runs on the uncommitted tree (`pnpm --filter <pkg> exec vitest run <file>`, `go test ./internal/<pkg>/... -run <Name>`). It names tests rather than counting them. CI on `master` belongs to the acceptance criteria, not to Verify.
* **Size:** at most 1,500 characters outside code blocks (the issue hook rejects a longer one and a full brief without every field), about 5 files and 200 changed lines, one issue per branch; otherwise split.
* **Check before filing:** every anchor exists at the base revision, the step-1 test fails as stated, the Keep working search was run there, and no acceptance criterion needs a Do not touch path.
* **Conflicts are stops, not choices.** When the brief, an acceptance criterion, Verify, a delegating prompt or the repository rules disagree, or the only way to green is to change a protected test or special-case a test's input, the executor stops and reports the conflict.
* **Standard stop conditions:** a branch for the issue already exists (`git ls-remote --heads origin | grep -E '/(issue-)?<n>-'`) and the issue does not send a new round to it; an anchor is missing; the failing test already passes; the fix needs an unlisted file, dependency or migration; a Verify command fails for an unexplained reason, or still fails after three different fixes; the body differs from the one the executor started from (compare `gh issue view <n> --json body -q .body | sha256sum`; `updatedAt` also moves on every comment). The executor then reports what it found and stops.
* **Report:** starts with `STATUS: DONE` or `STATUS: BLOCKED`, then `Executor: <model>`, commands with results and the diff stat. A BLOCKED report names the blocker and what was tried, and is also posted on the issue as a `## Close-out status — not complete` comment, so the next writer sees where the brief failed.

## Checking an executor's result

Whoever merges a brief-executed branch into `dev` checks it; the executor's report is a claim.

* Run the Verify commands yourself on the branch.
* `git diff --stat origin/dev...<branch>`: an existing test, fixture or CI file changed without being named in the Steps is a finding.
* A reviewer that sees the issue and the diff, not the executor's report, walks every acceptance criterion and Keep working line. Code comments that call the change correct are not evidence. Findings go back as a new round on the same branch, recorded in the issue.

## Updating

* The body is the current truth; comments are the history. Edit the body, then comment what changed and why. No "Update", "Corrections" or "Status as of" sections; a wrong claim is struck through and marked **refuted** with its evidence.
* Edit through a file with the Edit or Write tool: `gh issue view <n> --json body -q .body > <file>`, edit, `gh issue edit <n> --body-file <file>`, read the body back. The issue hook blocks `sed -i`, heredocs and Python patches.
* When a `Refs #<n>` commit moves an anchored file, re-check the anchors and move the base revision.

## Working on an issue

* No branch for it exists (unless the issue sends a new round to it) and no handoff is newer than the last completion or status comment. In an older worktree, read the rules from `git show origin/dev:docs/development/issue-writing.md`.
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
