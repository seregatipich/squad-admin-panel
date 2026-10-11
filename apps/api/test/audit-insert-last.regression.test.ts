// regression: seed-reward, role-expirer, clan-priority-expirer and rcon kept
// writing to the database after their audit_log insert, inside the same
// transaction. The audit trigger takes the global
// pg_advisory_xact_lock(hashtextextended('audit_log', 0)) and holds it until
// commit (migration 0135), so every statement after the insert serialises
// every other audit writer of the panel behind it.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const REPO_ROOT = path.resolve(import.meta.dirname, '../../..');

/** A call that appends to `audit_log`. */
const AUDIT_WRITE =
  /\b(?:writeAuditEntry|auditRequestInTransaction|writeRequestAudit|writeSystemAudit\w*|write\w*AuditEntry|appendWorkerAudit\w*|appendAuditEntr(?:y|ies))\s*\(|\.insert\(\s*auditLog\s*\)|INSERT\s+INTO\s+audit_log/;

/** `<x>.transaction(async (tx) => {` or postgres.js `sql.begin(async (tx) => {`. */
const TRANSACTION_CALLBACK = /\.(?:transaction|begin)\(\s*async\s*\(?\s*(\w+)[^)]*\)?\s*=>\s*\{/g;

/**
 * Functions that are not a transaction callback themselves but always run
 * inside their caller's transaction, with `executor` as the transaction handle.
 */
const IN_TRANSACTION_FUNCTIONS = [
  { file: 'apps/workers/rcon/src/persist.ts', name: 'upsertPlayer', executor: 'db' },
  // The per-server Admins.cfg lease transaction (apps/workers/config-sync).
  {
    file: 'apps/workers/config-sync/src/syncer.ts',
    name: 'withAdminsCfgSyncLease',
    executor: 'tx',
  },
];

/** The config-sync lease and the step `delivery.ts` runs inside it before the RCON wait. */
const CONFIG_SYNC_LEASE = {
  file: 'apps/workers/config-sync/src/syncer.ts',
  lease: 'withAdminsCfgSyncLease',
  syncStep: 'syncServerAdminsCfgLocked',
};

interface Region {
  file: string;
  /** Offset of the body's opening brace in the comment-stripped source. */
  start: number;
  body: string;
  executor: string;
}

/** Blanks comments while keeping offsets and line numbers. */
function stripComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, ' '))
    .replace(
      /(^|[^:'"`\\])\/\/[^\n]*/g,
      (c, lead: string) => lead + ' '.repeat(c.length - lead.length),
    );
}

/** Index of the brace closing the one at `open`. */
function closingBrace(source: string, open: number): number {
  let depth = 0;
  for (let i = open; i < source.length; i += 1) {
    if (source[i] === '{') depth += 1;
    else if (source[i] === '}') {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  throw new Error(`unbalanced braces after offset ${open}`);
}

/** The statement starting at `from`: up to the first `;` outside brackets. */
function statementAt(body: string, from: number): string {
  let depth = 0;
  for (let i = from; i < body.length; i += 1) {
    const ch = body[i] as string;
    if ('({['.includes(ch)) depth += 1;
    else if (')}]'.includes(ch)) {
      if (depth === 0) return body.slice(from, i);
      depth -= 1;
    } else if (ch === ';' && depth === 0) return body.slice(from, i);
  }
  return body.slice(from);
}

function regionsOf(file: string, source: string): Region[] {
  const regions: Region[] = [];
  for (const match of source.matchAll(TRANSACTION_CALLBACK)) {
    const open = (match.index ?? 0) + match[0].length - 1;
    regions.push({
      file,
      start: open,
      body: source.slice(open, closingBrace(source, open) + 1),
      executor: match[1] as string,
    });
  }
  for (const fn of IN_TRANSACTION_FUNCTIONS) {
    if (fn.file !== file) continue;
    regions.push({ file, ...functionBody(file, source, fn.name), executor: fn.executor });
  }
  return regions;
}

/**
 * The body of the named function declaration. Its parameter list must not
 * contain a `{` (destructuring, object types) before the body's brace.
 */
function functionBody(file: string, source: string, name: string) {
  const declaration = new RegExp(`function ${name}(?:<[^>(]*>)?\\(`).exec(source);
  if (!declaration) throw new Error(`${file}: function ${name} not found`);
  const open = source.indexOf('{', source.indexOf(')', declaration.index));
  return { start: open, body: source.slice(open, closingBrace(source, open) + 1) };
}

/** Every `{ ... }` pair of `body`, as [open, close] offsets. */
function bracePairs(body: string): Array<[number, number]> {
  const pairs: Array<[number, number]> = [];
  const stack: number[] = [];
  for (let i = 0; i < body.length; i += 1) {
    if (body[i] === '{') stack.push(i);
    else if (body[i] === '}') pairs.push([stack.pop() as number, i]);
  }
  return pairs;
}

/** The first `return`/`throw`/`continue` at bracket depth 0 in [from, to), else `to`. */
function pathExit(body: string, from: number, to: number): { at: number; exits: boolean } {
  let depth = 0;
  for (let i = from; i < to; i += 1) {
    const ch = body[i] as string;
    if ('({['.includes(ch)) depth += 1;
    else if (')}]'.includes(ch)) depth -= 1;
    else if (
      depth === 0 &&
      !/[\w$.]/.test(body[i - 1] ?? '') &&
      /^(?:return|throw|continue)\b/.test(body.slice(i, i + 9)) &&
      // A brace-less `if (x) return;` / `else return;` exits only conditionally.
      !/(?:\)|\belse)\s*$/.test(body.slice(from, i))
    ) {
      return { at: i, exits: true };
    }
  }
  return { at: to, exits: false };
}

/**
 * Database statements (awaits that use the transaction handle) that can run
 * after an audit insert of the region. From each audit insert the scan
 * follows the rest of its block, then the enclosing blocks, and stops at a
 * `return`/`throw`/`continue` on that path; a loop body holding an audit
 * insert is scanned whole, since the next iteration runs after it. Further
 * audit inserts are allowed: the lock is already held.
 */
function statementsAfterAudit(region: Region, source: string): string[] {
  const usesExecutor = new RegExp(`\\b${region.executor}\\b`);
  const awaits = [...region.body.matchAll(/\bawait\b/g)].map((m) => {
    const offset = m.index ?? 0;
    const text = statementAt(region.body, offset);
    return { offset, text, audit: AUDIT_WRITE.test(text), db: usesExecutor.test(text) };
  });
  const audits = awaits.filter((a) => a.audit);
  if (audits.length === 0) return [];

  const pairs = bracePairs(region.body);
  const spans: Array<[number, number]> = [];
  for (const audit of audits) {
    let cursor = audit.offset + audit.text.length;
    const enclosing = pairs
      .filter(([open, close]) => open < audit.offset && audit.offset < close)
      .sort((a, b) => b[0] - a[0]);
    for (const [, close] of enclosing) {
      const exit = pathExit(region.body, cursor, close);
      spans.push([cursor, exit.at]);
      if (exit.exits) break;
      cursor = close + 1;
    }
  }
  for (const loop of region.body.matchAll(/\b(?:for|while)\s*\(/g)) {
    let depth = 0;
    let i = (loop.index ?? 0) + loop[0].length - 1;
    for (; i < region.body.length; i += 1) {
      if (region.body[i] === '(') depth += 1;
      else if (region.body[i] === ')' && --depth === 0) break;
    }
    const open = region.body.indexOf('{', i);
    if (open < 0 || region.body.slice(i + 1, open).trim() !== '') continue;
    const close = closingBrace(region.body, open);
    if (audits.some((a) => a.offset > open && a.offset < close)) spans.push([open, close]);
  }

  return awaits
    .filter(
      (a) => !a.audit && a.db && spans.some(([from, to]) => a.offset >= from && a.offset < to),
    )
    .map((a) => {
      const line = source.slice(0, region.start + a.offset).split('\n').length;
      return `${region.file}:${line}: ${a.text.split('\n')[0]?.trim()}`;
    });
}

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    if (name === 'node_modules' || name === 'dist') return [];
    const absolute = path.join(dir, name);
    if (statSync(absolute).isDirectory()) return sourceFiles(absolute);
    return absolute.endsWith('.ts') && !absolute.endsWith('.test.ts') ? [absolute] : [];
  });
}

