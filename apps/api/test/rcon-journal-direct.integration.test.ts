import { randomUUID } from 'node:crypto';
import { type AddressInfo, createServer, type Socket } from 'node:net';
import type { DatabaseClient } from '@squad/db';
import * as schema from '@squad/db/schema';
import { rconCommandJournal } from '@squad/db/schema';
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { describeIfDb } from '../../../packages/db/test/helpers/describe-if.js';
import { directRconJournal } from '../src/lib/rcon-journal.js';
import { rconSendOnce } from '../src/lib/rcon-send.js';

/**
 * The API's direct RCON connection writes its journal rows straight into `rcon_command_journal`
 * (#185): a real database, a real TCP server standing in for the game.
 */
const DATABASE_URL = process.env.DATABASE_URL;
const PASSWORD = 'direct-canary-password';

let sql: postgres.Sql;
let db: DatabaseClient;

beforeAll(() => {
  if (!DATABASE_URL) return;
  sql = postgres(DATABASE_URL, { max: 1, onnotice: () => undefined });
  db = drizzle(sql, { schema }) as unknown as DatabaseClient;
});

afterAll(async () => {
  await sql?.end({ timeout: 5 });
});

function packet(id: number, type: number, body: string): Buffer {
  const payload = Buffer.from(body, 'utf-8');
  const buf = Buffer.alloc(4 + 4 + payload.byteLength + 2);
  buf.writeInt32LE(id, 0);
  buf.writeInt32LE(type, 4);
  payload.copy(buf, 8);
  const header = Buffer.alloc(4);
  header.writeInt32LE(buf.byteLength, 0);
  return Buffer.concat([header, buf]);
}

describeIfDb('directRconJournal', () => {
  it('stores the sent and replied rows of a direct command with its source and no password', async () => {
    const serverId = randomUUID();
    const received: string[] = [];
    const game = createServer((sock: Socket) => {
      sock.on('error', () => undefined);
      sock.on('data', (chunk: Buffer) => {
        const id = chunk.readInt32LE(4);
        const type = chunk.readInt32LE(8);
        if (type === 3) {
          sock.write(packet(id, 0, ''));
          sock.write(packet(id, 2, ''));
        } else if (type === 2) {
          const body = chunk.subarray(12, 4 + chunk.readInt32LE(0) - 2).toString('utf-8');
          if (body !== '') {
            received.push(body);
            sock.write(packet(id, 0, `ack ${body}`));
            sock.write(packet(id + 1, 0, ''));
          }
        }
      });
    });
    await new Promise<void>((resolve) => game.listen(0, '127.0.0.1', resolve));

    try {
      await rconSendOnce({
        host: '127.0.0.1',
        port: (game.address() as AddressInfo).port,
        password: PASSWORD,
        command: `AdminBroadcast the password is ${PASSWORD}`,
        source: 'api:direct:server.stop.broadcast',
        journal: directRconJournal(db, serverId, PASSWORD),
      });
    } finally {
      await new Promise<void>((resolve) => game.close(() => resolve()));
    }

    await expect
      .poll(
        async () =>
          (
            await db
              .select()
              .from(rconCommandJournal)
              .where(eq(rconCommandJournal.serverId, serverId))
          ).length,
        { timeout: 5_000 },
      )
      .toBe(2);
    const rows = await db
      .select()
      .from(rconCommandJournal)
      .where(eq(rconCommandJournal.serverId, serverId));

    expect(received).toHaveLength(1);
    expect(rows.map((row) => row.phase).sort()).toEqual(['replied', 'sent']);
    for (const row of rows) {
      expect(row).toMatchObject({
        source: 'api:direct:server.stop.broadcast',
        verb: 'AdminBroadcast',
      });
    }
    expect(JSON.stringify(rows)).not.toContain(PASSWORD);
  });

  it('swallows a failed insert instead of failing the command', async () => {
    const broken = {
      insert: () => {
        throw new Error('db down');
      },
    } as unknown as DatabaseClient;

    await expect(
      directRconJournal(
        broken,
        randomUUID(),
        'pw',
      )({
        phase: 'sent',
        command: 'AdminEndMatch',
        requestId: null,
        source: 'x',
        actorPlayerId: null,
      }),
    ).resolves.toBeUndefined();
  });
});
