# Writing issues

Applies to every contributor and every coding agent, including agents that are handed one issue to write. An issue is not a note about a symptom: it carries the best available solution, reached by the analysis below. Go **deeper** on the problem; do not widen its scope. Completion evidence for closing an issue is a separate procedure: [completion-evidence.md](./completion-evidence.md).

Contents: [four points](#before-filing-think-through-four-points) · [contents](#what-the-issue-contains) · [size](#size-budget) · [hygiene](#hygiene) · [reproducing](#reproducing) · [layout](#layout) · [executor brief](#executor-brief) · [updating](#updating-an-issue) · [working on](#working-on-an-issue) · [follow-up findings](#follow-up-findings) · [closing](#closing) · [reopening](#reverts-regressions-and-reopening)

## Before filing: think through four points

Do the research; do not guess. Read the sources yourself and cite them.

1. **Expert view.** What would a leading specialist in this exact area do that the reporter is not asking for or is missing? Name the gaps: failure modes nobody checked, measurements that were never taken, neighbouring defects the same root cause explains, operational and rollback concerns.
2. **Primary sources.** The rawest data and materials a specialist would use instead of pre-digested summaries: the code and tests at the exact revision, raw logs and traces, database rows, vendor or protocol specifications, official documentation for the installed version, captured responses. Cite paths, line ranges, queries and URLs, and keep verified facts apart from assumptions.
3. **Methods and tools.** The concrete best methods and tools to resolve it (reproduction harness, profiler, mutation testing, contract tests, benchmarks, static analysis, migration dry run, and so on) and why each fits. Prefer what the repository already uses; justify any new dependency.
4. **Independent evidence.** The evidence that would prove the result correct without relying on the author or on the reviewing agent: failing-before and passing-after tests, tool-generated measurements, CI run ids, raw before/after captures, results on a real environment, an external reference, a reviewer who sees only the diff. State the acceptance criteria in terms of that evidence.

## What the issue contains

* **Recommended solution**: the decided best solution, not only the problem. Rejected alternatives are listed with one reason each; the issue never hands the reader a menu to choose from. A choice only the owner can make (product scope, money, production) is stated once as an explicit question under **Owner decision**, with the recommendation.
* Steps that change production are never part of a panel issue, an owner sub-issue included: production is a read-only source of facts. A production change the owner may want is one **Owner decision** line (what, why, the recommendation), never numbered steps or an acceptance criterion.
* Summary, reproduction steps, observed and expected behavior, suspected root cause, relevant logs and evidence, affected files with verified paths and lines, next steps.
* **Expert view**, **Primary sources**, **Methods and tools**, **Independent evidence and acceptance criteria** as explicit sections.
* A clear split between **verified** facts and **hypotheses**.
* A short out-of-scope list for separate findings; a separate finding that deserves its own issue gets its own issue.
* An **executor brief** whenever an agent may implement the issue (see [Executor brief](#executor-brief)).

## Size budget

* **Title:** at most 100 characters, in the form `<area>: <observable wrong behavior>` (`rbac: explicit-mode roles can change the map`).
* **Body:** at most about 1,500 words, executor brief included. Long command output, logs and query results go inside a `<details>` block or in a comment and are cited from the body. Only raw output goes in `<details>`; the executor brief, criteria and analysis count against the budget wherever they sit. In this repository every body under 500 words was closed and most bodies over 3,000 words stalled open.
* **Too big to fit** means more than one concern: split it into a parent and sub-issues instead of growing the body. A body over budget is split before it is posted, never filed anyway.
* The budget holds for every later edit too. An edit that leaves an existing body over budget trims it in the same edit: collapse history into the current truth, move raw output into `<details>`, or split.

## Hygiene

* English. Search for duplicates first and add to an existing open issue instead of filing a second one.
* No secrets, credentials, production addresses or personal data (player names, EOS or Steam ids, game-server addresses and ports).
* Never gather evidence by probing production game servers; use read-only database queries, logs, code, or the test server.
* Labels from the repository's existing set; one concern per issue.
* Before posting a body **or a comment**, scan it for IPv4 addresses, `token`, `password`, `key=` and long hex or base64 strings, and replace real ids with synthetic ids of the same shape.

## Reproducing

* Pin the revision (`git rev-parse --short origin/dev`); every fact in the issue holds "as of" that revision.
* Build a minimal reproduction: the least setup that still shows the problem, complete enough to run as written, preferably on synthetic data generated in the reproduction itself. Then follow your own steps once more from scratch.
* State how often it happens: always, N of M runs, or once. A regression names the last good and the first bad commit (`git bisect run <script>` when the reproduction is scriptable).

## Layout

Title: the observable wrong behavior, recognisable in a list, under about 100 characters, without "fix", "improve" or "issue with". The body uses these sections in this order. A feature or task replaces reproduction, observed, expected and root cause with **Problem**, **Current behavior** and **Proposed behavior**.

```
## Summary              3-5 lines: what breaks, who is affected and how badly, the recommended fix, the revision examined
## Reproduction steps   numbered, minimal, copy-pasteable, synthetic data; frequency
## Observed behavior
## Expected behavior
## Root cause           every point marked verified (path:line, output) or hypothesis
## Evidence             commands with output, query results, log excerpts, measurements
## Affected files       verified paths and line ranges, every call site
## Impact               who sees what, data at risk, frequency, workaround
## Recommended solution the decided fix, then rejected alternatives with one reason each; tests, docs, migration and rollback
## Expert view
## Primary sources
## Methods and tools
## Acceptance criteria  checkboxes, each provable by independent evidence
## Out of scope         separate findings, each linked to its own issue
## Executor brief       the form below; required whenever an agent may implement the issue
```

One effort split across several issues gets a parent issue with sub-issues; ordering between issues is recorded as "blocked by", and children that touch different files with no ordering between them are marked `parallel` in the parent's checklist so a wave can take them together. The stand has `gh` 2.102 from the [GitHub CLI apt repository](https://github.com/cli/cli/blob/trunk/docs/install_linux.md); 2.94 and later set and show both relations directly:

```bash
gh issue create --parent <parent> --blocked-by <blocker> ...          # while filing
gh issue edit <parent> --add-sub-issue <child>,<child>
gh issue edit <blocked> --add-blocked-by <blocker>
gh issue view <n> --json parent,subIssues,blockedBy,blocking           # check them
```

With an older `gh` (`gh --version` below 2.94, e.g. a cloud sandbox), use the REST API, which takes the numeric issue `id`, not the number: `gh api "repos/{owner}/{repo}/issues/<parent>/sub_issues" -F sub_issue_id="$(gh api "repos/{owner}/{repo}/issues/<child>" --jq .id)"`, and `.../issues/<blocked>/dependencies/blocked_by -F issue_id=...` for blocked-by.

## Executor brief

The analysis above is written for a reviewer. The brief is written for the agent that implements the fix, which may be a smaller model (`pnpm solve:issues -- <n> --model ...`, Copilot, a subagent) that sees only the issue body and the repository rules, not this conversation and not later comments. The writer makes every decision; the executor follows steps and proves the result. Fill every field; write `none` rather than leaving one out. Only two forms replace the whole brief: `not ready: <question>` (an executor must not take it) and `owner step: <who does what>` (no agent can do it).

```
## Executor brief
### Goal              one sentence: the behavior that changes, observable from outside
### Base revision     dev @ <short sha>; every anchor below was checked at it
### Files to change   one line each: path — symbol (function, class, test name) — what changes; line numbers only as "~L123 @<sha>"
### Pattern to copy   path:symbol of an existing implementation to mirror, or none
### Must keep working existing behavior and test names that must still pass unchanged, or none
### Decisions made    the chosen approach and the rejected alternatives with one reason each
### Steps             numbered, one edit or one command per step:
                      1. write the failing test <path> › <test name>; run <cmd>; it fails with <message>
                      2..n. each edit with the target signature, type or snippet; text and comment
                            edits give the exact old text and the final, already wrapped new text
### Verify            exact commands and the expected result (test names passing, exit 0)
### Do not touch      paths and areas outside the change; new dependencies, migrations, CI files unless listed
### Stop and ask      conditions that mean the brief is wrong (see below)
### Report back       starts with `STATUS: DONE` or `STATUS: BLOCKED`; then the evidence, at most about 300 words: commands run with result lines, test names, diff stat; for BLOCKED the blocker and what was tried
### Size              files and changed lines expected; above the limit, split
```

Rules for the brief:

* **Self-contained.** Everything the executor needs is in the body: no "as discussed", no pointers to comments or chats. Comments added after work starts are not seen, so a change of plan is an edit of the body.
* **Anchors that survive drift.** Name the path and the symbol; a line number is only a hint pinned to the base revision. Exact file locations are the single most useful hint for weaker models; keep them precise rather than many.
* **Decided, not open.** "Investigate", "consider", "improve" and "make sure it works" are not steps. Ambiguity is resolved by the writer; an open question means the issue is not ready for an executor (leave the brief as `not ready: <question>`).
* **Test first.** Step 1 is the failing test with its exact command and failure message, so the executor can see the bug before touching code.
* **Outcomes, not paths.** Tests and checks assert the behavior from Goal, not exact wording, private helpers or an internal structure, so that any correct fix passes. Each acceptance criterion is one fact a reviewer in a fresh context can grade on its own, and none contradicts Goal.
* **Runnable acceptance.** Verify lists commands with pass/fail results (`pnpm --filter <pkg> test -- <file>`, `pnpm typecheck`, `go test ./internal/<pkg>/... -run <Name>`), never prose. Every check must hold on the uncommitted working tree: diff checks use `git diff --stat origin/dev`, not `origin/dev...HEAD`. A negative check (`git grep` expecting no hits) is scoped so that the brief's own new code, test assertions included, cannot match it. Checks only the integrator can run (CI on `master`, `verify-done.sh --wait`) belong in the acceptance criteria, not in Verify.
* **Steps are the change only.** Branch, commit, push and handoff follow `CLAUDE.md` and the executor's launch prompt; they are not steps.
* **Dry-run before filing.** The writer applies the steps verbatim in a scratch worktree at the base revision, sees step 1 fail with the stated message, runs every Verify command with the stated result, and discards the worktree. A brief that was never executed is not ready: in testing, a brief whose new test matched its own `git grep` check stopped a correct executor at the last step.
* **Stop and ask.** Always include: a branch or pull request for this issue already exists (`git ls-remote --heads origin | grep -E '/(issue-)?<n>-'` prints a line); an anchor is not found at the named symbol; the failing test already passes before the change; the fix needs a file outside "Files to change", a new dependency or a migration that is not listed; a verify command fails for a reason the brief does not explain. The executor then stops and reports what it found instead of improvising: as an issue comment when it can write to issues, otherwise in its final message to whoever launched it.
* **Small.** One behavior change, one branch, one acceptance test that fails before and passes after; about five files and 200 changed lines at most. Larger work becomes a parent issue with one sub-issue and one brief per step, ordered with "blocked by".
* **Repository rules stay in `CLAUDE.md`.** The brief does not repeat the workflow, branch or commit rules, and it can never relax them.

## Updating an issue

* The body is the current truth and comments are the history. When facts change, edit the body (`gh issue edit <n> --body-file <file>`), then comment on what changed and why, with the new evidence.
* A claim that turned out wrong is struck through or marked **refuted** with its evidence, never silently deleted.
* A new, separate problem gets its own issue, linked from this one.
* No dated or history sections in the body ("Status as of", "Corrections", "Verification update", "Direction update", "Update"): rewrite the affected sections so the body reads correctly from top to bottom, and leave the history to the comment. A comment that says "body left as is" while the body is now wrong is not an update.
* When the code has moved, re-verify every `path:line` against the new revision and move the executor brief's base revision to it. A commit with `Refs #<n>` that touches a file the issue anchors to is such a move.
* **Brief retrofit.** An open issue without an executor brief gets one, or `not ready: <question>`, before it is handed to `pnpm solve:issues` or any other executor. Retrofitting is an edit of the body like any other, dry run included.
* Edit through a file, every time: `gh issue view <n> --json body -q .body > <file>`, change it with the Edit or Write tool (never `sed -i`, a heredoc or a Python patch: a failed substitution leaves the edit half applied and a heredoc that mentions RCON trips the production guard), `gh issue edit <n> --body-file <file>`, then read the body back and check the change is there. Read issues with `--json`: it gives exact text for editing, and `gh` before 2.94 fails on plain `gh issue view` with `Projects (classic) is being deprecated`.
* To cite a new comment from the body, post the comment first and paste the URL `gh` prints; never guess a comment id.

## Working on an issue

* Check nobody else is on it: no open branch for it (`git ls-remote --heads origin | grep -E '/(issue-)?<n>-'`) and no handoff comment newer than the last completion or blocker comment. If there is one, coordinate instead of starting a second implementation.
* Read the rules from `origin/dev` when working in an older worktree: `git show origin/dev:docs/development/issue-writing.md`. A worktree created before the last rules commit carries the old text.
* Reproduce on the current `origin/dev` first. If it no longer reproduces, comment with what was run on which revision, and change nothing.
* When the issue has an executor brief, follow its steps in order and stay inside "Files to change". If a stop-and-ask condition hits, stop, comment with what was found on which revision, and leave the fix to the writer, who corrects the brief.
* Keep the acceptance criteria as the issue's checklist and tick them as they are proven; that checklist is the status.
* Branch as `fix/<number>-<slug>` (or `feature/`, `chore/`). The regression test is written first and seen failing for the reason in the issue.
* Commit messages reference the issue with `Refs #<n>`. **Never use closing keywords** (`Fixes`, `Closes`, `Resolves #<n>`) in commits: GitHub acts on them when the commit reaches the default branch, which here is the fast-forward of `master`, before `ci` and `verify-done.sh` have passed. The issue would close before the work is done.

## Follow-up findings

* File every separate finding in the same turn it is found, without asking which ones; report each as one line with its link.
* A finding inside the area of the task being worked on is part of that task: fix it, test it, and record it in the issue. It is not parked as an open issue "for later". *In the area* means it touches the same files, the same subsystem (bans, rcon, log-ingest, …) or the same acceptance criteria as the current task.
* Before closing an issue or reporting a task done, check for in-area issues filed during the task: each is fixed, or the report names it with the reason it could not be fixed now. An open issue with work an agent can do is never reported as "waiting".
* A check that has to wait (until a match ends, a deploy lands, a timer fires) is written into the issue's acceptance checklist with its trigger, or scheduled as a persistent task. A reminder that lives only in the current session is lost with it.

## Closing

* **Completed:** only after the definition of done in [`CLAUDE.md`](../../CLAUDE.md) holds and the `Completion evidence — 100% verified` comment from [completion-evidence.md](./completion-evidence.md) is posted. Then `gh issue close <n> --reason completed`. Parallel task agents stop at the handoff comment and never close.
Pick the close reason from the outcome, never from what makes the list look finished:

| Outcome | `--reason` | Also |
|---|---|---|
| Done, evidence posted | `completed` | — |
| Duplicate | `not planned` | `Duplicate of #<m>`, label `duplicate` |
| Not a bug, filed by mistake | `not planned` | label `invalid`, one-line reason |
| Won't do, superseded, infeasible | `not planned` | label `wontfix` or `Superseded by #<m>` |
| Work remains | do not close | progress or blocker comment |

A comment that says "not done" or "closed at the owner's request" never goes with `completed`. An acceptance criterion is never reworded at closing to fit the result: changing a criterion is an owner decision recorded before the close, and a criterion that missed its target stays failed. An owner decision is the owner's own words naming the criterion and its new text, quoted in an issue comment with a link to where they were said; a general "закрой" or "сделай все" is not one, and an integrator's "reversible restatement" is not allowed. A failed criterion may be measured again only after a change aimed at its cause, with both results recorded. "Закрой задачи" from the owner means finish them, not close them unfinished.

* **Duplicate:** move anything unique to the original first, comment `Duplicate of #<m>` (GitHub recognises the phrase), and close with `--reason "not planned"`.
* **Not planned:** close with `--reason "not planned"` and a comment giving the reason (out of scope, infeasible, superseded by #<m>) and any workaround.
* **Cannot reproduce:** comment with exactly what was tried, on which revision and environment, and what detail is missing. Close only after the reporter has had time to answer, or when the owner says so.

## Reverts, regressions and reopening

* **A fix is reverted, or its deploy is rolled back** (`deploy.yml -f sha=<sha>` does not undo migrations): reopen with `gh issue reopen <n> --comment ...`. Give the revert SHA, why it was reverted with evidence, and what the next attempt must handle. Un-tick the affected criteria and post a superseding comment if a completion comment exists.
* **A closed bug comes back:** if it comes back soon and from the same cause, reopen the issue with the new evidence. If it comes back after a release or from a different cause, file a new issue linked as `Regression of #<n>`, with the last good and first bad commit.
* **Reopening a "not planned" or duplicate close** needs new evidence that changes the decision, stated in the reopening comment.

## Sources

Executor brief: GitHub's [best practices for Copilot coding agent tasks](https://docs.github.com/en/copilot/tutorials/coding-agent/get-the-best-results) (clear problem, complete acceptance criteria, which files to change) and [what the agent sees](https://docs.github.com/en/copilot/how-tos/use-copilot-agents/cloud-agent/use-cloud-agent-on-github) (comments added later are not), [Devin's guidance](https://docs.devin.ai/essential-guidelines/instructing-devin-effectively) (make the decisions, define validation, split into verifiable sub-tasks), [Claude Code best practices](https://code.claude.com/docs/en/best-practices) (failing test first, pass/fail checks, out of scope, evidence instead of assertions), [Spec Kit's task template](https://github.com/github/spec-kit/blob/main/templates/tasks-template.md) (exact paths, numbered steps, tests that fail first), [Ambig-SWE](https://arxiv.org/abs/2502.13069) (file locations lift weaker models most; models rarely notice underspecification on their own), and Anthropic's [Building effective agents](https://www.anthropic.com/engineering/building-effective-agents) (orchestrator and workers, unambiguous tool inputs).

Size, outcome-based checks and follow-up rules: this repository's own record (an audit of #2–#215 and of the Claude Code and T3 Code sessions that wrote them, 2026-10-20: bodies under 500 words were all closed, most over 3,000 words stalled; 19 issues stayed open after their fix reached `master`, #218), Anthropic's [Demystifying evals for AI agents](https://www.anthropic.com/engineering/demystifying-evals-for-ai-agents) (grade outcomes, not paths; criteria two experts would grade the same), Managed Agents [outcomes](https://platform.claude.com/docs/en/managed-agents/define-outcomes) (each rubric criterion graded independently in a fresh context), [Effective context engineering](https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents) (condensed subagent reports), Kiro's [bugfix specs](https://kiro.dev/docs/specs/) (behavior that must stay unchanged), Ehsani et al., [Why agent pull requests get rejected](https://arxiv.org/abs/2601.15195) (duplicates of existing work and larger diffs are the top rejection causes), and the GitHub CLI [sub-issue and dependency flags](https://github.blog/changelog/2026-06-10-manage-sub-issues-types-and-dependencies-from-github-cli/) (2.94).

Filing and lifecycle: [Mozilla bug writing guidelines](https://developer.mozilla.org/en-US/docs/Mozilla/QA/Bug_writing_guidelines) (one problem per report, precise steps, expected and actual results), Simon Tatham's [How to Report Bugs Effectively](https://www.chiark.greenend.org.uk/~sgtatham/bugs.html) (facts kept apart from speculation, re-checking your own steps), Stack Overflow's [minimal reproducible example](https://stackoverflow.com/help/minimal-reproducible-example), [scikit-learn triage](https://scikit-learn.org/stable/developers/bug_triaging.html) and [minimal reproducers](https://scikit-learn.org/stable/developers/minimal_reproducer.html), [matplotlib triage](https://matplotlib.org/devdocs/devel/triage.html) (regressions), and GitHub's docs on [closing keywords](https://docs.github.com/en/get-started/writing-on-github/working-with-advanced-formatting/using-keywords-in-issues-and-pull-requests) (they act only on the default branch) and on [sub-issues and dependencies](https://docs.github.com/en/issues/tracking-your-work-with-issues/learning-about-issues/about-issues).
