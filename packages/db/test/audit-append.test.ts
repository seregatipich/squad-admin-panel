import { createHash } from 'node:crypto';
import { asc, eq, inArray } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import { v7 as uuidv7 } from 'uuid';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { appendAuditEntries, appendAuditEntry } from '../src/audit-append.js';
import * as schema from '../src/schema/index.js';
import { auditLog, players } from '../src/schema/index.js';
import { describeIfDb } from './helpers/describe-if.js';

const DATABASE_URL = process.env.DATABASE_URL;

let sql: ReturnType<typeof postgres>;
let db: ReturnType<typeof drizzle<typeof schema>>;

beforeAll(() => {
  if (!DATABASE_URL) return;
  sql = postgres(DATABASE_URL, { max: 2, onnotice: () => undefined });
  db = drizzle(sql, { schema });
});

afterAll(async () => {
  await sql?.end({ timeout: 5 });
});

/** Independent re-implementation of the v2 canonical form (length-prefixed fields). */
function v2Field(value: string | null): string {
  return value === null ? '|-' : `|${Buffer.byteLength(value, 'utf-8')}:${value}`;
}

interface ChainRow extends Record<string, string | null> {
  id: string;
  created_at_utc: string;
  actor_kind: string;
  actor_player_id: string | null;
  actor_token_id: string | null;
  actor_system_label: string | null;
  actor_ip: string | null;
  action_type: string;
  target_type: string | null;
  target_id: string | null;
  before_text: string | null;
  after_text: string | null;
  context_text: string;
  status_text: string | null;
  duration_text: string | null;
  prev_hex: string | null;
  row_hex: string;
}

/** The rows of one test, read the way the chain verifiers read them (every value rendered by Postgres). */
async function readChain(targetId: string): Promise<ChainRow[]> {
  return sql<ChainRow[]>`
    SELECT id::text AS id,
      to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at_utc,
      actor_kind, actor_player_id::text AS actor_player_id,
      actor_token_id::text AS actor_token_id, actor_system_label,
      actor_ip::text AS actor_ip, action_type, target_type, target_id,
      before_snapshot::text AS before_text, after_snapshot::text AS after_text,
      context::text AS context_text, status_code::text AS status_text,
      duration_ms::text AS duration_text,
      encode(prev_hash, 'hex') AS prev_hex, encode(row_hash, 'hex') AS row_hex
    FROM audit_log WHERE target_id = ${targetId} ORDER BY audit_log.id`;
  // Qualified: a bare `id` sorts by the `id::text` output column, so '10' would come before '9'.
}

/** Recomputes a v2 row hash from its own columns and the previous row's hash. */
function expectedHash(row: ChainRow): string {
  const canonical = [
    'v2',
    v2Field(row.id),
    v2Field(row.created_at_utc),
    v2Field(row.actor_kind),
    v2Field(row.actor_player_id),
    v2Field(row.actor_token_id),
    v2Field(row.actor_system_label),
    v2Field(row.actor_ip),
    v2Field(row.action_type),
    v2Field(row.target_type),
    v2Field(row.target_id),
    v2Field(row.before_text),
    v2Field(row.after_text),
    v2Field(row.context_text),
    v2Field(row.status_text),
    v2Field(row.duration_text),
  ].join('');
  const prev = row.prev_hex ? Buffer.from(row.prev_hex, 'hex') : Buffer.alloc(0);
  return createHash('sha256')
    .update(Buffer.concat([prev, Buffer.from(canonical, 'utf-8')]))
    .digest('hex');
}

