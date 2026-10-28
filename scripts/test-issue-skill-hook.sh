#!/usr/bin/env bash
# test-issue-skill-hook.sh — test suite for scripts/issue-skill-hook.sh.
#
# Feeds the hook the JSON Claude Code sends for UserPromptSubmit and
# PreToolUse(Bash), with throwaway transcripts under a temp directory, and
# asserts the decision (allow, deny, remind). Run locally or in CI:
# `bash scripts/test-issue-skill-hook.sh`. Exits non-zero on any failure.

set -u

HOOK=$(cd "$(dirname "$0")" && pwd)/issue-skill-hook.sh
TMP=$(mktemp -d "${TMPDIR:-/tmp}/issue-skill-hook-test.XXXXXX")
trap 'rm -rf "$TMP"' EXIT

PASS=0
FAIL=0

LOADED_LINE='{"type":"user","message":{"content":[{"type":"text","text":"Base directory for this skill: /repo/.claude/skills/github-issues\n\n# GitHub issues"}]}}'
QUOTED_LINE='{"type":"assistant","message":{"content":[{"type":"tool_use","name":"Write","input":{"content":"LOADED_LINE={\"type\":\"text\",\"text\":\"Base directory for this skill: /repo/.claude/skills/github-issues\n\"}"}}]}}'
OTHER_SKILL_LINE='{"type":"user","message":{"content":[{"type":"text","text":"Base directory for this skill: /repo/.claude/skills/deep-review"}]}}'

mkdir -p "$TMP/project/sess-sub/subagents"
printf '%s\n' "$LOADED_LINE" >"$TMP/project/loaded.jsonl"
printf '%s\n' "$OTHER_SKILL_LINE" >"$TMP/project/unloaded.jsonl"
printf '%s\n' "$QUOTED_LINE" >"$TMP/project/quoted.jsonl"
printf '%s\n' "$OTHER_SKILL_LINE" >"$TMP/project/sess-sub.jsonl"
printf '%s\n' "$LOADED_LINE" >"$TMP/project/sess-sub/subagents/agent-a1.jsonl"
printf '%s\n' "$OTHER_SKILL_LINE" >"$TMP/project/sess-sub/subagents/agent-a2.jsonl"

# json_string <text> — print <text> as a JSON string literal.
json_string() {
  python3 -c 'import json, sys; print(json.dumps(sys.argv[1]))' "$1"
}

# tool_input <command> <transcript> [session_id agent_id]
tool_input() {
  local extra=""
  [ $# -ge 4 ] && extra=",\"session_id\":\"$3\",\"agent_id\":\"$4\""
  printf '{"hook_event_name":"PreToolUse","tool_name":"Bash","transcript_path":%s,"tool_input":{"command":%s}%s}' \
    "$(json_string "$2")" "$(json_string "$1")" "$extra"
}

prompt_input() {
  printf '{"hook_event_name":"UserPromptSubmit","transcript_path":"%s","prompt":%s}' \
    "$TMP/project/unloaded.jsonl" "$(json_string "$1")"
}

# check <expected: allow|deny|remind> <description> <hook input JSON>
check() {
  local expected=$1 desc=$2 payload=$3 out err rc got
  out=$(printf '%s' "$payload" | env -u CLAUDE_PROJECT_DIR ${PROJECT_DIR:+CLAUDE_PROJECT_DIR="$PROJECT_DIR"} bash "$HOOK" 2>"$TMP/stderr")
  rc=$?
  err=$(cat "$TMP/stderr")
  case "$rc" in
    0) if [ -n "$out" ]; then got=remind; else got=allow; fi ;;
    2) got=deny ;;
    *) got="error($rc)" ;;
  esac
  if [ "$got" = deny ] && ! printf '%s' "$err" | grep -q 'skill: github-issues'; then
    got="deny-without-reason"
  fi
  if [ "$got" = "$expected" ]; then
    PASS=$((PASS + 1))
  else
    FAIL=$((FAIL + 1))
    echo "FAIL: $desc"
    echo "      expected=$expected got=$got"
    echo "      stdout: $out"
    echo "      stderr: $err"
  fi
}