function productionSourceRoots(): string[] {
  const roots = [path.join(REPO_ROOT, 'apps/api/src')];
  for (const parent of ['apps/workers', 'packages']) {
    for (const name of readdirSync(path.join(REPO_ROOT, parent))) {
      const src = path.join(REPO_ROOT, parent, name, 'src');
      if (statSync(path.join(REPO_ROOT, parent, name)).isDirectory()) {
        try {
          if (statSync(src).isDirectory()) roots.push(src);
        } catch {
          // A package without src/ (e.g. the shared test helpers).
        }
      }
    }
  }
  return roots;
}

function scan(file: string, raw: string): { regions: Region[]; offenders: string[] } {
  const source = stripComments(raw);
  const regions = regionsOf(file, source);
  return { regions, offenders: regions.flatMap((r) => statementsAfterAudit(r, source)) };
}

describe('audit insert is the last statement of its transaction', () => {
  it('detects statements after the audit insert, also across loop iterations', () => {
    const after = `await db.transaction(async (tx) => {
      await tx.update(players).set({ a: 1 });
      await writeAuditEntry(tx, entry);
      await enqueueAdminsCfgSyncForAllServers(tx, event);
    });`;
    expect(scan('after.ts', after).offenders).toEqual([
      'after.ts:4: await enqueueAdminsCfgSyncForAllServers(tx, event)',
    ]);

    const conditionalReturn = `await db.transaction(async (tx) => {
      if (created) {
        await writeAuditEntry(tx, created);
        if (skip) return;
      }
      await tx.update(players).set({ a: 1 });
    });`;
    expect(scan('cond.ts', conditionalReturn).offenders).toEqual([
      'cond.ts:6: await tx.update(players).set({ a: 1 })',
    ]);

    const loop = `await db.transaction(async (tx) => {
      for (const p of list) {
        await tx.update(players).set({ a: 1 });
        await tx.insert(auditLog).values(row);
      }
    });`;
    expect(scan('loop.ts', loop).offenders).toEqual([
      'loop.ts:3: await tx.update(players).set({ a: 1 })',
    ]);

    const fine = `await db.transaction(async (tx) => {
      if (created) {
        await writeAuditEntry(tx, created);
        return;
      }
      await tx.update(players).set({ a: 1 });
      for (const r of rows) await writeAuditEntry(tx, r); // await tx.update(x)
      await auditRequestInTransaction(tx, req, reply);
      await rm(path);
      return rows;
    });`;
    expect(scan('fine.ts', fine)).toMatchObject({ offenders: [] });
  });

  it('holds for every transaction that writes audit_log in production code', () => {
    const scanned = productionSourceRoots()
      .flatMap(sourceFiles)
      .map((file) => scan(path.relative(REPO_ROOT, file), readFileSync(file, 'utf8')));
    const auditingRegions = scanned
      .flatMap((s) => s.regions)
      .filter((r) => AUDIT_WRITE.test(r.body));
    // Guards the scanner itself: it must keep finding the known in-transaction
    // audit writers (routes, seed-reward, role-expirer, rcon, log-ingest, ...).
    expect(auditingRegions.length).toBeGreaterThanOrEqual(25);
    expect(auditingRegions.map((r) => r.file)).toEqual(
      expect.arrayContaining([
        'apps/workers/seed-reward/src/tick.ts',
        'apps/workers/role-expirer/src/tick.ts',
        'apps/workers/clan-priority-expirer/src/tick.ts',
        'apps/workers/rcon/src/persist.ts',
        'apps/api/src/routes/report-actions.ts',
        CONFIG_SYNC_LEASE.file,
      ]),
    );

    const offenders = scanned.flatMap((s) => s.offenders);
    if (offenders.length > 0) {
      throw new Error(
        'Statements run after the audit_log insert inside the same transaction:\n' +
          offenders.join('\n') +
          '\n\nThe audit trigger holds a global advisory lock until commit; move these ' +
          'statements before the audit insert (see docs/components/db/data-model.md#audit_log).',
      );
    }
  });

  // regression: config-sync appended `admins_cfg.synced` inside the sync step,
  // after which delivery.ts waited seconds for the RCON reload confirmation
  // and updated the outbox row in the same lease transaction. The scan above
  // cannot follow that call across functions, so pin the structure instead.
  it('config-sync appends its audit rows after the lease work, never inside the sync step', () => {
    const { file, lease, syncStep } = CONFIG_SYNC_LEASE;
    const source = stripComments(readFileSync(path.join(REPO_ROOT, file), 'utf8'));

    expect(AUDIT_WRITE.test(functionBody(file, source, syncStep).body)).toBe(false);
    const leaseBody = functionBody(file, source, lease).body;
    const workAt = leaseBody.search(/\bawait\s+work\(/);
    expect(workAt).toBeGreaterThanOrEqual(0);
    expect(leaseBody.search(AUDIT_WRITE)).toBeGreaterThan(workAt);
  });
});
