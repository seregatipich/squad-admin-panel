# Writing issues

How every contributor and agent files, updates, works on and closes GitHub issues in this repository. Closing comments are in [completion-evidence.md](./completion-evidence.md).

Contents: [analysis](#before-filing) · [layout](#layout) · [executor brief](#executor-brief) · [updating](#updating) · [working on an issue](#working-on-an-issue) · [findings along the way](#findings-along-the-way) · [closing](#closing) · [reopening](#reopening)

## Before filing

1. Search open and closed issues for a duplicate (`gh issue list --state all --search "<terms> in:title,body"`). If one is open, add to it instead.
2. Pin the revision (`git rev-parse --short origin/dev`) and reproduce with the least setup that shows the problem, on synthetic data. Note how often it happens. For a regression, name the last good and first bad commit (`git bisect run`).
3. Work through four questions and write the answers into the issue:
   - **Expert view:** what would a specialist in this area check that nobody asked about (failure modes, missing measurements, neighbouring defects with the same cause, rollback)?
   - **Primary sources:** the code and tests at that revision, raw logs, database rows, specs and docs for the installed version. Cite paths, lines, queries and URLs. Mark each fact *verified* or *hypothesis*.
   - **Methods and tools:** what to use to fix and check it, preferring what the repository already uses.
   - **Independent evidence:** what shows the fix works without trusting its author: a test that fails before and passes after, a measurement, a CI run, a before/after capture. The acceptance criteria are written in these terms.
4. Decide the solution. The issue gives one recommendation and lists rejected alternatives with one reason each. A choice only the owner can make (scope, money, production) is one **Owner decision** line with the recommendation.

Never probe production game servers for evidence. Production is a read-only source of facts: a panel issue, owner sub-issues included, has no steps that change production; a wanted production change is one Owner decision line.

## Layout

* English. One concern per issue. Labels from the existing set.
* **Title:** at most 100 characters, `<area>: <observable wrong behavior>`, e.g. `rbac: explicit-mode roles can change the map`.
* **Problem and Solution:** at most 750 characters each (the issue hook rejects a longer one, and a new issue without both). Problem says what is wrong, for whom, and how often; Solution says the fix and why it is the right one, naming the rejected alternative in a few words. Plain sentences, no lists, no evidence: that goes below.
* **Body:** at most about 1,500 words. Raw output (logs, query results) goes in `<details>` or a comment; everything else counts. Over budget means split into a parent and sub-issues before posting. The budget holds for every later edit.
* **No secrets or personal data:** no credentials, production addresses, player names, Steam or EOS ids. Before posting a body or comment, scan it for IPv4 addresses, `token`, `password`, `key=` and long hex or base64 strings, and use synthetic ids of the same shape.

```
## Problem              ≤750 characters: what is wrong, for whom, how often; the revision examined
## Solution             ≤750 characters: the fix and why; the rejected alternative in a few words
## Reproduction steps   numbered, copy-pasteable, synthetic data; how often
## Observed behavior
## Expected behavior
## Root cause           each point verified (path:line, output) or hypothesis
## Evidence             commands with output, queries, log excerpts
## Affected files       paths and line ranges, every call site
## Impact               who sees what, data at risk, workaround
## Solution details     the fix step by step; rejected alternatives with a reason; tests, docs, migration, rollback
## Expert view
## Primary sources
## Methods and tools
## Acceptance criteria  checkboxes, each one fact shown by independent evidence
## Out of scope         separate findings, each linked to its own issue
## Executor brief       below
```

A feature or task keeps Problem and Solution and replaces reproduction, observed, expected and root cause with **Current behavior** and **Proposed behavior**.

Example of the two sections:

```
## Problem
Unbanning a player in the panel leaves their line in Bans.cfg, so the game keeps the ban after the next map change while the panel shows them unbanned. Hits every unban made from the panel since the bans rewrite (dev @ 1a2b3c4d); the only workaround is editing Bans.cfg by hand.

## Solution
Remove the player's line from Bans.cfg in the same bridge write that marks the ban reverted, and fail the unban if the line is still there on read-back. Doing it in the nightly sync instead was rejected: the player would stay banned until then.
```

Split work: a parent issue with sub-issues, order between them as "blocked by", and children that can run together marked `parallel` in the parent's checklist. With `gh` 2.94 or later (the stand has 2.102):

```bash
gh issue create --parent <parent> --blocked-by <blocker> ...
gh issue edit <parent> --add-sub-issue <child>,<child>
gh issue edit <blocked> --add-blocked-by <blocker>
gh issue view <n> --json parent,subIssues,blockedBy,blocking
```

An older `gh` (a cloud sandbox) uses REST with the numeric issue `id`: `gh api "repos/{owner}/{repo}/issues/<parent>/sub_issues" -F sub_issue_id="$(gh api "repos/{owner}/{repo}/issues/<child>" --jq .id)"`.

## Executor brief

The brief is for the agent that implements the fix, possibly a smaller model that sees only the issue body and the repository rules. The writer makes every decision; the executor follows the steps. Fill every field, writing `none` where nothing applies. Two forms replace the whole brief: `not ready: <question>` (no executor may take it) and `owner step: <who does what>` (no agent can do it).

```
## Executor brief
### Goal              one sentence: the behavior that changes, observable from outside
### Base revision     dev @ <short sha>; every anchor below was checked at it
### Files to change   path — symbol — what changes; line numbers only as "~L123 @<sha>"
### Pattern to copy   path:symbol of an existing implementation to mirror, or none
### Must keep working existing behavior and test names that must still pass, or none
### Decisions made    the chosen approach; rejected alternatives with one reason each
### Steps             1. write the failing test <path> › <name>; run <cmd>; it fails with <message>
                      2..n. one edit or command per step, with the target signature or the exact old and new text
### Verify            exact commands and their expected result
### Do not touch      paths and areas outside the change; no new dependencies, migrations or CI files unless listed
### Stop and ask      the conditions below, plus any specific to this issue
### Report back       starts with `STATUS: DONE` or `STATUS: BLOCKED`; then commands with results, test names, diff stat (about 300 words); for BLOCKED the blocker and what was tried
### Size              files and changed lines; about 5 files and 200 lines at most, otherwise split
```

* **Self-contained:** nothing points to chats or comments; a change of plan is an edit of the body.
* **Anchors:** path and symbol; a line number is only a hint at the base revision.
* **Decided:** no "investigate", "consider" or "make sure it works" steps. An open question makes the brief `not ready: <question>`.
* **Checks test behavior, not implementation:** any correct fix passes. Verify commands are runnable (`pnpm --filter <pkg> exec vitest run <file>`, `go test ./internal/<pkg>/... -run <Name>`) and hold on the uncommitted tree (`git diff --stat origin/dev`). A `git grep` that expects no hits must not match the brief's own new code. CI on `master` and `verify-done.sh --wait` belong to the acceptance criteria, not to Verify.
* **Steps are the change only;** branching, commits and handoff follow `CLAUDE.md`.
* **Stop and ask always includes:** a branch for this issue already exists (`git ls-remote --heads origin | grep -E '/(issue-)?<n>-'` prints a line); an anchor is missing; the failing test already passes; the fix needs an unlisted file, dependency or migration; a Verify command fails for an unexplained reason. The executor then reports what it found instead of improvising.
* **Dry-run before filing:** the writer applies the steps verbatim in a scratch worktree at the base revision, sees step 1 fail as stated, runs every Verify command, and removes the worktree.

## Updating

* The body is the current truth; comments are the history. Edit the body, then comment what changed and why.
* Rewrite the affected sections so the body reads correctly top to bottom. No dated or history sections ("Status as of", "Corrections", "Update"). A wrong claim is struck through and marked **refuted** with its evidence.
* Edit through a file, every time: `gh issue view <n> --json body -q .body > <file>`, change it with the Edit or Write tool, `gh issue edit <n> --body-file <file>`, then read the body back. Never `sed -i`, heredocs or Python patches (the issue hook blocks them). To cite a new comment, post it first and use the URL `gh` prints.
* When the code moves (a `Refs #<n>` commit touches an anchored file), re-check every `path:line` and move the brief's base revision.
* An open issue without a brief gets one, or `not ready: <question>`, before it goes to any executor.

## Working on an issue

* Check nobody else is on it: no branch for it and no handoff newer than the last completion or status comment. In an older worktree, read the rules with `git show origin/dev:docs/development/issue-writing.md`.
* Reproduce on the current `origin/dev`. If it no longer reproduces, comment what was run on which revision and change nothing.
* Follow the brief's steps and stay inside "Files to change"; on a stop-and-ask condition, report and stop.
* Branch `fix/<n>-<slug>` (or `feature/`, `chore/`). Write the regression test first and see it fail.
* Commits say `Refs #<n>`. Never `Fixes`, `Closes` or `Resolves #<n>`: GitHub closes the issue when the commit reaches `master`, before CI and `verify-done.sh` pass.
* Tick each acceptance criterion when it is shown; that checklist is the status.

## Findings along the way

* A finding in the same area as the current task (same files, subsystem or acceptance criteria) is part of the task: fix it and record it in the issue.
* A separate finding is filed in the same turn, without asking, and reported as one line with its link.
* A check that has to wait (match end, deploy, timer) goes into the acceptance checklist with its trigger, or into a scheduled task, never only into the session.
* Before closing or reporting done, every in-area issue filed during the task is fixed.

## Closing

Completed only after the definition of done in [`CLAUDE.md`](../../CLAUDE.md) holds and the `Completion evidence — 100% verified` comment is posted ([completion-evidence.md](./completion-evidence.md)). Parallel task agents stop at their handoff comment and never close.

| Outcome | `--reason` | Also |
|---|---|---|
| Done, evidence posted | `completed` | — |
| Duplicate | `not planned` | move anything unique first; `Duplicate of #<m>`; label `duplicate` |
| Filed by mistake | `not planned` | label `invalid`, one-line reason |
| Won't do, superseded, infeasible | `not planned` | label `wontfix` or `Superseded by #<m>`, plus any workaround |
| Cannot reproduce | wait for the reporter or the owner | comment what was tried, where, and what is missing |
| Work remains | do not close | `## Close-out status — not complete` comment |

* "Закрой" from the owner means finish the work, then close.
* An acceptance criterion is never reworded at closing. Changing one is an owner decision made before the close: the owner's own words naming the criterion and its new text, quoted in an issue comment. "Закрой" or "сделай все" is not such a decision.
* A criterion that missed its target stays failed. It is measured again only after a change aimed at its cause, with both results recorded.

## Reopening

* A fix reverted, or its deploy rolled back (that never undoes migrations): reopen with the revert SHA, why, and what the next attempt must handle; un-tick the affected criteria.
* A closed bug back from the same cause soon after: reopen with the new evidence. Back after a release or from another cause: a new issue `Regression of #<n>` with the last good and first bad commit.
* Reopening a not-planned or duplicate close needs new evidence that changes the decision.

## Sources

[Anthropic skill authoring best practices](https://platform.claude.com/docs/en/agents-and-tools/agent-skills/best-practices), [Claude Code best practices](https://code.claude.com/docs/en/best-practices), [Demystifying evals for AI agents](https://www.anthropic.com/engineering/demystifying-evals-for-ai-agents), GitHub's [Copilot coding agent task guidance](https://docs.github.com/en/copilot/tutorials/coding-agent/get-the-best-results), [Devin's guidance](https://docs.devin.ai/essential-guidelines/instructing-devin-effectively), [Spec Kit tasks template](https://github.com/github/spec-kit/blob/main/templates/tasks-template.md), [Ambig-SWE](https://arxiv.org/abs/2502.13069), [Why agent pull requests get rejected](https://arxiv.org/abs/2601.15195), [Kiro bugfix specs](https://kiro.dev/docs/specs/), [Mozilla bug writing guidelines](https://developer.mozilla.org/en-US/docs/Mozilla/QA/Bug_writing_guidelines), [How to Report Bugs Effectively](https://www.chiark.greenend.org.uk/~sgtatham/bugs.html), GitHub docs on [closing keywords](https://docs.github.com/en/get-started/writing-on-github/working-with-advanced-formatting/using-keywords-in-issues-and-pull-requests) and [sub-issues](https://docs.github.com/en/issues/tracking-your-work-with-issues/learning-about-issues/about-issues), and this repository's audits of its own issues and agent sessions (2026-10-20 to 2026-10-23, #218).