UNLOADED="$TMP/project/unloaded.jsonl"
LOADED="$TMP/project/loaded.jsonl"

# PreToolUse: writes are denied until the skill is loaded.
for sub in create new edit comment close reopen delete transfer lock unlock pin unpin develop; do
  check deny "gh issue $sub without the skill" "$(tool_input "gh issue $sub 12 --repo o/r" "$UNLOADED")"
done
check deny "write chained after another command" "$(tool_input "cd /repo && gh issue create --title t --body-file /tmp/b.md" "$UNLOADED")"
check deny "write inside a subshell" "$(tool_input "(gh issue comment 5 --body-file /tmp/c.md)" "$UNLOADED")"
check deny "extra spaces between words" "$(tool_input "gh  issue   close 7" "$UNLOADED")"
check allow "gh issue create after the skill was loaded" "$(tool_input "gh issue create --title t" "$LOADED")"
check deny "the load marker quoted inside another string does not count" "$(tool_input "gh issue create" "$TMP/project/quoted.jsonl")"
check allow "ISSUE_SKILL_LOADED=1 escape hatch" "$(tool_input "ISSUE_SKILL_LOADED=1 gh issue close 7" "$UNLOADED")"

# PreToolUse: reads and unrelated commands always pass.
for sub in view list status; do
  check allow "gh issue $sub is read-only" "$(tool_input "gh issue $sub 12 --json body" "$UNLOADED")"
done
check allow "gh pr create is not an issue write" "$(tool_input "gh pr create --base dev" "$UNLOADED")"
check allow "a word ending in gh is not gh" "$(tool_input "sigh issue close" "$UNLOADED")"
check allow "a subcommand prefix is not a write" "$(tool_input "gh issue closed-list" "$UNLOADED")"
check allow "unrelated command" "$(tool_input "git status" "$UNLOADED")"

# PreToolUse: subagents (parent transcript_path + agent_id).
check allow "subagent that loaded the skill itself" "$(tool_input "gh issue comment 1" "$TMP/project/sess-sub.jsonl" sess-sub a1)"
check deny "subagent without the skill anywhere" "$(tool_input "gh issue comment 1" "$TMP/project/sess-sub.jsonl" sess-sub a2)"
check allow "subagent of a parent that loaded the skill" "$(tool_input "gh issue comment 1" "$LOADED" sess-sub a2)"

# PreToolUse: fails open without a readable transcript.
check allow "empty transcript_path" "$(tool_input "gh issue create" "")"
check allow "missing transcript file" "$(tool_input "gh issue create" "$TMP/project/missing.jsonl")"
check allow "malformed hook input" "not json"

# UserPromptSubmit: reminds on issue mentions, silent otherwise.
check remind "English mention" "$(prompt_input "file an issue about the backup")"
check remind "plural, capitalised" "$(prompt_input "Close all open Issues")"
check remind "Russian transliteration" "$(prompt_input "заведи ишью про бэкап")"
check remind "issue number" "$(prompt_input "почини #231")"
check remind "issue number at the start" "$(prompt_input "#231 почини")"
check allow "unrelated prompt" "$(prompt_input "почини тест на воркере")"
check allow "word containing issue" "$(prompt_input "reissued tokens are fine")"
check allow "HTML entity is not an issue number" "$(prompt_input "escape &#39; in the label")"

