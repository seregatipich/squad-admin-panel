---
name: github-issues
description: "Files, updates, fixes and closes GitHub issues in squad-admin-panel by the repository's rules. Load before any GitHub issue action or `gh issue` write - file, read to work on, update, comment, fix, close, mark duplicate, reopen, revert. Triggers: issue, ишью, #N, заведи/занеси в issues, дополни, почини/закрой/переоткрой issue, закрой все задачи, это дубликат, file/fix/close/reopen #N, a bug found outside the current task."
---

# GitHub issues

Rules revision: 2026-10-23.4

The rules are in [`docs/development/issue-writing.md`](../../../docs/development/issue-writing.md); closing comments are in [`docs/development/completion-evidence.md`](../../../docs/development/completion-evidence.md). Read the section for your action before acting. In an older worktree, read them from `origin/dev` (`git show origin/dev:<path>`).

| Action | Section |
|---|---|
| File an issue | issue-writing: Before filing, Layout (Problem and Solution, 750 characters each), Executor brief |
| Add to or correct an issue | issue-writing: Updating |
| Fix an issue | issue-writing: Working on an issue, Findings along the way |
| Close, duplicate, not planned | issue-writing: Closing; completion-evidence: the five parts |
| Hand off from a parallel wave, or close a wave out | completion-evidence: Parallel-wave handoff, Close-out audit |
| Revert or regression | issue-writing: Reopening |
| Many issues at once | [`solve-issues-parallel.md`](../../../docs/development/solve-issues-parallel.md) |

## What the owner's words mean

- **«Закрой» / «закрой все задачи»:** finish the work, then close each issue with evidence. Never close unfinished work, and never reword an acceptance criterion to make it fit.
- **«Заведи» / «занеси»:** file every finding now, without asking which ones.
- **«Сделай все», «разрешаю»:** do the work. They do not approve changing a criterion; that needs the owner's own words with the new text.

## Talking to the owner

The owner reads results, not process. Write replies in plain Russian about what changed in the panel or on the servers. Do not use words from these rules in the reply: «критерий», «доказать», «доказательство», «независимый», «executor brief», «handoff», «под-issue», «фикстура», «stop-and-ask». Name an issue by its number and what it is about.

Bad:
> #247 — новый под-issue. Туда вынесены два пункта #211, которые можно доказать только будущими прогонами; критерий 2 агент сузил.

Good:
> #211 закрыт: CI 20 раз подряд прошёл без падений. Проверку на следующих 20 прогонах я поставил на ежедневный запуск, отчёт придёт в #247.

The reply has two parts: what was done, with links and numbers, and «Нужно от тебя» for what only the owner can do. There is no list of what is left: do it, or give it to an agent.

## Delegating issue work

The agent's prompt says to load this skill, never narrows these rules, and asks for a final message that starts with `STATUS: DONE` or `STATUS: BLOCKED`. Before spawning agents, pull the checkout if `origin/dev` changed `.claude/skills` or `docs/development`. Check one piece of evidence of every DONE yourself, and remove every blocker an agent can remove. A refusal that cites a rule is resolved, never overridden.

## Commands

```bash
gh issue view <n> --repo <owner/repo> --json title,body,state,labels,comments
gh issue view <n> --repo <owner/repo> --json body -q .body > /tmp/issue-<n>.md   # edit with the Edit tool
gh issue edit <n> --repo <owner/repo> --body-file /tmp/issue-<n>.md               # then read the body back
gh issue comment <n> --repo <owner/repo> --body-file /tmp/comment-<n>.md
gh issue edit <parent> --repo <owner/repo> --add-sub-issue <child>
```

Write bodies and comments with the Write or Edit tool. The issue hook blocks `sed -i`, heredocs and Python on these files, and blocks issue writes when this skill was loaded at an older revision than the checkout's (reload it). Pass `--repo` outside the clone. Never probe production game servers for evidence.
