#!/usr/bin/env bash
# issue-skill-hook.sh — makes Claude Code load the `github-issues` skill
# (.claude/skills/github-issues/) whenever an issue is touched.
#
# Wired into Claude Code via .claude/settings.json for two events; the event is
# read from `hook_event_name` in the JSON on stdin:
#
#   UserPromptSubmit  When the prompt mentions an issue ("issue", "ишью",
#                     "#123"), prints a reminder on stdout, which Claude Code
#                     adds to the model's context. Never blocks.
#   PreToolUse(Bash)  When the command writes to an issue (`gh issue create`,
#                     `edit`, `comment`, `close`, `reopen`, ...) and the skill
#                     has not been loaded in this session, exits 2 with the
#                     reason on stderr: Claude Code denies the call and feeds
#                     the reason back, so the agent loads the skill and retries.
#                     The same gate denies a write when the loaded skill text
#                     lacks the `Rules revision:` line of the project's current
#                     SKILL.md ($CLAUDE_PROJECT_DIR), i.e. the session runs on
#                     rules older than the checkout, and denies editing an issue
#                     body or comment file under /tmp in the shell (`sed -i`,
#                     `perl -pi`, a heredoc, a Python patch): those files are
#                     edited with the Edit or Write tool.
#                     For `gh issue create` and `gh issue edit` with a body file
#                     (`--body-file`, `-F`), the `## Problem` and `## Solution`
#                     sections are at most 750 characters each, and a new issue
#                     must have both. A new issue is at most 1,000 words of prose,
#                     not counting fenced code and `<details>` blocks, and ends
#                     with an `## Executor brief`: a one-line `not ready:`,
#                     `owner step:` or `implemented:`, or every `### <field>`
#                     of the brief in at most 1,500 characters outside code
#                     blocks. Python on
#                     an issue file is denied only when it writes (write, re.sub, .replace, mode w/a).
#
# "Loaded" means the transcript has the message Claude Code records when a
# skill is loaded, by the Skill tool or by `/github-issues`: a JSON text block
#   "text":"Base directory for this skill: <path>/.claude/skills/github-issues\n...
# The quotes must be unescaped, so the same line quoted inside another string
# (a file the agent wrote, command output) does not count.
# A subagent's tool calls carry the parent's `transcript_path` plus `agent_id`;
# the subagent's own transcript is <dir>/<session_id>/subagents/agent-<id>.jsonl,
# and a load recorded in either file counts.
#
# Fails open: without a readable transcript, or with ISSUE_SKILL_LOADED=1 in the
# command (the escape hatch for a load the transcript does not show), the
# command passes. Without a project SKILL.md, or one with no `Rules revision:`
# line, the revision is not checked. Read-only commands (`gh issue view`, `list`, `status`) always
# pass.

set -u

input=$(cat)

# json_field <name> — print a top-level string field of the hook input.
json_field() {
  if command -v jq >/dev/null 2>&1; then
    printf '%s' "$input" | jq -r --arg k "$1" '.[$k] // .tool_input[$k] // empty' 2>/dev/null
  else
    printf '%s' "$input" | python3 -c '
import json, sys
try:
    data = json.load(sys.stdin)
except Exception:
    data = {}
value = data.get(sys.argv[1], (data.get("tool_input") or {}).get(sys.argv[1], ""))
print(value if isinstance(value, str) else "")
' "$1" 2>/dev/null
  fi
}

# The load record of the skill: an unescaped JSON text block (see the header).
LOAD_MARKER='[^\\]"text":"Base directory for this skill: [^"\\]*/\.claude/skills/github-issues\\n'

