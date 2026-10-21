---
name: github-issues
description: Use for any GitHub issue action in squad-admin-panel (file, update, triage, fix, close, duplicate, reopen, revert, close out a parallel wave). The whole lifecycle of a GitHub issue in squad-admin-panel — filing, adding to, triaging, fixing, closing with completion evidence, marking duplicate or not planned, reverting a fix and reopening. Use whenever an issue is created, written, updated, commented on, linked, taken into work, fixed, closed, reopened or reverted, including when an agent is asked to file one ("заведи issue", "занеси в issues", "задокументируй в issues", "дополни issue", "почини issue #N", "закрой issue", "закрой все задачи", "переоткрой", "это дубликат", "file an issue", "fix #N", "close #N", "reopen #N", "write an issue for an agent to fix").
---

# GitHub issues

The rules live in the repository docs. This skill only makes sure they are loaded and followed in the right order. Read them in full before acting: they are short and they are the source of truth.

1. **Every action:** [`docs/development/issue-writing.md`](../../../docs/development/issue-writing.md). It covers the four-point analysis, required contents, the size budget, the executor brief for the agent that implements the fix, hygiene, reproducing, layout, updating, working on an issue, follow-up findings, closing, and reverts and reopening.
2. **Closing as completed:** the definition of done in [`CLAUDE.md`](../../../CLAUDE.md) and the comment formats in [`docs/development/completion-evidence.md`](../../../docs/development/completion-evidence.md).
3. **Many issues at once:** [`docs/development/solve-issues-parallel.md`](../../../docs/development/solve-issues-parallel.md).

## Read the request first

- **"Закрой / закрыть / закрой все задачи"** means *finish the work*, then close each issue once its done definition holds. Never close an issue to make a list look finished; if work remains, do it or report the blocker.
- **"Заведи / занеси"** means file *every* finding in this turn, without asking which ones.
- A finding in the area of the current task is part of the task: fix it now. File it instead only when it is a different concern; then link it and say so.

## Procedure

Pick the matching action and walk its section of `issue-writing.md`.

- **File:**
  1. Search open and closed issues: `gh issue list --state all --search "<terms> in:title,body"`.
  2. Pin the revision and reproduce minimally.
  3. Do the four-point analysis.
  4. Write the body with the Write tool to a file outside the repository, in the documented layout and within the size budget, including the executor brief. Scan it for secrets and real ids.
  5. Dry-run the brief as its executor would: every field filled and nothing depends on this conversation; in a scratch worktree at the base revision apply the steps verbatim, see step 1 fail with the stated message, run every Verify command and get the stated result; then remove the worktree.
  6. Create it with `gh issue create --repo <owner/repo> --title ... --body-file <file> --label <existing label>`.
  7. Link the parent, sub-issues and blocked-by relations through the commands in the doc.
  8. Check the rendering with `gh issue view <n> --repo <owner/repo> --json title,body,labels` and delete the temp file.
- **Add to:** edit the body to the current truth (see "Commands"), comment on what changed, mark refuted claims, and re-verify `path:line` references.
- **Work on:**
  1. Reproduce on `origin/dev`.
  2. Treat the acceptance criteria as the checklist and follow the executor brief step by step; on a stop-and-ask condition, report and stop.
  3. Branch `fix/<n>-<slug>` and write the regression test first.
  4. Reference the issue with `Refs #<n>` only. No closing keywords.
- **Close:** completed only after the done definition holds and the `Completion evidence — 100% verified` comment is posted. Tick only the criteria that comment proves. Duplicate, not planned and cannot-reproduce closes follow the doc's close-reason table.
- **Close out a wave:** after integrating handoff branches, run the close-out audit in `completion-evidence.md` and post completion evidence for every issue whose work is on `master`, in the same session.
- **Revert or regression:** reopen with the revert SHA and the evidence, or file `Regression of #<n>` with the last good and first bad commit.

## Commands that work here

The stand has `gh` 2.102. Read with `--json` so the text can be edited exactly (a `gh` before 2.94, as in a cloud sandbox, fails on plain `gh issue view` with `Projects (classic) is being deprecated`), and pass `--repo` when the working directory is not the clone.

```bash
gh issue view <n> --repo <owner/repo> --json title,body,state,labels,comments
gh issue view <n> --repo <owner/repo> --json body -q .body > /tmp/issue-<n>.md   # then edit it with the Edit tool
gh issue edit <n> --repo <owner/repo> --body-file /tmp/issue-<n>.md
gh issue comment <n> --repo <owner/repo> --body-file /tmp/comment-<n>.md
gh issue edit <parent> --repo <owner/repo> --add-sub-issue <child>                # or --add-blocked-by <n>
```

Write bodies and comments with the Write or Edit tool, not with a shell heredoc or a Python patch script: a heredoc that mentions RCON trips the production guard hook, and a half-applied patch leaves the body broken.

## Common mistakes

| Mistake | Instead |
|---|---|
| Asking "завести их тоже?" about findings | File them all in the same turn |
| Leaving a follow-up open "as a note" inside the user's task | Fix it as part of the task |
| A "Corrections" or "Verification update" section appended to the body | Rewrite the body to the current truth; strike refuted claims |
| A 5,000-word body | Stay within the size budget; raw output goes in `<details>` |
| Handoff comment posted, fix reached `master`, issue left open | Close-out audit, completion evidence, close |
| Ticking every box with `sed` before closing | Tick each criterion the evidence proves |
| "100% verified" with a non-empty Limitations list | Split the remainder into a sub-issue, or post a progress comment |
| Issue steps that change production | Production is only a read-only source of facts |

Never probe production game servers for evidence. Report each issue back to the user as one line with its link and state: created, updated, closed (with the reason) or reopened.
