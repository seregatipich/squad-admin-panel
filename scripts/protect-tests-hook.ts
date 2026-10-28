/**
 * Claude Code PreToolUse hook: stops a remediation executor from editing existing tests and
 * verification files. Active only in a working tree that contains `.remediation-task` (one task
 * id); every other session is unaffected. See docs/development/agent-harness.md.
 *
 * Input: PreToolUse JSON on stdin. Output: a `permissionDecision: "deny"` JSON on stdout, or
 * nothing (exit 0) when the call is allowed.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const GUARDED_TOOLS = new Set(['Edit', 'Write', 'MultiEdit']);

/** Denied only while the file already exists, so a new test file can still be created. */
const EXISTING_FILE_PATTERNS = ['**/*.test.*', '**/test/**', '**/__tests__/**', '**/e2e/**'];

/** Denied whether or not the file exists. */
const ALWAYS_PROTECTED_PATTERNS = [
  '.github/workflows/**',
  '.config/**',
  'scripts/remediation/**',
  'scripts/quality/**',
  'scripts/verify-done.sh',
  'biome.json',
  'docs/development/remediation/tasks.json',
  '.claude/settings.json',
  '.claude/agents/**',
];

export interface Decision {
  allow: boolean;
  reason?: string;
}

/** Converts a glob (`*`, `**`, `?`) over repo-relative POSIX paths into an anchored RegExp. */
function globToRegExp(glob: string): RegExp {
  let source = '';
  for (let index = 0; index < glob.length; index += 1) {
    const char = glob.charAt(index);
    if (char === '*' && glob.charAt(index + 1) === '*') {
      const followedBySlash = glob.charAt(index + 2) === '/';
      source += followedBySlash ? '(?:.*/)?' : '.*';
      index += followedBySlash ? 2 : 1;
    } else if (char === '*') {
      source += '[^/]*';
    } else if (char === '?') {
      source += '[^/]';
    } else {
      source += char.replace(/[.+^${}()|[\]\\]/g, '\\$&');
    }
  }
  return new RegExp(`^${source}$`);
}

function matchesAny(filePath: string, patterns: string[]): boolean {
  return patterns.some((pattern) => globToRegExp(pattern).test(filePath));
}

/**
 * Decides whether a tool call may proceed.
 *
 * @param input.toolName Claude Code tool name; only Edit, Write and MultiEdit are guarded.
 * @param input.filePath Target path relative to the repository root, POSIX separators.
 * @param input.exists Whether the target file exists already.
 * @param input.exceptions `protected_exceptions` globs of the active task.
 * @param input.active Whether the working tree has a `.remediation-task` file.
 */
export function decide(input: {
  toolName: string;
  filePath: string;
  exists: boolean;
  exceptions: string[];
  active: boolean;
}): Decision {
  const { toolName, filePath, exists, exceptions, active } = input;
  if (!active || !GUARDED_TOOLS.has(toolName)) return { allow: true };

  const protectedPath =
    matchesAny(filePath, ALWAYS_PROTECTED_PATTERNS) ||
    (exists && matchesAny(filePath, EXISTING_FILE_PATTERNS));
  if (!protectedPath || matchesAny(filePath, exceptions)) return { allow: true };

  return {
    allow: false,
    reason: `${filePath} is protected for remediation executors; return STATUS: BLOCKED if the task needs this change`,
  };
}

function readExceptions(root: string, taskId: string): string[] {
  try {
    const parsed = JSON.parse(
      readFileSync(path.join(root, 'docs/development/remediation/tasks.json'), 'utf8'),
    );
    const tasks: Array<{ id?: string; protected_exceptions?: string[] }> = Array.isArray(parsed)
      ? parsed
      : (parsed.tasks ?? []);
    return tasks.find((task) => task.id === taskId)?.protected_exceptions ?? [];
  } catch {
    return [];
  }
}

function main(): void {
  const payload = JSON.parse(readFileSync(0, 'utf8'));
  const target: unknown = payload.tool_input?.file_path;
  if (typeof target !== 'string' || !GUARDED_TOOLS.has(payload.tool_name)) return;

  const absolute = path.resolve(payload.cwd ?? process.cwd(), target);
  let root: string;
  try {
    // GIT_DIR and friends (exported by git to hook processes) would override discovery from `-C`.
    const env = Object.fromEntries(
      Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')),
    );
    root = execFileSync('git', ['-C', path.dirname(absolute), 'rev-parse', '--show-toplevel'], {
      encoding: 'utf8',
      env,
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return;
  }

  const taskFile = path.join(root, '.remediation-task');
  if (!existsSync(taskFile)) return;

  const decision = decide({
    toolName: payload.tool_name,
    filePath: path.relative(root, absolute).split(path.sep).join('/'),
    exists: existsSync(absolute),
    exceptions: readExceptions(root, readFileSync(taskFile, 'utf8').trim()),
    active: true,
  });
  if (decision.allow) return;

  process.stdout.write(
    JSON.stringify({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'deny',
        permissionDecisionReason: decision.reason,
      },
    }),
  );
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