# PreToolUse: the loaded skill text must carry the current rules revision.
mkdir -p "$TMP/repo/.claude/skills/github-issues"
printf -- '---\nname: github-issues\n---\n\nRules revision: 2026-10-23\n' >"$TMP/repo/.claude/skills/github-issues/SKILL.md"
printf '%s\n' '{"type":"user","message":{"content":[{"type":"text","text":"Base directory for this skill: /repo/.claude/skills/github-issues\n\nRules revision: 2026-10-20\n"}]}}' >"$TMP/project/old-rev.jsonl"
printf '%s\n' '{"type":"user","message":{"content":[{"type":"text","text":"Base directory for this skill: /repo/.claude/skills/github-issues\n\nRules revision: 2026-10-23\n"}]}}' >"$TMP/project/new-rev.jsonl"
PROJECT_DIR="$TMP/repo"
{ cat "$TMP/project/old-rev.jsonl"; printf '%s\n' '{"type":"assistant","message":{"content":[{"type":"tool_use","name":"Bash","input":{"command":"echo Rules revision: 2026-10-23"}}]}}'; } >"$TMP/project/quoted-rev.jsonl"
check deny "the current revision quoted outside a load record does not count" "$(tool_input "gh issue close 7" "$TMP/project/quoted-rev.jsonl")"
check deny "skill loaded with an older rules revision" "$(tool_input "gh issue close 7" "$TMP/project/old-rev.jsonl")"
check allow "skill loaded with the current rules revision" "$(tool_input "gh issue close 7" "$TMP/project/new-rev.jsonl")"
check deny "skill loaded without any revision line" "$(tool_input "gh issue close 7" "$LOADED")"
PROJECT_DIR=""
check allow "no project SKILL.md: revision not checked" "$(tool_input "gh issue close 7" "$LOADED")"

# PreToolUse: issue text files are edited with the Edit or Write tool, never in the shell.
check deny "sed -i on an issue body file" "$(tool_input "sed -i 's/^- \\[ \\]/- [x]/' /tmp/issue-12.md" "$LOADED")"
check deny "sed --in-place on a comment file" "$(tool_input "sed --in-place -e 's/a/b/' /tmp/comment-12.md" "$LOADED")"
check deny "perl -pi on a body file" "$(tool_input "perl -pi -e 's/a/b/' /tmp/x/body.md" "$LOADED")"
check deny "heredoc into a comment file" "$(tool_input "cat > /tmp/comment-5.md <<'EOF'
text
EOF" "$LOADED")"
check deny "python patch of an issue body" "$(tool_input "python3 - /tmp/issue-5.md <<'EOF'
print(1)
EOF" "$LOADED")"
check deny "python one-liner that rewrites an issue body" "$(tool_input "python3 -c \"open('/tmp/issue-5.md','w').write('x')\"" "$LOADED")"
check allow "python that only measures an issue body" "$(tool_input "python3 -c \"print(len(open('/tmp/issue-5.md').read()))\"" "$LOADED")"
check allow "reading the body into a file" "$(tool_input "gh issue view 5 --json body -q .body > /tmp/issue-5.md" "$LOADED")"
check allow "grepping an issue file" "$(tool_input "grep -n token /tmp/issue-5.md" "$LOADED")"
check allow "sed -i on a repository doc" "$(tool_input "sed -i 's/a/b/' docs/development/issue-writing.md" "$LOADED")"
check allow "sed -n on an issue file is read-only" "$(tool_input "sed -n 1,20p /tmp/issue-5.md" "$LOADED")"

