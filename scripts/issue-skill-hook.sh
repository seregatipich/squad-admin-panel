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
# command passes. Read-only commands (`gh issue view`, `list`, `status`) always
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

skill_loaded() {
  local transcript session agent marker='[^\\]"text":"Base directory for this skill: [^"\\]*/\.claude/skills/github-issues\\n'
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
    printf '%s' "$cmd" | grep -qE '(^|[^[:alnum:]_-])gh[[:space:]]+issue[[:space:]]+(create|new|edit|comment|close|reopen|delete|transfer|lock|unlock|pin|unpin|develop)([^[:alnum:]_-]|$)' || exit 0
    printf '%s' "$cmd" | grep -q 'ISSUE_SKILL_LOADED=1' && exit 0
    skill_loaded && exit 0
    {
      echo "issue-skill-hook: this command writes to a GitHub issue, but the github-issues skill is not loaded in this session."
      echo "Load it with the Skill tool (skill: github-issues), follow docs/development/issue-writing.md, then retry the command."
      echo "If the skill is already loaded and this check still blocks, prefix the command with ISSUE_SKILL_LOADED=1."
    } >&2
    exit 2
    ;;
esac

exit 0
