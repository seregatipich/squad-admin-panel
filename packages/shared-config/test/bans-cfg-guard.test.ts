import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { afterAll, describe, expect, it } from 'vitest';

const REPO_ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const GRAMMAR_MODULE = 'packages/shared-config/src/bans-cfg.ts';
// The three globs of pnpm-workspace.yaml: each package keeps its sources in `<package>/src`.
const SOURCE_TOPS = ['apps', 'packages', 'infrastructure/docker/rnsquadjs/plugins'];
const SOURCE_FILE = /\.(ts|tsx|js|mjs|cjs)$/;

/*
 * What the guard recognises, and what it cannot.
 *
 * Recognised, in a regex literal or in a string that reaches `RegExp(...)` or a string matching
 * method:
 * - the ban token `Banned:` in any case, spelled as one literal, as a concatenation of literals
 *   (`'Ban' + 'ned:'`), with regex noise inside it (`Banned\s*:`, `Ban(?:ned):`) or as `Ban\w*ned:`;
 * - a string constant that is exactly the token (`const T = 'Banned:'`, whatever is done with it
 *   later) and an array of literals joined into it (`['Banned', ':'].join('')`);
 * - the bare `<id>:<expiry>` matcher: any regex literal or `RegExp` pattern that matches a
 *   17-digit or 32-hex id followed by `:` and digits, yet rejects `12:30`, an id without a colon
 *   and an id with nothing after the colon. The test runs the pattern, so how it is written does
 *   not matter.
 *
 * Not recognised, because no static check can: a token assembled across statements or at run time
 * (`const a = 'Banned'; a + ':'`, `String.fromCharCode`, a decoded string, a template with a
 * substitution handed to `RegExp`), a grammar copied without the token or the id shapes spelled out
 * (`line.split(':')` on a line found by other means), and any matcher outside the scanned sources.
 * Review catches those; this test makes the lazy copies fail.
 */

// The ban token, case-insensitive and not glued to an identifier, so `vacBanned:` is not one.
const BAN_TOKEN = /(?<![0-9A-Za-z_$])ban\w*ned\??:/i;
// A file without one of these cannot hold a matcher this guard recognises: the word with at most 16
// characters of noise or concatenation between `ban` and `ned`, or an id length quantifier.
const CANDIDATE_FILE = /ban.{0,16}ned|\{\s*(?:17|32)\s*[,}]/i;
const BAN_TOKEN_CONSTANT = /^\s*banned\s*:\s*$/i;
const BARE_MATCH_SAMPLES = ['76561198000000001:0', '0123456789abcdef0123456789abcdef:1791136110'];
const BARE_REJECT_SAMPLES = ['12:30', '76561198000000001', '76561198000000001:'];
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

/** Whether `node` is the first argument of `RegExp(...)` or `new RegExp(...)`. */
function isRegExpArgument(node: ts.Node): boolean {
  const call = node.parent;
  if (!call || !(ts.isCallExpression(call) || ts.isNewExpression(call))) return false;
  return (
    call.arguments?.[0] === node &&
    ts.isIdentifier(call.expression) &&
    call.expression.text === 'RegExp'
  );
}

