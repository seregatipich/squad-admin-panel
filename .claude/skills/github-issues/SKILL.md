---
name: github-issues
description: "Load before any GitHub issue action or `gh issue` write in squad-admin-panel - file, read to work on, update, comment, fix, close, mark duplicate, reopen, revert. Triggers: issue, ишью, #N, заведи/занеси в issues, дополни, почини/закрой/переоткрой issue, закрой все задачи, это дубликат, file/fix/close/reopen #N, a bug found outside the current task."
---

# GitHub issues

Rules revision: 2026-10-23.2

The rules live in the repository docs. This skill only makes sure they are loaded and followed in the right order. Read them in full before acting: they are short and they are the source of truth.

1. **Every action:** [`docs/development/issue-writing.md`](../../../docs/development/issue-writing.md). It covers the four-point analysis, required contents, the size budget, the executor brief for the agent that implements the fix, hygiene, reproducing, layout, updating, working on an issue, follow-up findings, closing, and reverts and reopening.
2. **Closing as completed:** the definition of done in [`CLAUDE.md`](../../../CLAUDE.md) and the comment formats in [`docs/development/completion-evidence.md`](../../../docs/development/completion-evidence.md).
3. **Many issues at once:** [`docs/development/solve-issues-parallel.md`](../../../docs/development/solve-issues-parallel.md).

## Read the request first

- **"Закрой / закрыть / закрой все задачи"** means *finish the work*, then close each issue once its done definition holds. Never close an issue to make a list look finished; if work remains, do it or report the blocker.
- **"Заведи / занеси"** means file *every* finding in this turn, without asking which ones.
- A finding in the area of the current task (same files, subsystem or acceptance criteria) is part of the task: fix it now. File it instead only when it is a different concern; then link it and say so.
- **Delegating issue work:** the prompt tells the agent to load this skill and never narrows these rules ("comments only, no body edits" is not allowed). Before spawning, pull the checkout when `origin/dev` changed `.claude/skills` or `docs/development`. The agent finishes or returns `STATUS: BLOCKED` with the exact blocker; its final message starts with `STATUS: DONE` or `STATUS: BLOCKED`, then the evidence. The orchestrator checks one piece of evidence of every DONE itself and removes every blocker an agent can remove before reporting. When a subagent refuses an action and cites a rule, the orchestrator does not override it: it resolves the cause or reports it.
- **What the owner's words authorise:** "закрой", "сделай все" or "разрешаю" authorise finishing the work. They never authorise rewording or dropping an acceptance criterion; that takes the owner's own words naming the criterion and its new text, quoted in an issue comment.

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
  1. Check no branch or newer handoff for it exists, then reproduce on `origin/dev`. In an old worktree read the rules with `git show origin/dev:<doc>`.
  2. Treat the acceptance criteria as the checklist and follow the executor brief step by step; on a stop-and-ask condition, report and stop.
  3. Branch `fix/<n>-<slug>` and write the regression test first.
  4. Reference the issue with `Refs #<n>` only. No closing keywords.
- **Close:** completed only after the done definition holds and the `Completion evidence — 100% verified` comment is posted. Tick only the criteria that comment proves. Never reword a criterion to fit the result. Check that no in-area issue filed during the task is still open. Duplicate, not planned and cannot-reproduce closes follow the doc's close-reason table.
- **Hand off (parallel task agent):** post the handoff comment with a `Fix commit: <sha>` line, starting with `Supersedes <url>` when an earlier handoff exists (`completion-evidence.md`), then stop.
- **Close out a wave:** after integrating handoff branches, run the close-out audit in `completion-evidence.md` and post completion evidence for every issue whose work is on `master`, in the same session.
- **Report back:** the reply to the owner is what was done, with evidence, plus "Нужно от тебя" for owner-only actions; never a list of what is left. Before sending it, finish or hand to an agent every issue reopened or left open with work an agent can do since the task began. A comment states the result of an action only after its exit status is known.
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

Write bodies and comments with the Write or Edit tool, for the first draft and for every later edit, then read the body back: not with `sed -i`, a shell heredoc or a Python patch script. A heredoc that mentions RCON trips the production guard hook, and a failed substitution leaves the body half edited.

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
| Issue steps that change production, even in an owner sub-issue | Production is only a read-only source of facts; a wanted production change is one Owner decision line |
| Rewording a criterion at closing ("met on the restated terms") | It stays failed; changing it is an owner decision made before the close |
| A "Status as of" / "Corrections" / "Direction update" section | Rewrite the body to the current truth; history goes in a comment |
| Filing an in-area finding and closing the parent with it open | Fix it in the same task |

Never probe production game servers for evidence. Report each issue back to the user as one line with its link and state: created, updated, closed (with the reason) or reopened.
