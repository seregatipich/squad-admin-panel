import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const REPO_ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const GRAMMAR_MODULE = 'packages/shared-config/src/bans-cfg.ts';
// The three globs of pnpm-workspace.yaml: each package keeps its sources in `<package>/src`.
const SOURCE_TOPS = ['apps', 'packages', 'docker/rnsquadjs/plugins'];

// The ban token, case-insensitive and not glued to an identifier, so `vacBanned:` is not one.
const BAN_TOKEN = /(?<![0-9A-Za-z_$])banned:/i;
const MATCHING_METHODS = new Set([
  'includes',
  'startsWith',
  'endsWith',
  'indexOf',
  'lastIndexOf',
  'split',
  'match',
  'matchAll',
  'replace',
  'replaceAll',
  'search',
]);

/** The text of a string, template or `+` concatenation of those, or null for any other node. */
function literalText(node: ts.Node): string | null {
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text;
  if (ts.isTemplateExpression(node)) return node.getText();
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    return `${literalText(node.left) ?? ''}${literalText(node.right) ?? ''}`;
  }
  return null;
}

/** Whether `node` is the first argument of `RegExp(...)`, `new RegExp(...)` or a string matching method. */
function isMatcherArgument(node: ts.Node): boolean {
  const call = node.parent;
  if (!call || !(ts.isCallExpression(call) || ts.isNewExpression(call))) return false;
  if (call.arguments?.[0] !== node) return false;
  const callee = call.expression;
  if (ts.isIdentifier(callee)) return callee.text === 'RegExp';
  return ts.isPropertyAccessExpression(callee) && MATCHING_METHODS.has(callee.name.text);
}

/**
 * Whether `source` holds a ban-token matcher: a regex literal containing the token, or a string
 * literal containing it that is passed to `RegExp` or to a string matching method. Comments,
 * description strings and formatter templates are not matchers.
 */
function containsBanMatcher(source: string): boolean {
  // Parsing every source file of the monorepo takes seconds; only a file that spells the word can
  // hold the token (a token split across concatenated literals is not detected).
  if (!/banned/i.test(source)) return false;
  const file = ts.createSourceFile('guard.tsx', source, ts.ScriptTarget.Latest, true);
  let found = false;
  const visit = (node: ts.Node): void => {
    if (found) return;
    if (ts.isRegularExpressionLiteral(node) && BAN_TOKEN.test(node.text)) found = true;
    const text = literalText(node);
    if (text !== null && BAN_TOKEN.test(text) && isMatcherArgument(node)) found = true;
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
}

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      return entry.name === 'node_modules' || entry.name === 'dist' || entry.name === '.next'
        ? []
        : sourceFiles(path);
    }
    return /\.(ts|tsx|js|mjs|cjs)$/.test(entry.name) ? [path] : [];
  });
}

describe('Bans.cfg grammar', () => {
  it('lives in exactly one module: no second `Banned:` matcher in apps, packages or RNSquadJS plugins', () => {
    const roots = SOURCE_TOPS.flatMap((top) =>
      readdirSync(join(REPO_ROOT, top)).map((name) => join(REPO_ROOT, top, name, 'src')),
    );
    const offenders = roots
      .flatMap((root) => {
        try {
          return sourceFiles(root);
        } catch {
          return [];
        }
      })
      .map((file) => relative(REPO_ROOT, file))
      .filter((file) => file !== GRAMMAR_MODULE)
      .filter((file) => containsBanMatcher(readFileSync(join(REPO_ROOT, file), 'utf8')));

    expect(offenders).toEqual([]);
  });

  it('recognises the grammar module itself (the guard is not vacuous)', () => {
    expect(containsBanMatcher(readFileSync(join(REPO_ROOT, GRAMMAR_MODULE), 'utf8'))).toBe(true);
  });

  it.each([
    [
      'the old per-module matcher',
      String.raw`const P = /^(?<prefix>.*?)Banned:(?<steamId>\d{17}):(?<expiry>\d+)/;`,
    ],
    [
      'the canonical grammar copied verbatim',
      String.raw`const P = /^(?<prefix>.*?)(?:Banned:)?(?<id>\d{17}):(?<expiry>\d+)/;`,
    ],
    ['a case-insensitive regex', String.raw`const P = /banned:(\d+)/i;`],
    ['a RegExp built from a string', "const P = new RegExp('Banned:' + id);"],
    ['a startsWith check', "const ok = line.startsWith('Banned:');"],
    ['a split on the token', "const parts = line.split('Banned:');"],
  ])('flags a second matcher written as %s', (_label, source) => {
    expect(containsBanMatcher(source)).toBe(true);
  });

  it.each([
    ['a comment', '// one `Banned:<id>:<expiry>` line per entry'],
    ['an API description string', "const d = 'returns `Banned:<id>:<unix-expiry>` lines';"],
    ['a formatter template', 'const line = `Banned:${id}:${expiry}`;'],
    ['identifiers such as vacBanned', 'const row = { vacBanned: true, CommunityBanned: false };'],
  ])('does not flag %s', (_label, source) => {
    expect(containsBanMatcher(source)).toBe(false);
  });
});
