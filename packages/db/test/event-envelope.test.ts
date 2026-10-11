import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import { v7 as uuidv7 } from 'uuid';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { type EventEnvelopeRecord, insertEventEnvelope } from '../src/event-envelope.js';
import * as schema from '../src/schema/index.js';
import { events } from '../src/schema/index.js';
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

function envelope(overrides: Partial<EventEnvelopeRecord> = {}): EventEnvelopeRecord {
  return {
    event_id: uuidv7(),
    server_id: null,
    ts: '2026-10-11T12:00:00.000Z',
    type: 'bansync.completed',
    version: 1,
    actor: { kind: 'system', id: 'ban-sync' },
    correlation_id: null,
    payload: { added: 2 },
    ...overrides,
  };
}

describeIfDb('insertEventEnvelope', () => {
  it('maps every envelope field onto its events column', async () => {
    const correlationId = uuidv7();
    const stored = envelope({ correlation_id: correlationId, version: 3 });

    expect(await insertEventEnvelope(db, stored)).toBe(true);

    const [row] = await db.select().from(events).where(eq(events.eventId, stored.event_id));
    expect(row).toEqual({
      eventId: stored.event_id,
      serverId: null,
      occurredAt: new Date('2026-10-11T12:00:00.000Z'),
      kind: 'bansync.completed',
      version: 3,
      actorKind: 'system',
      actorId: 'ban-sync',
      correlationId,
      payload: { added: 2 },
    });
  });

  it('stores an envelope without an actor with null actor columns', async () => {
    const stored = envelope({ actor: null });

    await insertEventEnvelope(db, stored);

    const [row] = await db.select().from(events).where(eq(events.eventId, stored.event_id));
    expect(row).toMatchObject({ actorKind: null, actorId: null });
  });

  it('reports false and keeps the first row when the same envelope is stored again', async () => {
    const stored = envelope();
    await insertEventEnvelope(db, stored);

    const replay = await insertEventEnvelope(db, { ...stored, payload: { added: 99 } });

    expect(replay).toBe(false);
    const rows = await db.select().from(events).where(eq(events.eventId, stored.event_id));
    expect(rows).toHaveLength(1);
    expect(rows[0]?.payload).toEqual({ added: 2 });
  });

  it('rolls back with the surrounding transaction', async () => {
    const stored = envelope();
    const rollback = new Error('rollback');

    await expect(
      db.transaction(async (tx) => {
        await insertEventEnvelope(tx, stored);
        throw rollback;
      }),
    ).rejects.toBe(rollback);

    expect(await db.select().from(events).where(eq(events.eventId, stored.event_id))).toEqual([]);
  });
});