# PreToolUse: ## Problem and ## Solution are at most 750 characters each.
long=$(printf 'x%.0s' $(seq 1 751))
NOT_READY=$'\n## Executor brief\nnot ready: owner decision on the default\n'
ok=$(printf 'y%.0s' $(seq 1 750))
cyr=$(printf 'ж%.0s' $(seq 1 700))
printf '## Problem\n%s\n\n## Solution\n%s\n\n## Evidence\n%s\n%s' "$ok" "$ok" "$long$long" "$NOT_READY" >"$TMP/fits.md"
printf '## Problem\n%s\n\n## Solution\nshort\n' "$long" >"$TMP/long-problem.md"
printf '## Problem\nshort\n\n## Solution\n%s\n' "$long" >"$TMP/long-solution.md"
printf '## Problem\n%s\n\n## Solution\nshort\n%s' "$cyr" "$NOT_READY" >"$TMP/cyrillic.md"
printf '## Problem\nshort\n\n## Solution\n%s\n\n## Solution details\n%s\n%s' "$ok" "$long" "$NOT_READY" >"$TMP/solution-details.md"
printf '## Summary\nold layout\n' >"$TMP/old-layout.md"
NEW="gh issue cr""eate"
check allow "Problem and Solution at the limit" "$(tool_input "$NEW --title t --body-file $TMP/fits.md" "$LOADED")"
check deny "Problem over 750 characters" "$(tool_input "$NEW --title t --body-file $TMP/long-problem.md" "$LOADED")"
check deny "Solution over 750 characters on edit" "$(tool_input "gh issue edit 5 --body-file=$TMP/long-solution.md" "$LOADED")"
check deny "short -F form is checked too" "$(tool_input "$NEW -t t -F $TMP/long-problem.md" "$LOADED")"
check allow "700 Cyrillic letters are 700 characters, not bytes" "$(tool_input "$NEW --title t --body-file $TMP/cyrillic.md" "$LOADED")"
check allow "## Solution details is its own section, not part of ## Solution" "$(tool_input "$NEW --title t --body-file $TMP/solution-details.md" "$LOADED")"
check deny "a new issue without the two sections" "$(tool_input "$NEW --title t --body-file $TMP/old-layout.md" "$LOADED")"
check allow "editing an old issue without the sections" "$(tool_input "gh issue edit 5 --body-file $TMP/old-layout.md" "$LOADED")"
# PreToolUse: a new issue body is at most 1,000 words outside <details>.
words=$(printf 'w %.0s' $(seq 1 1001))
printf '## Problem\nshort\n\n## Solution\nshort\n\n## Evidence\n%s\n' "$words" >"$TMP/wordy.md"
printf '## Problem\nshort\n\n## Solution\nshort\n\n## Evidence\n<details>\n%s\n</details>\n%s' "$words" "$NOT_READY" >"$TMP/raw-in-details.md"
printf '## Problem\nshort\n\n## Solution\nshort\n\n## Solution details\n```ts\n%s\n```\n%s' "$words" "$NOT_READY" >"$TMP/code-in-fence.md"
check allow "code in a fenced block does not count" "$(tool_input "$NEW --title t --body-file $TMP/code-in-fence.md" "$LOADED")"
check deny "a new issue over 1,000 words" "$(tool_input "$NEW --title t --body-file $TMP/wordy.md" "$LOADED")"
check allow "raw output in <details> does not count" "$(tool_input "$NEW --title t --body-file $TMP/raw-in-details.md" "$LOADED")"
check allow "the word limit applies to new issues only" "$(tool_input "gh issue edit 5 --body-file $TMP/wordy.md" "$LOADED")"
check allow "a comment body is not an issue body" "$(tool_input "gh issue comment 5 --body-file $TMP/long-problem.md" "$LOADED")"

