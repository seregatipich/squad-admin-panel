# Writing issues

Applies to every contributor and every coding agent, including agents that are handed one issue to write. An issue is not a note about a symptom: it carries the best available solution, reached by the analysis below. Go **deeper** on the problem; do not widen its scope. Completion evidence for closing an issue is a separate procedure: [completion-evidence.md](./completion-evidence.md).

## Before filing: think through four points

Do the research; do not guess. Read the sources yourself and cite them.

1. **Expert view.** What would a leading specialist in this exact area do that the reporter is not asking for or is missing? Name the gaps: failure modes nobody checked, measurements that were never taken, neighbouring defects the same root cause explains, operational and rollback concerns.
2. **Primary sources.** The rawest data and materials a specialist would use instead of pre-digested summaries: the code and tests at the exact revision, raw logs and traces, database rows, vendor or protocol specifications, official documentation for the installed version, captured responses. Cite paths, line ranges, queries and URLs, and keep verified facts apart from assumptions.
3. **Methods and tools.** The concrete best methods and tools to resolve it (reproduction harness, profiler, mutation testing, contract tests, benchmarks, static analysis, migration dry run, and so on) and why each fits. Prefer what the repository already uses; justify any new dependency.
4. **Independent evidence.** The evidence that would prove the result correct without relying on the author or on the reviewing agent: failing-before and passing-after tests, tool-generated measurements, CI run ids, raw before/after captures, results on a real environment, an external reference, a reviewer who sees only the diff. State the acceptance criteria in terms of that evidence.

## What the issue contains

* **Recommended solution**: the best solution, or ranked options with trade-offs and a recommendation, not only the problem.
* Summary, reproduction steps, observed and expected behavior, suspected root cause, relevant logs and evidence, affected files with verified paths and lines, next steps.
* **Expert view**, **Primary sources**, **Methods and tools**, **Independent evidence and acceptance criteria** as explicit sections.
* A clear split between **verified** facts and **hypotheses**.
* A short out-of-scope list for separate findings; a separate finding that deserves its own issue gets its own issue.

## Hygiene

* English. Search for duplicates first and add to an existing open issue instead of filing a second one.
* No secrets, credentials, production addresses or personal data (player names, EOS or Steam ids, game-server addresses and ports).
* Never gather evidence by probing production game servers; use read-only database queries, logs, code, or the test server.
* Labels from the repository's existing set; one concern per issue.
* Before posting, scan the body for IPv4 addresses, `token`, `password`, `key=` and long hex or base64 strings, and replace real ids with synthetic ids of the same shape.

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
## Recommended solution ranked options with trade-offs, recommended first; tests, docs, migration and rollback
## Expert view
## Primary sources
## Methods and tools
## Acceptance criteria  checkboxes, each provable by independent evidence
## Out of scope         separate findings, each linked to its own issue
```

One effort split across several issues gets a parent issue with sub-issues; ordering between issues is recorded as "blocked by". `gh` 2.45 has no flags for either, so use the REST API (it takes the numeric issue `id`, not the number):

```bash
id() { gh api "repos/{owner}/{repo}/issues/$1" --jq .id; }
gh api "repos/{owner}/{repo}/issues/<parent>/sub_issues" -F sub_issue_id="$(id <child>)"
gh api "repos/{owner}/{repo}/issues/<blocked>/dependencies/blocked_by" -F issue_id="$(id <blocker>)"
```

## Updating an issue

* The body is the current truth and comments are the history. When facts change, edit the body (`gh issue edit <n> --body-file <file>`), then comment on what changed and why, with the new evidence.
* A claim that turned out wrong is struck through or marked **refuted** with its evidence, never silently deleted.
* A new, separate problem gets its own issue, linked from this one.
* When the code has moved, re-verify every `path:line` against the new revision.

## Working on an issue

* Reproduce on the current `origin/dev` first. If it no longer reproduces, comment with what was run on which revision, and change nothing.
* Keep the acceptance criteria as the issue's checklist and tick them as they are proven; that checklist is the status.
* Branch as `fix/<number>-<slug>` (or `feature/`, `chore/`). The regression test is written first and seen failing for the reason in the issue.
* Commit messages reference the issue with `Refs #<n>`. **Never use closing keywords** (`Fixes`, `Closes`, `Resolves #<n>`) in commits: GitHub acts on them when the commit reaches the default branch, which here is the fast-forward of `master`, before `ci` and `verify-done.sh` have passed. The issue would close before the work is done.

## Closing

* **Completed:** only after the definition of done in [`CLAUDE.md`](../../CLAUDE.md) holds and the `Completion evidence — 100% verified` comment from [completion-evidence.md](./completion-evidence.md) is posted. Then `gh issue close <n> --reason completed`. Parallel task agents stop at the handoff comment and never close.
* **Duplicate:** move anything unique to the original first, comment `Duplicate of #<m>` (GitHub recognises the phrase), and close with `--reason "not planned"`.
* **Not planned:** close with `--reason "not planned"` and a comment giving the reason (out of scope, infeasible, superseded by #<m>) and any workaround.
* **Cannot reproduce:** comment with exactly what was tried, on which revision and environment, and what detail is missing. Close only after the reporter has had time to answer, or when the owner says so.

## Reverts, regressions and reopening

* **A fix is reverted, or its deploy is rolled back** (`deploy.yml -f sha=<sha>` does not undo migrations): reopen with `gh issue reopen <n> --comment ...`. Give the revert SHA, why it was reverted with evidence, and what the next attempt must handle. Un-tick the affected criteria and post a superseding comment if a completion comment exists.
* **A closed bug comes back:** if it comes back soon and from the same cause, reopen the issue with the new evidence. If it comes back after a release or from a different cause, file a new issue linked as `Regression of #<n>`, with the last good and first bad commit.
* **Reopening a "not planned" or duplicate close** needs new evidence that changes the decision, stated in the reopening comment.

## Sources

[Mozilla bug writing guidelines](https://developer.mozilla.org/en-US/docs/Mozilla/QA/Bug_writing_guidelines) (one problem per report, precise steps, expected and actual results), Simon Tatham's [How to Report Bugs Effectively](https://www.chiark.greenend.org.uk/~sgtatham/bugs.html) (facts kept apart from speculation, re-checking your own steps), Stack Overflow's [minimal reproducible example](https://stackoverflow.com/help/minimal-reproducible-example), [scikit-learn triage](https://scikit-learn.org/stable/developers/bug_triaging.html) and [minimal reproducers](https://scikit-learn.org/stable/developers/minimal_reproducer.html), [matplotlib triage](https://matplotlib.org/devdocs/devel/triage.html) (regressions), and GitHub's docs on [closing keywords](https://docs.github.com/en/get-started/writing-on-github/working-with-advanced-formatting/using-keywords-in-issues-and-pull-requests) (they act only on the default branch) and on [sub-issues and dependencies](https://docs.github.com/en/issues/tracking-your-work-with-issues/learning-about-issues/about-issues).
