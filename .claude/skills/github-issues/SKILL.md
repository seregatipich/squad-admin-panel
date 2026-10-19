---
name: github-issues
description: Use for any GitHub issue action in squad-admin-panel (file, update, triage, fix, close, duplicate, reopen, revert). The whole lifecycle of a GitHub issue in squad-admin-panel — filing, adding to, triaging, fixing, closing with completion evidence, marking duplicate or not planned, reverting a fix and reopening. Use whenever an issue is created, written, updated, commented on, linked, taken into work, fixed, closed, reopened or reverted, including when an agent is asked to file one ("заведи issue", "занеси в issues", "задокументируй в issues", "дополни issue", "почини issue #N", "закрой issue", "переоткрой", "это дубликат", "file an issue", "fix #N", "close #N", "reopen #N", "write an issue for an agent to fix").
---

# GitHub issues

The rules live in the repository docs. This skill only makes sure they are loaded and followed in the right order. Read them in full before acting: they are short and they are the source of truth.

1. **Every action:** [`docs/development/issue-writing.md`](../../../docs/development/issue-writing.md). It covers the four-point analysis, required contents, the executor brief for the agent that implements the fix, hygiene, reproducing, layout, updating, working on an issue, closing, and reverts and reopening.
2. **Closing as completed:** the definition of done in [`CLAUDE.md`](../../../CLAUDE.md) and the comment formats in [`docs/development/completion-evidence.md`](../../../docs/development/completion-evidence.md).
3. **Many issues at once:** [`docs/development/solve-issues-parallel.md`](../../../docs/development/solve-issues-parallel.md).

## Procedure

Pick the matching action and walk its section of `issue-writing.md`.

- **File:**
  1. Search open and closed issues: `gh issue list --state all --search "<terms> in:title,body"`.
  2. Pin the revision and reproduce minimally.
  3. Do the four-point analysis.
  4. Write the body to a temp file outside the repository in the documented layout, including the executor brief, and scan it for secrets and real ids.
  5. Dry-run the brief as its executor would: every field filled and nothing depends on this conversation; in a scratch worktree at the base revision apply the steps verbatim, see step 1 fail with the stated message, run every Verify command and get the stated result; then remove the worktree.
  6. Create it with `gh issue create --title ... --body-file <file> --label <existing label>`.
  7. Link the parent, sub-issues and blocked-by relations through the REST calls in the doc.
  8. Check the rendering with `gh issue view <n>` and delete the temp file.
- **Add to:** edit the body to the current truth, comment on what changed, mark refuted claims, and re-verify `path:line` references.
- **Work on:**
  1. Reproduce on `origin/dev`.
  2. Treat the acceptance criteria as the checklist and follow the executor brief step by step; on a stop-and-ask condition, comment and stop.
  3. Branch `fix/<n>-<slug>` and write the regression test first.
  4. Reference the issue with `Refs #<n>` only. No closing keywords.
- **Close:** completed only after the done definition holds and the `Completion evidence — 100% verified` comment is posted. Duplicate, not planned and cannot-reproduce closes follow the doc.
- **Revert or regression:** reopen with the revert SHA and the evidence, or file `Regression of #<n>` with the last good and first bad commit.

Never probe production game servers for evidence. Report each issue back to the user as one line with its link and state: created, updated, closed (with the reason) or reopened.