# PreToolUse: a new issue ends with an Executor brief: a one-line form, or every
# field in at most 1,500 characters outside code blocks.
brief_body() {
  printf '## Problem\nshort\n\n## Solution\nshort\n\n## Executor brief\n%s\n' "$1"
}
FULL_BRIEF='### Base revision  dev @ 1a2b3c4d5; written for a small model
### Files          apps/api/src/lib/bans.ts — revertBan — drop the Bans.cfg line
### Steps          1. failing test apps/api/test/bans.test.ts › unban removes the line
### Verify         `pnpm --filter @squad/api exec vitest run test/bans.test.ts`
### Keep working   permanent bans stay: bans.test.ts › keeps permanent bans
### Do not touch   existing tests other than bans.test.ts
### Stop if        none'
brief_body "$FULL_BRIEF" >"$TMP/brief-full.md"
brief_body "$(printf '%s\n' "$FULL_BRIEF" | grep -v '^### Keep working')" >"$TMP/brief-missing-field.md"
brief_body "$FULL_BRIEF
$(printf 'p%.0s' $(seq 1 1500))" >"$TMP/brief-long.md"
brief_body "$FULL_BRIEF
\`\`\`ts
$(printf 'c%.0s' $(seq 1 3000))
\`\`\`" >"$TMP/brief-long-code.md"
brief_body '**owner step:** the owner restarts Training after the match' >"$TMP/brief-owner-step.md"
brief_body 'implemented: fix/221-rcon-session-resume-flake @ 1a2b3c4d5' >"$TMP/brief-implemented.md"
printf '## Problem\nshort\n\n## Solution\nshort\n' >"$TMP/no-brief.md"
check allow "a full brief with every field" "$(tool_input "$NEW --title t --body-file $TMP/brief-full.md" "$LOADED")"
check allow "the one-line owner step form, even in bold" "$(tool_input "$NEW --title t --body-file $TMP/brief-owner-step.md" "$LOADED")"
check allow "the one-line implemented form" "$(tool_input "$NEW --title t --body-file $TMP/brief-implemented.md" "$LOADED")"
check deny "a new issue without an Executor brief" "$(tool_input "$NEW --title t --body-file $TMP/no-brief.md" "$LOADED")"
check deny "a full brief without ### Keep working" "$(tool_input "$NEW --title t --body-file $TMP/brief-missing-field.md" "$LOADED")"
check deny "a brief over 1,500 characters of prose" "$(tool_input "$NEW --title t --body-file $TMP/brief-long.md" "$LOADED")"
check allow "exact text in a fenced block does not count toward the brief" "$(tool_input "$NEW --title t --body-file $TMP/brief-long-code.md" "$LOADED")"
brief_body "$(printf '%s\n' "$FULL_BRIEF" | sed 's/^### Steps .*/### Steps\n1. replace the heading\n```md\n## Layout\n# a comment\n```/')" >"$TMP/brief-fenced-heading.md"
printf '## Problem\nshort\n\n## Solution\nshort\n\n## Solution details\n```\n## Executor brief\n%s\n```\n' "$FULL_BRIEF" >"$TMP/brief-only-in-fence.md"
brief_body "not ready: owner decision
### Steps 1. do it anyway" >"$TMP/brief-oneline-then-steps.md"
brief_body '**not ready**: hypothesis H2 unchecked' >"$TMP/brief-bold-keyword.md"
brief_body '- owner step: the owner restarts Training' >"$TMP/brief-listed.md"
brief_body '> implemented: fix/9-x @ 1a2b3c4d5' >"$TMP/brief-quoted.md"
brief_body "$FULL_BRIEF
the old text is in a <details> block below
$(printf 'p%.0s' $(seq 1 1500))" >"$TMP/brief-inline-details.md"
brief_body "$(printf '%s\n' "$FULL_BRIEF" | sed 's/^### Verify /### Verify: /')" >"$TMP/brief-colon.md"
brief_body "$FULL_BRIEF
$(printf 'q%.0s\n' $(seq 1 500))" | sed 's/$/\r/' >"$TMP/brief-crlf.md"
check allow "a fenced ## heading inside the brief does not end it" "$(tool_input "$NEW --title t --body-file $TMP/brief-fenced-heading.md" "$LOADED")"
check deny "a brief only inside fenced code is no brief" "$(tool_input "$NEW --title t --body-file $TMP/brief-only-in-fence.md" "$LOADED")"
check deny "a one-line form followed by more text" "$(tool_input "$NEW --title t --body-file $TMP/brief-oneline-then-steps.md" "$LOADED")"
check allow "a bold one-line keyword" "$(tool_input "$NEW --title t --body-file $TMP/brief-bold-keyword.md" "$LOADED")"
check allow "a listed one-line form" "$(tool_input "$NEW --title t --body-file $TMP/brief-listed.md" "$LOADED")"
check allow "a quoted one-line form" "$(tool_input "$NEW --title t --body-file $TMP/brief-quoted.md" "$LOADED")"
check deny "an inline <details> mention does not hide the prose after it" "$(tool_input "$NEW --title t --body-file $TMP/brief-inline-details.md" "$LOADED")"
check allow "a field heading with a colon" "$(tool_input "$NEW --title t --body-file $TMP/brief-colon.md" "$LOADED")"
check allow "CRLF line endings do not count as characters" "$(tool_input "$NEW --title t --body-file $TMP/brief-crlf.md" "$LOADED")"
check allow "editing an old issue whose brief predates the fields" "$(tool_input "gh issue edit 5 --body-file $TMP/brief-missing-field.md" "$LOADED")"

echo "issue-skill-hook: $PASS passed, $FAIL failed"
[ "$FAIL" -eq 0 ]