/** Whether `text` spells the ban token once regex noise (`(?:`, groups, `\s*`, `\w*`, `.*`) is removed. */
function spellsBanToken(text: string): boolean {
  return BAN_TOKEN.test(text.replace(/\(\?:|[()]|\\[sw][*+]?|\.[*+]/g, ''));
}

/**
 * Whether the regex `pattern` reads a bare `<id>:<expiry>` ban line: it matches a sample line with
 * the id and the colon inside the match, yet rejects `12:30`, an id without a colon and an id with
 * nothing after the colon. Patterns that do not compile do not.
 */
function matchesBareBanLine(pattern: string, flags: string): boolean {
  let regex: RegExp;
  try {
    regex = new RegExp(pattern, flags.replace(/[gy]/g, ''));
  } catch {
    return false;
  }
  const readsSample = (sample: string): boolean => {
    return (regex.exec(sample)?.[0] ?? '').includes(':');
  };
  return BARE_MATCH_SAMPLES.some(readsSample) && !BARE_REJECT_SAMPLES.some((s) => regex.test(s));
}

/** The text of an array literal of string literals joined as `.join(separator)` would, or null. */
function joinedArrayText(node: ts.ArrayLiteralExpression): string | null {
  const call = node.parent?.parent;
  const callee = node.parent;
  if (
    !call ||
    !ts.isCallExpression(call) ||
    !ts.isPropertyAccessExpression(callee) ||
    callee.name.text !== 'join'
  ) {
    return null;
  }
  const parts = node.elements.map((element) => literalText(element));
  if (parts.some((part) => part === null)) return null;
  const separator = call.arguments[0] ? literalText(call.arguments[0]) : ',';
  return separator === null ? null : parts.join(separator);
}

/**
 * Whether `source` holds a ban-line matcher: see the comment at the top of this file for the forms
 * that are recognised. Comments, description strings and formatter templates are not matchers.
 */
function containsBanMatcher(source: string): boolean {
  // Parsing every source file of the monorepo takes tens of seconds; a matcher has to spell a
  // fragment of the word or quantify an id length, so other files are skipped.
  if (!CANDIDATE_FILE.test(source)) return false;
  const file = ts.createSourceFile('guard.tsx', source, ts.ScriptTarget.Latest, true);
  let found = false;
  const visit = (node: ts.Node): void => {
    if (found) return;
    if (ts.isRegularExpressionLiteral(node)) {
      const lastSlash = node.text.lastIndexOf('/');
      const pattern = node.text.slice(1, lastSlash);
      if (spellsBanToken(pattern) || matchesBareBanLine(pattern, node.text.slice(lastSlash + 1))) {
        found = true;
      }
    }
    const text = literalText(node);
    if (text !== null && !text.includes('${')) {
      if (BAN_TOKEN_CONSTANT.test(text)) found = true;
      if (isRegExpArgument(node) && matchesBareBanLine(text, '')) found = true;
    }
    if (text !== null && spellsBanToken(text) && isMatcherArgument(node)) found = true;
    if (ts.isArrayLiteralExpression(node)) {
      const joined = joinedArrayText(node);
      if (joined !== null && spellsBanToken(joined)) found = true;
    }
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
    return SOURCE_FILE.test(entry.name) ? [path] : [];
  });
}

/** Every source file below `<top>/<package>/src` of `repoRoot` that is scanned by the guard. */
function scannedFiles(repoRoot: string): string[] {
  const roots = SOURCE_TOPS.flatMap((top) =>
    readdirSync(join(repoRoot, top)).map((name) => join(repoRoot, top, name, 'src')),
  );
  return roots.flatMap((root) => {
    try {
      return sourceFiles(root);
    } catch {
      return [];
    }
  });
}

/** The scanned files of `repoRoot`, relative to it, that hold a ban matcher, the grammar module excluded. */
function findSecondMatchers(repoRoot: string): string[] {
  return scannedFiles(repoRoot)
    .map((file) => relative(repoRoot, file))
    .filter((file) => file !== GRAMMAR_MODULE)
    .filter((file) => containsBanMatcher(readFileSync(join(repoRoot, file), 'utf8')));
}