skill_loaded() {
  local transcript session agent marker=$LOAD_MARKER
  transcript=$(json_field transcript_path)
  [ -z "$transcript" ] && return 0
  [ -r "$transcript" ] || return 0
  grep -q -- "$marker" "$transcript" && return 0
  agent=$(json_field agent_id)
  session=$(json_field session_id)
  if [ -n "$agent" ] && [ -n "$session" ]; then
    local subagent_transcript
    subagent_transcript="$(dirname "$transcript")/$session/subagents/agent-$agent.jsonl"
    [ -r "$subagent_transcript" ] && grep -q -- "$marker" "$subagent_transcript" && return 0
  fi
  return 1
}

# current_revision — print the `Rules revision:` line of the project's SKILL.md.
current_revision() {
  local skill="${CLAUDE_PROJECT_DIR:-}/.claude/skills/github-issues/SKILL.md"
  [ -n "${CLAUDE_PROJECT_DIR:-}" ] && [ -r "$skill" ] || return 0
  grep -m1 -E '^Rules revision: [^[:space:]]+' "$skill"
}

# revision_loaded — true when a load record of the skill holds the current
# revision line (the line quoted anywhere else in the transcript does not count).
revision_loaded() {
  local revision transcript agent session
  revision=$(current_revision)
  [ -z "$revision" ] && return 0
  transcript=$(json_field transcript_path)
  [ -r "$transcript" ] || return 0
  grep -- "$LOAD_MARKER" "$transcript" | grep -qF -- "$revision" && return 0
  agent=$(json_field agent_id)
  session=$(json_field session_id)
  [ -n "$agent" ] && [ -n "$session" ] &&
    grep -s -- "$LOAD_MARKER" "$(dirname "$transcript")/$session/subagents/agent-$agent.jsonl" | grep -qF -- "$revision" && return 0
  return 1
}

SECTION_LIMIT=750
WORD_LIMIT=1000
BRIEF_LIMIT=1500
BRIEF_FIELDS=("Base revision" "Files" "Steps" "Verify" "Keep working" "Do not touch" "Stop if")

