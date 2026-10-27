import { randomUUID } from 'node:crypto';
import postgres from 'postgres';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { describeIfDb } from './helpers/describe-if.js';

/** Migration 0170 (#185): the RCON command journal is a daily-partitioned, append-only table. */
const DATABASE_URL = process.env.DATABASE_URL;

let sql: postgres.Sql;

beforeAll(() => {
  if (!DATABASE_URL) return;
  sql = postgres(DATABASE_URL, { max: 2, onnotice: () => undefined });
});

afterAll(async () => {
  await sql?.end({ timeout: 5 });
});

async function insertRow(
  overrides: { id?: string; ts?: string; phase?: string } = {},
): Promise<string> {
  const id = overrides.id ?? randomUUID();
  await sql`
    INSERT INTO rcon_command_journal (id, ts, server_id, request_id, source, phase, verb)
    VALUES (${id}, ${overrides.ts ?? new Date().toISOString()}, ${randomUUID()}, ${randomUUID()},
            'worker:test', ${overrides.phase ?? 'sent'}, 'AdminBroadcast')`;
  return id;
}

describeIfDb('migration 0170 rcon_command_journal', () => {
  it('is partitioned by day and has partitions for today and the days ahead', async () => {
    const rows = await sql<{ relname: string }[]>`
      SELECT c.relname
      FROM pg_inherits i
      JOIN pg_class c ON c.oid = i.inhrelid
      JOIN pg_class p ON p.oid = i.inhparent
      WHERE p.relname = 'rcon_command_journal'`;
    const today = new Date().toISOString().slice(0, 10).replace(/-/g, '');
    const names = rows.map((row) => row.relname);

    expect(names).toContain(`rcon_command_journal_${today}`);
    expect(names.length).toBeGreaterThanOrEqual(25);
  });

  it('accepts a row and refuses an UPDATE of it', async () => {
    const id = await insertRow();

    await expect(
      sql`UPDATE rcon_command_journal SET reason = 'edited' WHERE id = ${id}`,
    ).rejects.toThrow(/append-only/);
  });

  it('refuses a DELETE of a row', async () => {
    const id = await insertRow();

    await expect(sql`DELETE FROM rcon_command_journal WHERE id = ${id}`).rejects.toThrow(
      /append-only/,
    );
  });

  it('refuses a phase the journal does not define', async () => {
    await expect(insertRow({ phase: 'applied' })).rejects.toThrow(/rcon_command_journal_phase_chk/);
  });

  it('rejects a row whose day has no partition instead of dropping it silently', async () => {
    await expect(insertRow({ ts: '2001-01-01T00:00:00Z' })).rejects.toThrow(/partition/);
  });

  it('lets retention drop a partition although the rows are append-only', async () => {
    const day = new Date(Date.now() + 40 * 86_400_000);
    const next = new Date(day.getTime() + 86_400_000);
    const iso = (date: Date) => `${date.toISOString().slice(0, 10)}T00:00:00Z`;
    const partition = `rcon_command_journal_test_${randomUUID().replace(/-/g, '').slice(0, 8)}`;
    await sql.unsafe(
      `CREATE TABLE ${partition} PARTITION OF rcon_command_journal FOR VALUES FROM ('${iso(day)}') TO ('${iso(next)}')`,
    );
    await insertRow({ ts: `${iso(day).slice(0, 10)}T12:00:00Z` });

    await sql.unsafe(`DROP TABLE ${partition}`);

    const left = await sql`SELECT 1 FROM pg_class WHERE relname = ${partition}`;
    expect(left).toHaveLength(0);
  });
});
