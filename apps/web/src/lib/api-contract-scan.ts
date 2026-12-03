/**
 * Test-only static scanner behind `api-contract.test.ts`: collects every backend call the code of
 * visible screens can make (path + query keys) so the test can check it against `api-contract.json`.
 * Imported only by tests; it never ships in a bundle.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const SRC_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export interface ContractRoute {
  method: string;
  path: string;
  ref: string;
  query: string[] | null;
  deny: boolean;
  queryRef: string | null;
}

export interface FoundCall {
  /** Path under `src/`. */
  file: string;
  line: number;
  method: string;
  /** Backend path with every dynamic segment as `{x}`. */
  path: string;
  /** Query keys that could be resolved statically. */
  keys: string[];
  /** Why the path or the query keys could not be resolved; the call is then only partly checked. */
  unresolved: string[];
  /** The call site, trimmed. */
  src: string;
}

export interface Problem {
  call: FoundCall;
  kind: 'unknown endpoint' | 'wrong method' | 'literal on id segment' | 'unknown query key';
  detail: string;
}

// ---------------------------------------------------------------- source files

export function listSources(): string[] {
  return readdirSync(SRC_DIR, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && /\.(ts|tsx)$/.test(entry.name))
    .map((entry) => path.relative(SRC_DIR, path.join(entry.parentPath, entry.name)))
    .filter(
      (file) =>
        !/\.(test|spec)\.tsx?$/.test(file) &&
        !file.endsWith('.d.ts') &&
        !/(^|\/)(local-mocks|__mocks__)\//.test(file) &&
        !/(^|\/)test-[\w-]+\.tsx?$/.test(file) &&
        !file.startsWith('lib/api-contract-scan'),
    )
    .sort();
}

/** URL of the route an `app/` file belongs to (`[id]` → `x`, `(group)` dropped); null outside `app/`. */
export function routeOfFile(file: string): string | null {
  if (!file.startsWith('app/')) return null;
  const dirs = file.split('/').slice(1, -1);
  const segments = dirs
    .filter((segment) => !/^\(.*\)$/.test(segment))
    .map((segment) => (/^\[.*\]$/.test(segment) ? 'x' : segment));
  return `/${segments.join('/')}`;
}

function resolveImport(from: string, spec: string): string | null {
  let base: string;
  if (spec.startsWith('@/')) base = path.join(SRC_DIR, spec.slice(2));
  else if (spec.startsWith('.')) base = path.resolve(SRC_DIR, path.dirname(from), spec);
  else return null;
  for (const candidate of [
    base,
    `${base}.ts`,
    `${base}.tsx`,
    path.join(base, 'index.ts'),
    path.join(base, 'index.tsx'),
  ]) {
    if (existsSync(candidate) && /\.(ts|tsx)$/.test(candidate)) {
      return path.relative(SRC_DIR, candidate);
    }
  }
  return null;
}