# body_words <file> — print the word count of a body file outside <details>
# blocks and fenced code blocks (raw output, test code and commands are exact
# text an executor needs, not prose to cut).
body_words() {
  awk '
    /^[[:space:]]*(```|~~~)/ { fence = !fence; next }
    fence { next }
    /^[[:space:]]*<details/ { skip = 1 }
    !skip { print }
    /^[[:space:]]*<\/details>/ { skip = 0 }
  ' "$1" | wc -w | tr -d ' '
}

# body_file — print the path given to --body-file / -F in the command, if any.
body_file() {
  printf '%s' "$1" | grep -oE '(--body-file[= ]|-F )[^[:space:]]+' | head -n1 | sed -E 's/^(--body-file[= ]|-F )//; s/^["'"'"']//; s/["'"'"']$//'
}

# section_chars <file> <heading> — print the character count of a `## <heading>`
# section (trimmed), or nothing when the file has no such section. The heading
# must match exactly (trailing blanks aside): `## Solution details` is a section
# of its own, not part of `## Solution`.
section_chars() {
  grep -qE "^## $2[[:space:]]*$" "$1" || return 0
  awk -v h="## $2" '
    { line = $0; sub(/[[:space:]]+$/, "", line) }
    line == h { inside = 1; found = 1; next }
    inside && /^## / { inside = 0 }
    inside { text = text $0 "\n" }
    END { if (found) printf "%s", text }
  ' "$1" | LC_ALL=C.UTF-8 python3 -c 'import sys; print(len(sys.stdin.read().strip()))' 2>/dev/null
}

# brief_section <file> — print the body of the `## Executor brief` section with
# CR stripped, preceded by one line `found`; print nothing when the body has no
# such heading. Headings inside fenced code (quoted markdown, `## ` bash
# comments) neither open nor close the section.
brief_section() {
  tr -d '\r' <"$1" | awk '
    /^[[:space:]]*(```|~~~)/ { fence = !fence }
    { line = $0; sub(/[[:space:]]+$/, "", line) }
    !fence && line == "## Executor brief" { inside = 1; print "found"; next }
    inside && !fence && /^## / { inside = 0 }
    inside { print }
  '
}

# brief_prose — print stdin without fenced code blocks and <details> blocks.
brief_prose() {
  awk '
    /^[[:space:]]*(```|~~~)/ { fence = !fence; next }
    fence { next }
    /^[[:space:]]*<details/ { skip = 1 }
    !skip { print }
    /^[[:space:]]*<\/details>/ { skip = 0 }
  '
}

# brief_ok <file> — false (with the reason on stderr) when a new issue has no
# `## Executor brief`, when a one-line form (`not ready: ...`, `owner step:
# ...`, `implemented: ...`, bold, italic, quoted or listed) has more text after
# it, or when a full brief lacks one of BRIEF_FIELDS as a `### <field>` heading
# in its prose or runs over BRIEF_LIMIT characters outside fenced code and
# <details> (exact old and new text is transcription, not prose).
brief_ok() {
  local section brief prose field missing="" count first
  section=$(brief_section "$1")
  if [ -z "$section" ]; then
    echo "issue-skill-hook: a new issue ends with ## Executor brief: the full brief, or one line \`not ready: <what is missing>\`, \`owner step: <who does what>\` or \`implemented: <branch or commit>\` (skill: github-issues, issue-writing.md Executor brief)." >&2
    return 1
  fi
  brief=$(printf '%s\n' "$section" | sed '1d')
  first=$(printf '%s\n' "$brief" | grep -m1 -vE '^[[:space:]]*$')
  if printf '%s\n' "$first" | grep -qiE '^[[:space:]>*_`-]*(not ready|owner step|implemented)[*_`]*:'; then
    [ "$(printf '%s\n' "$brief" | grep -cvE '^[[:space:]]*$')" -le 1 ] && return 0
    echo "issue-skill-hook: the ## Executor brief in $1 starts with a one-line form but has more text; the one-line form is the whole brief (skill: github-issues, issue-writing.md Executor brief). Keep only that line, or write the full brief." >&2
    return 1
  fi
  prose=$(printf '%s\n' "$brief" | brief_prose)
  for field in "${BRIEF_FIELDS[@]}"; do
    printf '%s\n' "$prose" | grep -qE "^### $field:?([[:space:]]|$)" || missing="$missing ### $field"
  done
  if [ -n "$missing" ]; then
    echo "issue-skill-hook: the ## Executor brief in $1 lacks:$missing (skill: github-issues, issue-writing.md Executor brief). Write \`none\` under a field that does not apply." >&2
    return 1
  fi
  count=$(printf '%s' "$prose" | LC_ALL=C.UTF-8 python3 -c 'import sys; print(len(sys.stdin.read().strip()))' 2>/dev/null)
  if [ -n "$count" ] && [ "$count" -gt "$BRIEF_LIMIT" ]; then
    echo "issue-skill-hook: the ## Executor brief in $1 is $count characters outside code blocks; the limit is $BRIEF_LIMIT (skill: github-issues, issue-writing.md Executor brief). Longer briefs needed rework far more often: split the issue, or move exact old and new text into fenced code." >&2
    return 1
  fi
  return 0
}

# sections_ok <command> — false (with the reason on stderr) when the body file
# breaks the Problem/Solution limits.
sections_ok() {
  local file kind name count missing=""
  printf '%s' "$1" | grep -qE '(^|[^[:alnum:]_-])gh[[:space:]]+issue[[:space:]]+(create|new|edit)([^[:alnum:]_-]|$)' || return 0
  file=$(body_file "$1")
  [ -n "$file" ] && [ -r "$file" ] || return 0
  kind=edit
  printf '%s' "$1" | grep -qE 'gh[[:space:]]+issue[[:space:]]+(create|new)([^[:alnum:]_-]|$)' && kind=create
  for name in Problem Solution; do
    count=$(section_chars "$file" "$name")
    if [ -z "$count" ]; then
      [ "$kind" = create ] && missing="$missing ## $name"
      continue
    fi
    if [ "$count" -gt "$SECTION_LIMIT" ]; then
      echo "issue-skill-hook: the ## $name section of $file is $count characters; the limit is $SECTION_LIMIT (skill: github-issues, issue-writing.md Layout). Say it shorter: what is wrong and for whom, or the fix and why; details go in Evidence and the Executor brief." >&2
      return 1
    fi
  done
  if [ -n "$missing" ]; then
    echo "issue-skill-hook: a new issue needs these sections:$missing (at most $SECTION_LIMIT characters each; skill: github-issues, issue-writing.md Layout)." >&2
    return 1
  fi
  if [ "$kind" = create ]; then
    count=$(body_words "$file")
    if [ "$count" -gt "$WORD_LIMIT" ]; then
      echo "issue-skill-hook: $file is $count words outside <details> and code blocks; a new issue is at most $WORD_LIMIT (skill: github-issues, issue-writing.md Layout). Cut repetition, move raw output into <details>, or split into a parent and sub-issues." >&2
      return 1
    fi
    brief_ok "$file" || return 1
  fi
  return 0
}

ISSUE_FILE='/tmp/[^[:space:]'"'"'"]*(issue|comment|body)[^[:space:]'"'"'"]*'

case "$(json_field hook_event_name)" in
  UserPromptSubmit)
    prompt=$(json_field prompt)
    if printf '%s' "$prompt" | grep -qiE '(^|[^[:alnum:]_])issues?([^[:alnum:]_]|$)|ишь?ю|иссью|(^|[^[:alnum:]_&])#[0-9]+'; then
      echo 'This request mentions a GitHub issue: load the github-issues skill (Skill tool) before reading, filing, updating, fixing or closing it.'
    fi
    exit 0
    ;;
  PreToolUse)
    cmd=$(json_field command)
    if printf '%s' "$cmd" | grep -qE "$ISSUE_FILE" &&
      { printf '%s' "$cmd" | grep -qE '(^|[^[:alnum:]_-])(sed[[:space:]]+(-[[:alnum:]]*i|--in-place)|perl[[:space:]]+-[[:alnum:]]*i)|<<' ||
        { printf '%s' "$cmd" | grep -qE '(^|[^[:alnum:]_-])python3?[[:space:]]' &&
          printf '%s' "$cmd" | grep -qE "write|re\.sub|\.replace\(|['\"][wa]\+?['\"]"; }; }; then
      {
        echo "issue-skill-hook: issue bodies and comments are edited with the Edit or Write tool, not in the shell (sed -i, perl -pi, a heredoc or a Python patch)."
        echo "See the skill: github-issues, \"Commands\". Read the file, change it with Edit, then gh issue edit --body-file and read the body back."
      } >&2
      exit 2
    fi
    printf '%s' "$cmd" | grep -qE '(^|[^[:alnum:]_-])gh[[:space:]]+issue[[:space:]]+(create|new|edit|comment|close|reopen|delete|transfer|lock|unlock|pin|unpin|develop)([^[:alnum:]_-]|$)' || exit 0
    printf '%s' "$cmd" | grep -q 'ISSUE_SKILL_LOADED=1' && exit 0
    if skill_loaded; then
      if revision_loaded; then
        sections_ok "$cmd" && exit 0
        exit 2
      fi
      {
        echo "issue-skill-hook: this session loaded an older github-issues skill than the checkout holds ($(current_revision))."
        echo "Load it again with the Skill tool (skill: github-issues) and re-read docs/development/issue-writing.md, then retry the command."
      } >&2
      exit 2
    fi
    {
      echo "issue-skill-hook: this command writes to a GitHub issue, but the github-issues skill is not loaded in this session."
      echo "Load it with the Skill tool (skill: github-issues), follow docs/development/issue-writing.md, then retry the command."
      echo "If the skill is already loaded and this check still blocks, prefix the command with ISSUE_SKILL_LOADED=1."
    } >&2
    exit 2
    ;;
esac

exit 0
