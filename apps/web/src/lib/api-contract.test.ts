import { beforeAll, describe, expect, it, vi } from 'vitest';
import contract from './api-contract.json';
import {
  type ContractRoute,
  checkCall,
  type FoundCall,
  indexFunctions,
  listSources,
  type Problem,
  readSources,
  scanCalls,
  visibleFiles,
} from './api-contract-scan';

/**
 * Ratchet: every backend call the code of a visible screen can make must be a route of
 * garnison-backend (method + path) with query keys its `Query` struct has, per `api-contract.json`.
 * "Visible" = an `app/` route that `HIDDEN_ROUTE_PREFIXES` does not hide, plus everything such files
 * import. The contract is generated from the Rust sources (`tools/gen-api-contract.py`), so no
 * backend is needed here.
 *
 * `route-audit.py` missed `/matches/count`, `/ban-sources/options`, `?${buildQuery(filters)}` and the
 * `lib/data` helpers because it matched a literal segment to `{id}`, read keys only from the same
 * file, and never looked at `getJson('/path', {…})`. This test closes those three holes.
 */
const routes = contract.routes as ContractRoute[];

/**
 * Calls the scanner reads wrongly although they are fine. Each entry must still be raised by the
 * scanner (a stale entry fails), so the list can only shrink.
 */
const FALSE_POSITIVES: ReadonlyArray<{ file: string; path: string; why: string }> = [];

/**
 * Real problems that are known and owned by someone else. Each entry must still be raised (a fixed
 * call fails the test until its entry is deleted), and a NEW problem is never added here silently.
 */
const KNOWN_DEBT: ReadonlyArray<{
  file: string;
  path: string;
  key: string;
  owner: string;
  why: string;
}> = [
  {
    file: 'app/(dashboard)/servers/[id]/player-card-panels.tsx',
    path: '/players/{x}/moderation-actions',
    key: 'action_type',
    owner: 'Dev B (player card)',
    why: 'GET /players/{id}/moderation-actions takes cursor and limit only (the filter must be client-side); the panel also reads `actions` instead of `items`',
  },
  {
    file: 'app/(dashboard)/servers/[id]/player-card-prefetch.ts',
    path: '/players/{x}/moderation-actions',
    key: 'active_bans',
    owner: 'Dev B (player card)',
    why: 'no active_bans filter in the backend; PlayerActionCard reads `actions` instead of `items`',
  },
  {
    file: 'app/(dashboard)/servers/[id]/player-card-prefetch.ts',
    path: '/players/{x}/presence/daily',
    key: 'range',
    owner: 'Dev B (player card)',
    why: 'the backend takes from and to (PeriodQuery, players/types.rs:195), not range',
  },
];

/**
 * Calls whose path or query keys the scanner cannot resolve. They are only partly checked, so a NEW
 * one fails: write the path as a literal and the query as an object literal, or add it here after
 * checking it by hand.
 */
const UNRESOLVED_BASELINE: ReadonlyArray<{ prefix: string; why: string }> = [
  {
    prefix: 'lib/data/moderation.ts: GET /players/{x}/notes (spread ...query)',
    why: '`query` is a PageQuery {cursor, limit}',
  },
  {
    prefix: 'lib/data/moderation.ts: GET /players/{x}/moderation-actions (spread ...query)',
    why: '`query` is a PageQuery {cursor, limit}',
  },
];

let visible: Set<string>;
let calls: FoundCall[];

beforeAll(async () => {
  vi.stubEnv('SAP_SHOW_ALL_SECTIONS', '');
  vi.resetModules();
  const { isRouteHidden } = await import('./features');
  const files = listSources();
  const texts = readSources(files);
  visible = visibleFiles(files, texts, isRouteHidden);
  calls = scanCalls(visible, texts, indexFunctions(texts));
});

function key(call: FoundCall): string {
  return `${call.file}: ${call.method} ${call.path}`;
}

