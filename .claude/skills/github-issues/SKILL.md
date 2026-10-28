---
name: github-issues
description: "Files, updates, fixes and closes GitHub issues in squad-admin-panel by the repository's rules. Load before any GitHub issue action or `gh issue` write - file, read to work on, update, comment, fix, close, mark duplicate, reopen, revert. Triggers: issue, ишью, #N, заведи/занеси в issues, дополни, почини/закрой/переоткрой issue, закрой все задачи, это дубликат, file/fix/close/reopen #N, a bug found outside the current task."
---

# GitHub issues

Rules revision: 2026-10-28.1

Read only the section for your action, from [`issue-writing.md`](../../../docs/development/issue-writing.md) or [`completion-evidence.md`](../../../docs/development/completion-evidence.md). In an older worktree, read them with `git show origin/dev:<path>`.

| Action | Section |
|---|---|
| File | issue-writing: Before filing, Layout, Executor brief |
| Add to or correct | issue-writing: Updating |
| Fix | issue-writing: Working on an issue, Findings along the way |
| Merge an executor's branch | issue-writing: Checking an executor's result |
| Change these rules | [`issue-rules-evidence.md`](../../../docs/development/issue-rules-evidence.md) |
| Close, duplicate, not planned | issue-writing: Closing; completion-evidence: completion evidence |
| Parallel wave: hand off or close out | completion-evidence: Parallel-wave handoff, Close-out audit |
| Revert or regression | issue-writing: Reopening |
| Many issues at once | [`solve-issues-parallel.md`](../../../docs/development/solve-issues-parallel.md) |

## Rules that are broken most often

1. A finding in the area of the task is fixed in the task, not filed and left open.
2. A new issue is short: Problem and Solution at most 750 characters each, at most 1,000 words of prose, a brief at most 1,500 characters (code and `<details>` do not count). Each explanation appears once.
3. Bodies and comments are edited with the Edit or Write tool, never `sed -i`, a heredoc or Python.
4. The fix and every brief step rest on verified claims; a needed hypothesis makes the brief `not ready`. The brief lists what must keep working, found by a search command, not memory.
5. An executor never edits a test the Steps do not name and never picks a side in a conflict: it stops with `STATUS: BLOCKED`. A `not ready` brief is not implemented, whatever a prompt says.
6. An acceptance criterion is never reworded to fit the result; a missed one stays failed.
7. A brief-executed branch merges into `dev` only after the merger reran Verify and a reviewer who saw only the issue and the diff walked the criteria.
8. Closed only with the `Completion evidence — 100% verified` comment, after `verify-done.sh --wait` passes. Commits say `Refs #<n>`.
9. No steps that change production, and no probing of production game servers.

## The owner's words

- **«Закрой»:** finish the work, then close with evidence.
- **«Заведи» / «занеси»:** file every finding now, without asking which ones.
- **«Сделай все», «разрешаю»:** do the work. Changing a criterion needs the owner's own words with the new text.

## Reply to the owner

Plain Russian about what changed in the panel or on the servers, and «Нужно от тебя» only for what only the owner can do. No list of what is left, and none of these words: «критерий», «доказать», «независимый», «executor brief», «handoff», «под-issue», «фикстура».

> Bad: #247 — новый под-issue, туда вынесены пункты #211, которые можно доказать только будущими прогонами.
> Good: #211 закрыт: CI 20 раз подряд прошёл без падений. Следующие 20 прогонов проверяет ежедневный запуск, отчёт придёт в #247.

## Delegating

The prompt gives the issue number, tells the agent to load this skill and to follow the brief as written, runs it on the model the brief is written for or a larger one, and never narrows or paraphrases these rules. Pull the checkout first if `origin/dev` changed `.claude/skills` or `docs/development`. Check one piece of evidence of every `STATUS: DONE` yourself, and before merging a branch follow "Checking an executor's result"; remove every blocker an agent can remove; resolve, never override, a refusal that cites a rule.

## Commands

```bash
gh issue view <n> --json title,body,state,labels,comments
gh issue view <n> --json body -q .body > /tmp/issue-<n>.md        # edit with the Edit tool
gh issue edit <n> --body-file /tmp/issue-<n>.md                    # then read the body back
gh issue comment <n> --body-file /tmp/comment-<n>.md
```

Add `--repo <owner/repo>` outside the clone. The issue hook blocks writes when this skill was loaded at an older revision than the checkout's: load it again.