describeIfDb('appendAuditEntry', () => {
  it('reads the chain in id order across a decimal digit boundary (9 and 10)', async () => {
    // Moves the shared sequence forward only: the next two ids are 10^n - 1 and 10^n.
    await sql`
      SELECT setval(pg_get_serial_sequence('audit_log', 'id'),
        power(10, length((last_value + 2)::text))::bigint - 2)
      FROM audit_log_id_seq`;
    const targetId = `audit-append-${uuidv7()}`;
    await appendAuditEntry(db, {
      actor: { kind: 'system', label: 'first' },
      actionType: 'test.order',
      targetId,
    });
    await appendAuditEntry(db, {
      actor: { kind: 'system', label: 'second' },
      actionType: 'test.order',
      targetId,
    });

    const rows = await readChain(targetId);
    expect(rows.map((row) => row.actor_system_label)).toEqual(['first', 'second']);
    expect(rows[1]?.id.length).toBe((rows[0]?.id.length ?? 0) + 1);
  });

  it('writes a system row the trigger hashes into the chain', async () => {
    const targetId = `audit-append-${uuidv7()}`;

    await appendAuditEntry(db, {
      actor: { kind: 'system', label: 'audit-append-test' },
      actorIp: '10.1.2.3',
      actionType: 'test.append',
      targetType: 'thing',
      targetId,
      before: { a: 1 },
      after: { a: 2 },
      context: { note: 'ü' },
      statusCode: 200,
      durationMs: 7,
    });
    await appendAuditEntry(db, {
      actor: { kind: 'system', label: 'audit-append-test' },
      actionType: 'test.append',
      targetId,
    });

    const [first, second] = await readChain(targetId);
    if (!first || !second) throw new Error('expected two rows');
    expect(first).toMatchObject({
      actor_kind: 'system',
      actor_player_id: null,
      actor_token_id: null,
      actor_system_label: 'audit-append-test',
      actor_ip: '10.1.2.3/32',
      before_text: '{"a": 1}',
      after_text: '{"a": 2}',
      status_text: '200',
      duration_text: '7',
    });
    expect(second).toMatchObject({
      actor_ip: null,
      target_type: null,
      before_text: null,
      after_text: null,
      context_text: '{}',
      status_text: null,
      duration_text: null,
    });
    expect(first.row_hex).toBe(expectedHash(first));
    expect(second.prev_hex).toBe(first.row_hex);
    expect(second.row_hex).toBe(expectedHash(second));
  });

  it('attributes a steam actor to its player and token columns', async () => {
    const targetId = `audit-append-${uuidv7()}`;
    const playerId = uuidv7();
    await db.insert(players).values({
      id: playerId,
      steamId64: BigInt(`7656119${Date.now()}`.slice(0, 17)),
      canonicalName: 'audit-append',
      canonicalNameNormalized: 'audit-append',
    });

    await appendAuditEntry(db, {
      actor: { kind: 'steam', playerId },
      actionType: 'test.steam',
      targetId,
    });

    const [row] = await db.select().from(auditLog).where(eq(auditLog.targetId, targetId));
    expect(row).toMatchObject({
      actorKind: 'steam',
      actorPlayerId: playerId,
      actorTokenId: null,
      actorSystemLabel: null,
    });
  });

  it('rolls the row back with the transaction that wrote it', async () => {
    const targetId = `audit-append-${uuidv7()}`;
    const rollback = new Error('rollback');

    await expect(
      db.transaction(async (tx) => {
        await appendAuditEntry(tx, {
          actor: { kind: 'system', label: 'audit-append-test' },
          actionType: 'test.rollback',
          targetId,
        });
        throw rollback;
      }),
    ).rejects.toBe(rollback);

    expect(await db.select().from(auditLog).where(eq(auditLog.targetId, targetId))).toEqual([]);
  });
});

describeIfDb('appendAuditEntries', () => {
  it('appends every entry in order as one verifiable run of the chain', async () => {
    const targetIds = [1, 2, 3].map(() => `audit-append-${uuidv7()}`);

    await db.transaction(async (tx) => {
      await appendAuditEntries(
        tx,
        targetIds.map((targetId, index) => ({
          actor: { kind: 'system' as const, label: 'audit-append-test' },
          actionType: 'test.batch',
          targetId,
          context: { index },
        })),
      );
    });

    const rows = await db
      .select()
      .from(auditLog)
      .where(inArray(auditLog.targetId, targetIds))
      .orderBy(asc(auditLog.id));
    expect(rows.map((row) => row.targetId)).toEqual(targetIds);
    const hashes = rows.map((row) => row.rowHash.toString('hex'));
    expect(rows[1]?.prevHash?.toString('hex')).toBe(hashes[0]);
    expect(rows[2]?.prevHash?.toString('hex')).toBe(hashes[1]);
    for (const row of rows) expect(row.hashVersion).toBe(2);
  });

  it('does nothing for an empty list', async () => {
    await expect(appendAuditEntries(db, [])).resolves.toBeUndefined();
  });
});
