import { readFileSync } from 'node:fs';
import path from 'node:path';
import { combatEvents, createDatabaseClient, matches, servers } from '@squad/db';
import { eq } from 'drizzle-orm';
import postgres from 'postgres';
import { v7 as uuidv7 } from 'uuid';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { describeIfDb } from '../../../../packages/db/test/helpers/describe-if.js';

/**
 * Rehearses the combat-event half of step B of docs/operations/log-ingest-data-repair.md (#186) by
 * running the SQL block of the document itself against synthetic rows, so the operator plan cannot
 * drift from what it was tested with.
 */

const DATABASE_URL = process.env.DATABASE_URL;
const DOC = path.resolve(
  import.meta.dirname,
  '../../../../docs/operations/log-ingest-data-repair.md',
);
const db = createDatabaseClient(DATABASE_URL ?? 'postgres://unused/unused');
const SERVER_ID = uuidv7();

/** The first `sql` block of step B that detaches events, with its closing `ROLLBACK` made a `COMMIT`. */
function detachBlock(): string {
  const doc = readFileSync(DOC, 'utf8');
  const stepB = doc.slice(doc.indexOf('## B. '), doc.indexOf('## C. '));
  const block = [...stepB.matchAll(/```sql\n([\s\S]*?)```/g)]
    .map((match) => match[1] ?? '')
    .find((candidate) => candidate.includes('UPDATE combat_events'));
  if (!block) throw new Error('step B has no combat_events block');
  return block.replace(/ROLLBACK;[^\n]*/, 'COMMIT;');
}

beforeAll(async () => {
  await db.insert(servers).values({
    id: SERVER_ID,
    displayName: 'Repair Step B Server',
    slug: `repair-step-b-${SERVER_ID}`,
  });
});

afterAll(async () => {
  await db.delete(combatEvents).where(eq(combatEvents.serverId, SERVER_ID));
  await db.delete(matches).where(eq(matches.serverId, SERVER_ID));
  await db.delete(servers).where(eq(servers.id, SERVER_ID));
  await db.$client.end();
});

describeIfDb('step B of the log-ingest data repair', () => {
  it('detaches the events past a round end, keeps the events inside it and changes nothing on a second run', async () => {
    const closed = uuidv7();
    const open = uuidv7();
    await db.insert(matches).values([
      {
        id: closed,
        serverId: SERVER_ID,
        startedAt: new Date('2026-09-08T17:00:00Z'),
        endedAt: new Date('2026-09-08T18:00:00Z'),
        endReason: 'ended',
        durationSeconds: 3600,
      },
      { id: open, serverId: SERVER_ID, startedAt: new Date('2026-09-08T19:00:00Z') },
    ]);
    const at = (iso: string, matchUuid: string) => ({
      eventType: 'damage',
      serverId: SERVER_ID,
      matchUuid,
      occurredAt: new Date(iso),
    });
    await db
      .insert(combatEvents)
      .values([
        at('2026-09-08T17:30:00Z', closed),
        at('2026-09-08T18:00:00Z', closed),
        at('2026-09-08T18:30:00Z', closed),
        at('2026-09-08T18:45:00Z', closed),
        at('2026-09-08T19:30:00Z', open),
      ]);

    const sql = postgres(DATABASE_URL ?? '', { max: 1, onnotice: () => undefined });
    try {
      await sql.unsafe(detachBlock());
      const after = await sql<{ occurred_at: Date; match_uuid: string | null }[]>`
        SELECT occurred_at, match_uuid FROM combat_events
         WHERE server_id = ${SERVER_ID} ORDER BY occurred_at`;
      expect(after.map((row) => row.match_uuid)).toEqual([closed, closed, null, null, open]);

      await sql.unsafe(detachBlock());
      const again = await sql`
        SELECT occurred_at, match_uuid FROM combat_events
         WHERE server_id = ${SERVER_ID} ORDER BY occurred_at`;
      expect(again).toEqual(after);
    } finally {
      await sql.end({ timeout: 5 });
    }
  });
});