const IMPORT_RE = /(?:from|import)\s*\(?\s*['"]([^'"]+)['"]/g;

/**
 * Files whose code a user of the visible nav can run: every `app/` file of a route that is not
 * hidden, `proxy.ts`, and everything they import (transitively).
 */
export function visibleFiles(
  files: readonly string[],
  texts: ReadonlyMap<string, string>,
  isHidden: (route: string) => boolean,
): Set<string> {
  const seen = new Set<string>();
  const queue = files.filter((file) => {
    const route = routeOfFile(file);
    return file === 'proxy.ts' || (route !== null && !isHidden(route));
  });
  const known = new Set(files);
  while (queue.length > 0) {
    const file = queue.pop() as string;
    if (seen.has(file)) continue;
    seen.add(file);
    for (const match of (texts.get(file) ?? '').matchAll(IMPORT_RE)) {
      const target = resolveImport(file, match[1] as string);
      if (target && known.has(target) && !seen.has(target)) queue.push(target);
    }
  }
  return seen;
}

// ------------------------------------------------------------------- scanning

interface FunctionDef {
  file: string;
  params: string[];
  body: string;
}

/** Top-level `function f(…)` / `const f = (…) =>` definitions by name (first wins). */
export function indexFunctions(texts: ReadonlyMap<string, string>): Map<string, FunctionDef> {
  const defs = new Map<string, FunctionDef>();
  const re =
    /(?:function\s+(\w+)\s*(?:<[^>(]*>)?\s*\(([^)]*)\)[^{=]*\{|const\s+(\w+)\s*=\s*(?:async\s*)?\(([^)]*)\)\s*(?::[^=]+)?=>\s*)/g;
  for (const [file, text] of texts) {
    for (const match of text.matchAll(re)) {
      const name = (match[1] ?? match[3]) as string;
      if (defs.has(name)) continue;
      const params = ((match[2] ?? match[4]) as string)
        .split(',')
        .map((param) =>
          param
            .trim()
            .replace(/[?:=].*$/s, '')
            .trim(),
        )
        .filter(Boolean);
      const start = match.index + match[0].length;
      const isBlock = match[0].trimEnd().endsWith('{');
      const body = isBlock ? balanced(text, start - 1, '{', '}') : text.slice(start, start + 400);
      defs.set(name, { file, params, body });
    }
  }
  return defs;
}

/** Text from the opener at `open` to its matching closer (exclusive of both). */
function balanced(text: string, open: number, opener: string, closer: string): string {
  let depth = 0;
  let quote = '';
  for (let i = open; i < text.length; i++) {
    const ch = text[i] as string;
    if (quote) {
      if (ch === '\\') i++;
      else if (ch === quote) quote = '';
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') quote = ch;
    else if (ch === opener) depth++;
    else if (ch === closer && --depth === 0) return text.slice(open + 1, i);
  }
  return text.slice(open + 1);
}

/** Splits at commas that are not inside brackets or strings. */
function splitTop(text: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let quote = '';
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i] as string;
    if (quote) {
      if (ch === '\\') i++;
      else if (ch === quote) quote = '';
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') quote = ch;
    else if ('([{'.includes(ch)) depth++;
    else if (')]}'.includes(ch)) depth--;
    else if (ch === ',' && depth === 0) {
      parts.push(text.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(text.slice(start));
  return parts.map((part) => part.trim()).filter(Boolean);
}

/** `${…}` (with nesting) → `{x}`. */
function dynamicToX(text: string): string {
  let out = '';
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '$' && text[i + 1] === '{') {
      const inner = balanced(text, i + 1, '{', '}');
      out += '{x}';
      i += inner.length + 2;
    } else out += text[i];
  }
  return out;
}

function stringLiteral(expr: string): string | null {
  const text = expr.trim().replace(/\s+as\s+const$/, '');
  const quote = text[0];
  if (!quote || !'\'"`'.includes(quote) || text[text.length - 1] !== quote) return null;
  return text.slice(1, -1);
}

/** Query keys set on `variable` (`variable.set('k', …)` / `.append`) anywhere in `text`. */
function keysSetOn(variable: string, text: string): string[] {
  const re = new RegExp(`\\b${variable}\\.(?:set|append)\\(\\s*['"\`](\\w+)['"\`]`, 'g');
  return [...text.matchAll(re)].map((match) => match[1] as string);
}

/** Every `.set('k'` / `.append('k'` literal of a function body, following calls to indexed functions. */
function keysOfBuilder(
  name: string,
  defs: ReadonlyMap<string, FunctionDef>,
  depth = 0,
  visited = new Set<string>(),
): { keys: string[]; unresolved: string[] } {
  const def = defs.get(name);
  if (!def || visited.has(name)) return { keys: [], unresolved: [`builder ${name} not found`] };
  visited.add(name);
  const keys = [...def.body.matchAll(/\.(?:set|append)\(\s*['"`](\w+)['"`]/g)].map(
    (match) => match[1] as string,
  );
  const unresolved: string[] = [];
  // `return { cursor, limit }`-style builders (lib/data `toQuery`)
  const ret = /return\s*\{/.exec(def.body);
  if (ret) {
    const objectKeys = objectLiteralKeys(
      balanced(def.body, ret.index + ret[0].length - 1, '{', '}'),
    );
    keys.push(...objectKeys.keys);
    unresolved.push(...objectKeys.unresolved);
  }
  if (depth < 2) {
    for (const call of def.body.matchAll(/\b([a-zA-Z_]\w*)\(/g)) {
      const callee = call[1] as string;
      if (callee !== name && /^build\w*(Query|Params)\w*$|^to\w*Query\w*$/.test(callee)) {
        const nested = keysOfBuilder(callee, defs, depth + 1, visited);
        keys.push(...nested.keys);
      }
    }
  }
  if (keys.length === 0 && unresolved.length === 0) unresolved.push(`builder ${name} has no keys`);
  return { keys, unresolved };
}

function objectLiteralKeys(inner: string): { keys: string[]; unresolved: string[] } {
  const keys: string[] = [];
  const unresolved: string[] = [];
  for (const entry of splitTop(inner)) {
    if (entry.startsWith('...')) {
      unresolved.push(`spread ${entry}`);
      continue;
    }
    const key = /^(?:['"`]([\w-]+)['"`]|(\w+))\s*(?::|$)/.exec(entry);
    if (key) keys.push((key[1] ?? key[2]) as string);
    else if (/^\[/.test(entry)) unresolved.push(`computed key ${entry.slice(0, 30)}`);
  }
  return { keys, unresolved };
}

/** Index of the first `char` outside a `${…}` (a `?` of a ternary inside a template is not a query). */
function firstTopLevel(text: string, char: string): number {
  let depth = 0;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '$' && text[i + 1] === '{') {
      depth++;
      i++;
    } else if (depth > 0) {
      if (text[i] === '{') depth++;
      else if (text[i] === '}') depth--;
    } else if (text[i] === char) return i;
  }
  return -1;
}

function lineOf(text: string, index: number): number {
  let line = 1;
  for (let i = 0; i < index; i++) if (text[i] === '\n') line++;
  return line;
}

function isCommentLine(text: string, index: number): boolean {
  const start = text.lastIndexOf('\n', index) + 1;
  return /^\s*(\/\/|\*|\/\*)/.test(text.slice(start, text.indexOf('\n', index) + 1 || undefined));
}

function methodAfter(text: string, from: number): string {
  const window = text.slice(from, from + 500);
  // stop at the end of the call that holds the URL
  let depth = 0;
  let end = window.length;
  for (let i = 0; i < window.length; i++) {
    const ch = window[i];
    if (ch === '(' || ch === '{') depth++;
    else if (ch === ')' || ch === '}') {
      depth--;
      if (depth < 0) {
        end = i;
        break;
      }
    }
  }
  // `method: editingId ? 'PATCH' : 'POST'` names two methods: `PATCH|POST`
  const field = /method:\s*([^,}\n]+)/.exec(window.slice(0, end));
  const named = [...(field?.[1] ?? '').matchAll(/['"](GET|POST|PUT|PATCH|DELETE)['"]/g)].map(
    (match) => match[1] as string,
  );
  return named.length > 0 ? [...new Set(named)].join('|') : 'GET';
}

/** Calls written as a literal `/api/v1/...` URL (apiFetch, apiSend, fetch, XHR, SSR fetches). */
function scanLiteralUrls(
  file: string,
  text: string,
  defs: ReadonlyMap<string, FunctionDef>,
): FoundCall[] {
  const calls: FoundCall[] = [];
  for (const match of text.matchAll(/\/api\/v1(?=\/)/g)) {
    const before = text[match.index - 1] ?? '';
    if (!/['"`}]/.test(before) || isCommentLine(text, match.index)) continue;
    // read to the closing quote / whitespace at template depth 0
    let end = match.index + match[0].length;
    let depth = 0;
    while (end < text.length) {
      const ch = text[end] as string;
      if (ch === '$' && text[end + 1] === '{') {
        depth++;
        end += 2;
        continue;
      }
      if (depth > 0) {
        if (ch === '{') depth++;
        else if (ch === '}') depth--;
        end++;
        continue;
      }
      if (/['"`\s]/.test(ch)) break;
      end++;
    }
    const raw = text.slice(match.index + match[0].length, end);
    const queryAt = firstTopLevel(raw, '?');
    const rawPath = queryAt === -1 ? raw : raw.slice(0, queryAt);
    const rawQuery = queryAt === -1 ? '' : raw.slice(queryAt + 1);
    const keys: string[] = [];
    const unresolved: string[] = [];
    for (const piece of rawQuery.split('&').filter(Boolean)) {
      if (!piece.includes('${')) keys.push(piece.split('=')[0] as string);
      else if (piece.startsWith('${')) {
        const expr = balanced(piece, 1, '{', '}').trim();
        const call = /^(\w+)\(/.exec(expr);
        const variable = /^(\w+)(?:\.toString\(\))?$/.exec(expr);
        if (call && call[1] !== 'encodeURIComponent') {
          const built = keysOfBuilder(call[1] as string, defs);
          keys.push(...built.keys);
          unresolved.push(...built.unresolved);
        } else if (variable) {
          const alias = new RegExp(`const\\s+${variable[1]}\\s*=\\s*(\\w+)\\.toString\\(\\)`).exec(
            text,
          );
          const set = keysSetOn((alias?.[1] ?? variable[1]) as string, text);
          keys.push(...set);
          if (set.length === 0)
            unresolved.push(`query variable ${variable[1]} sets no literal keys`);
        } else unresolved.push(`query expression ${expr.slice(0, 40)}`);
      } else keys.push(piece.split('=')[0]?.replace(/\$\{[^}]*\}/g, '') as string);
    }
    const open = text.slice(Math.max(0, match.index - 40), match.index);
    const xhr = /open\(\s*['"](GET|POST|PUT|PATCH|DELETE)['"]\s*,\s*[`'"]?$/.exec(open);
    const apiPath = dynamicToX(rawPath).replace(/\/+$/, '');
    if (apiPath === '') continue;
    calls.push({
      file,
      line: lineOf(text, match.index),
      method: xhr ? (xhr[1] as string) : methodAfter(text, end),
      path: apiPath,
      keys: [...new Set(keys.filter(Boolean))].sort(),
      unresolved,
      src: text
        .slice(text.lastIndexOf('\n', match.index) + 1, text.indexOf('\n', match.index))
        .trim()
        .slice(0, 110),
    });
  }
  return calls;
}

const DATA_CALL_RE =
  /\b(getJson|getNdjson|getStream|sendJson|sendEmpty)\s*(?:<(?:[^<>()]|<[^<>]*>)*>)?\s*\(/g;

/** Resolves a lib/data path argument: a literal, or a call of a local path helper such as `playerPath`. */
function resolveDataPath(
  expr: string,
  defs: ReadonlyMap<string, FunctionDef>,
): { path: string | null; why: string } {
  const literal = stringLiteral(expr);
  if (literal !== null) return { path: dynamicToX(literal), why: '' };
  const call = /^(\w+)\(([\s\S]*)\)$/.exec(expr.trim());
  const def = call ? defs.get(call[1] as string) : undefined;
  if (call && def) {
    const template = /`([^`]*)`/.exec(def.body);
    if (template) {
      const args = splitTop(call[2] as string);
      let out = '';
      const tpl = template[1] as string;
      for (let i = 0; i < tpl.length; i++) {
        if (tpl[i] === '$' && tpl[i + 1] === '{') {
          const inner = balanced(tpl, i + 1, '{', '}');
          const index = def.params.findIndex((param) => new RegExp(`\\b${param}\\b`).test(inner));
          const arg = index >= 0 ? stringLiteral(args[index] ?? '') : null;
          out += arg !== null ? dynamicToX(arg) : '{x}';
          i += inner.length + 2;
        } else out += tpl[i];
      }
      return { path: out, why: '' };
    }
  }
  return { path: null, why: `path expression ${expr.slice(0, 50)}` };
}

function scanDataLayer(
  file: string,
  text: string,
  defs: ReadonlyMap<string, FunctionDef>,
): FoundCall[] {
  const calls: FoundCall[] = [];
  for (const match of text.matchAll(DATA_CALL_RE)) {
    const before = text.slice(Math.max(0, match.index - 12), match.index);
    if (/function\s+$/.test(before) || isCommentLine(text, match.index)) continue;
    const args = splitTop(balanced(text, match.index + match[0].length - 1, '(', ')'));
    const fn = match[1] as string;
    let method = 'GET';
    let pathArg = args[0] ?? '';
    let queryArg: string | undefined = args[1];
    if (fn === 'sendJson' || fn === 'sendEmpty') {
      method = stringLiteral(args[0] ?? '') ?? 'GET';
      pathArg = args[1] ?? '';
      queryArg = undefined;
    } else if (fn === 'getStream') queryArg = args[2];
    const resolved = resolveDataPath(pathArg, defs);
    const unresolved: string[] = [];
    if (resolved.path === null) unresolved.push(resolved.why);
    const keys: string[] = [];
    const q = (queryArg ?? '').trim();
    if (q && q !== 'undefined') {
      if (q.startsWith('{')) {
        const parsed = objectLiteralKeys(balanced(q, 0, '{', '}'));
        keys.push(...parsed.keys);
        unresolved.push(...parsed.unresolved);
      } else {
        const call = /^(\w+)\(/.exec(q);
        if (call) {
          const built = keysOfBuilder(call[1] as string, defs);
          keys.push(...built.keys);
          unresolved.push(...built.unresolved);
        } else unresolved.push(`query ${q.slice(0, 40)}`);
      }
    }
    calls.push({
      file,
      line: lineOf(text, match.index),
      method,
      path: (resolved.path ?? '?').replace(/\/+$/, '') || '/',
      keys: [...new Set(keys)].sort(),
      unresolved,
      src: `${fn}(${pathArg.slice(0, 70)})`,
    });
  }
  return calls;
}

/** Typed `@squad/api-client` calls: `client.GET('/me')`. */
function scanTypedClient(file: string, text: string): FoundCall[] {
  const calls: FoundCall[] = [];
  for (const match of text.matchAll(
    /\b(?:client|api)\.(GET|POST|PUT|PATCH|DELETE)\(\s*'(\/[^']*)'/g,
  )) {
    calls.push({
      file,
      line: lineOf(text, match.index),
      method: match[1] as string,
      path: (match[2] as string).replace(/\{[^}]*\}/g, '{x}'),
      keys: [],
      unresolved: [],
      src: match[0],
    });
  }
  return calls;
}

export function scanCalls(
  files: Iterable<string>,
  texts: ReadonlyMap<string, string>,
  defs: ReadonlyMap<string, FunctionDef>,
): FoundCall[] {
  const calls: FoundCall[] = [];
  for (const file of files) {
    const text = texts.get(file) ?? '';
    calls.push(...scanLiteralUrls(file, text, defs));
    if (file !== 'lib/data/transport.ts') calls.push(...scanDataLayer(file, text, defs));
    calls.push(...scanTypedClient(file, text));
  }
  return calls;
}

// ------------------------------------------------------------------- checking

/** A path parameter that the backend parses as a number or uuid (`{id}`, `{extId}`, `{server_id}`). */
const ID_PARAM = /^\{(id|\w+Id|\w+_id)\}$/;

function segmentsMatch(code: string[], route: string[]): { ok: boolean; literalOnId: boolean } {
  if (code.length !== route.length) return { ok: false, literalOnId: false };
  let literalOnId = false;
  for (let i = 0; i < code.length; i++) {
    const a = code[i] as string;
    const b = route[i] as string;
    const routeParam = b.startsWith('{');
    if (a.includes('{x}')) {
      if (!routeParam && a !== '{x}') return { ok: false, literalOnId: false };
      continue;
    }
    if (routeParam) {
      if (ID_PARAM.test(b) && !/^\d+$|^[0-9a-f-]{32,36}$/i.test(a)) literalOnId = true;
      continue;
    }
    if (a !== b) return { ok: false, literalOnId: false };
  }
  return { ok: true, literalOnId };
}

export function checkCall(call: FoundCall, routes: readonly ContractRoute[]): Problem | null {
  if (call.path === '?') return null;
  const code = call.path.split('/').filter(Boolean);
  const paths = routes
    .map((route) => ({ route, hit: segmentsMatch(code, route.path.split('/').filter(Boolean)) }))
    .filter((entry) => entry.hit.ok);
  if (paths.length === 0) {
    return { call, kind: 'unknown endpoint', detail: `${call.method} ${call.path}` };
  }
  const methods = call.method.split('|');
  const sameMethod = paths.filter((entry) => methods.includes(entry.route.method));
  if (sameMethod.length === 0) {
    const have = paths.map((entry) => entry.route.method).join('/');
    return { call, kind: 'wrong method', detail: `${call.path} exists only as ${have}` };
  }
  const clean = sameMethod.filter((entry) => !entry.hit.literalOnId);
  if (clean.length === 0) {
    const route = sameMethod[0]?.route;
    return {
      call,
      kind: 'literal on id segment',
      detail: `${call.method} ${call.path} would be read as ${route?.path} (${route?.ref})`,
    };
  }
  const allowed = new Set(clean.flatMap((entry) => entry.route.query ?? []));
  const unknown = call.keys.filter((key) => !allowed.has(key));
  if (unknown.length > 0) {
    const route = clean[0]?.route;
    return {
      call,
      kind: 'unknown query key',
      detail: `${call.method} ${call.path}: ${unknown.join(', ')}; allowed: ${[...allowed].sort().join(', ') || '(no Query struct)'} (${route?.queryRef ?? route?.ref})`,
    };
  }
  return null;
}

/** Text of every scanned source file, by path under `src/`. */
export function readSources(files: readonly string[]): Map<string, string> {
  return new Map(files.map((file) => [file, readFileSync(path.join(SRC_DIR, file), 'utf8')]));
}