/** Problems of the visible calls, with the reviewed exceptions taken out. */
function openProblems(): { open: Problem[]; unusedExceptions: string[] } {
  const all = calls
    .map((call) => checkCall(call, routes))
    .filter((problem): problem is Problem => problem !== null);
  const used = new Set<string>();
  const open = all.filter((problem) => {
    const falsePositive = FALSE_POSITIVES.find(
      (entry) => entry.file === problem.call.file && entry.path === problem.call.path,
    );
    if (falsePositive) {
      used.add(`${falsePositive.file} ${falsePositive.path}`);
      return false;
    }
    const debt = KNOWN_DEBT.find(
      (entry) =>
        entry.file === problem.call.file &&
        entry.path === problem.call.path &&
        problem.detail.includes(entry.key),
    );
    if (debt) {
      used.add(`${debt.file} ${debt.path} ${debt.key}`);
      return false;
    }
    return true;
  });
  const unusedExceptions = [
    ...FALSE_POSITIVES.map((entry) => `${entry.file} ${entry.path}`),
    ...KNOWN_DEBT.map((entry) => `${entry.file} ${entry.path} ${entry.key}`),
  ].filter((entry) => !used.has(entry));
  return { open, unusedExceptions };
}

describe('api contract of visible screens', () => {
  it('scans the visible code and finds its calls', () => {
    expect(visible.size).toBeGreaterThan(300);
    expect(visible.has('app/(dashboard)/servers/page.tsx')).toBe(true);
    expect(visible.has('app/(dashboard)/matches/page.tsx')).toBe(false);
    expect(calls.length).toBeGreaterThan(50);
  });

  it('calls only routes and query keys that garnison-backend has', () => {
    const problems = openProblems().open.map(
      (problem) => `${key(problem.call)}:${problem.call.line} — ${problem.kind}: ${problem.detail}`,
    );
    expect(problems).toEqual([]);
  });

  it('keeps no exception that the code no longer needs', () => {
    expect(openProblems().unusedExceptions).toEqual([]);
  });

  it('leaves no call only partly checked, except the reviewed ones', () => {
    const partly = calls
      .filter((call) => call.unresolved.length > 0)
      .map((call) => `${key(call)} (${call.unresolved.join('; ')})`)
      .filter((entry) => !UNRESOLVED_BASELINE.some((known) => entry.startsWith(known.prefix)));
    expect(partly).toEqual([]);
  });
});

describe('contract checker', () => {
  const call = (overrides: Partial<FoundCall>): FoundCall => ({
    file: 'x.ts',
    line: 1,
    method: 'GET',
    path: '/matches',
    keys: [],
    unresolved: [],
    src: '',
    ...overrides,
  });

  it('accepts a real route with keys of its Query struct', () => {
    expect(checkCall(call({ keys: ['cursor', 'limit'] }), routes)).toBeNull();
  });

  it('rejects a query key the Query struct lacks (the /matches?hideSeeding=… case)', () => {
    const problem = checkCall(call({ keys: ['hideSeeding', 'limit'] }), routes);
    expect(problem?.kind).toBe('unknown query key');
    expect(problem?.detail).toContain('hideSeeding');
  });

  it('rejects a word segment that the backend would parse as an {id} (/matches/count)', () => {
    expect(checkCall(call({ path: '/matches/count' }), routes)?.kind).toBe('literal on id segment');
    expect(checkCall(call({ path: '/ban-sources/options' }), routes)?.kind).toBe(
      'literal on id segment',
    );
    expect(checkCall(call({ path: '/matches/{x}' }), routes)).toBeNull();
  });

  it('rejects an unknown endpoint and a wrong method', () => {
    expect(checkCall(call({ path: '/matches/export' }), routes)?.kind).toBe(
      'literal on id segment',
    );
    expect(checkCall(call({ path: '/nope/there' }), routes)?.kind).toBe('unknown endpoint');
    expect(checkCall(call({ method: 'DELETE', path: '/matches' }), routes)?.kind).toBe(
      'wrong method',
    );
  });
});