describe('Bans.cfg grammar', () => {
  // Parses the sources that spell the token: about a second on an idle host, much more on a loaded CI runner.
  it('lives in exactly one module: no second `Banned:` matcher in apps, packages or RNSquadJS plugins', () => {
    expect(findSecondMatchers(REPO_ROOT)).toEqual([]);
  }, 120_000);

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
    ['a regex with whitespace before the colon', String.raw`const P = /Banned\s*:/;`],
    ['a regex with a group inside the word', 'const P = /Ban(?:ned):/;'],
    ['a regex with an optional ending', 'const P = /Ban(?:ned)?:/;'],
    ['a regex with a wildcard inside the word', String.raw`const P = /Ban\w*ned:/;`],
    ['a RegExp built from a string', "const P = new RegExp('Banned:' + id);"],
    ['a RegExp built from split literals', "const P = new RegExp('Ban' + 'ned:' + id);"],
    ['a startsWith check', "const ok = line.startsWith('Banned:');"],
    ['a split on the token', "const parts = line.split('Banned:');"],
    ['a token held in a constant', "const T = 'Banned:'; const ok = line.startsWith(T);"],
    ['a token joined from an array', "const ok = line.includes(['Banned', ':'].join(''));"],
    ['a bare Steam matcher', String.raw`const P = /^(\d{17}):(\d+)/;`],
    ['a bare matcher with character classes', 'const P = /([0-9]{17}|[0-9a-f]{32}):([0-9]+)$/i;'],
    ['a bare EOS-only matcher', String.raw`const P = /\b[0-9A-Fa-f]{32}:\d+/;`],
    ['a bare matcher built from a string', String.raw`const P = new RegExp('^(\\d{17}):(\\d+)');`],
  ])('flags a second matcher written as %s', (_label, source) => {
    expect(containsBanMatcher(source)).toBe(true);
  });

  it.each([
    ['a comment', '// one `Banned:<id>:<expiry>` line per entry'],
    ['an API description string', "const d = 'returns `Banned:<id>:<unix-expiry>` lines';"],
    ['a formatter template', 'const line = `Banned:${id}:${expiry}`;'],
    ['identifiers such as vacBanned', 'const row = { vacBanned: true, CommunityBanned: false };'],
    ['an unbanned: label', "const key = line.startsWith('unbanned:');"],
    ['a time-of-day regex', String.raw`const P = /^\d+:\d+$/;`],
    ['a SteamID64 validator', String.raw`const P = /^\d{17}$/;`],
    ['a SteamID64 with a trailing colon only', String.raw`const P = /^\d{17}:$/;`],
    ['a status label', "const label = 'Banned';"],
  ])('does not flag %s', (_label, source) => {
    expect(containsBanMatcher(source)).toBe(false);
  });

  describe('scan scope', () => {
    // Spelled out on purpose: the scope under test must not follow the constant it checks.
    const PACKAGE_TOPS = ['apps', 'packages', 'infrastructure/docker/rnsquadjs/plugins'];
    const MATCHER = String.raw`export const P = /^(\d{17}):(\d+)/;`;
    const fixtureRoot = mkdtempSync(join(tmpdir(), 'bans-cfg-guard-'));
    const place = (path: string) => {
      const file = join(fixtureRoot, path);
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, MATCHER);
    };
    // `<top>/<package>/src` for each top, with one file of every extension the guard must read.
    for (const top of PACKAGE_TOPS) {
      for (const extension of ['ts', 'tsx', 'js', 'mjs', 'cjs']) {
        place(`${top}/pkg/src/second.${extension}`);
      }
    }
    place('apps/pkg/src/nested/deep/second.ts');
    // Files the guard must skip.
    place('apps/pkg/src/node_modules/dep/index.ts');
    place('apps/pkg/src/dist/out.js');
    place('apps/pkg/notes/second.ts');
    place('apps/pkg/src/readme.md');

    afterAll(() => rmSync(fixtureRoot, { recursive: true, force: true }));

    it.each(['ts', 'tsx', 'js', 'mjs', 'cjs'])(
      'scans .%s files in every package top',
      (extension) => {
        const offenders = findSecondMatchers(fixtureRoot);

        for (const top of PACKAGE_TOPS) {
          expect(offenders).toContain(`${top}/pkg/src/second.${extension}`);
        }
      },
    );

    it('scans nested folders and skips node_modules, dist, folders outside src and other file types', () => {
      expect(findSecondMatchers(fixtureRoot).sort()).toEqual(
        [
          ...PACKAGE_TOPS.flatMap((top) =>
            ['ts', 'tsx', 'js', 'mjs', 'cjs'].map(
              (extension) => `${top}/pkg/src/second.${extension}`,
            ),
          ),
          'apps/pkg/src/nested/deep/second.ts',
        ].sort(),
      );
    });

    it('reads the RNSquadJS plugins of the real repository', () => {
      const scanned = scannedFiles(REPO_ROOT).map((file) => relative(REPO_ROOT, file));

      expect(
        scanned.some((file) => file.startsWith('infrastructure/docker/rnsquadjs/plugins/')),
      ).toBe(true);
    });
  });
});
