import { createHash } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';
import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import { v7 as uuidv7 } from 'uuid';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  appendConfigVersion,
  configFileLockName,
  withConfigFileLock,
} from '../src/config-versions.js';
import * as schema from '../src/schema/index.js';
import { configVersions, servers } from '../src/schema/index.js';
import { describeIfDb } from './helpers/describe-if.js';

const SERVER_ID = '019f7800-0000-7000-8000-000000000001';

// The lock key is shared by the API's config editor and the scheduler's rotation-profile apply.
describe('config file lock key', () => {
  it('derives the lock name from the server id and the file name', () => {
    expect(configFileLockName(SERVER_ID, 'LayerRotation.cfg')).toBe(
      `config-write:${SERVER_ID}:LayerRotation.cfg`,
    );
    expect(configFileLockName(SERVER_ID, 'Rcon.cfg')).not.toBe(
      configFileLockName(SERVER_ID, 'LayerRotation.cfg'),
    );
  });

  it('takes the transaction-scoped advisory lock on hashtextextended of that name', async () => {
    const executed: ReturnType<PgDialect['sqlToQuery']>[] = [];
    const tx = {
      execute: async (query: Parameters<PgDialect['sqlToQuery']>[0]) => {
        executed.push(new PgDialect().sqlToQuery(query));
      },
    };
    const db = { transaction: async (work: (tx: unknown) => Promise<unknown>) => work(tx) };

    await withConfigFileLock(db as never, SERVER_ID, 'LayerRotation.cfg', async () => 'done');

    expect(executed).toMatchObject([
      {
        sql: 'SELECT pg_advisory_xact_lock(hashtextextended($1, 0))',
        params: [`config-write:${SERVER_ID}:LayerRotation.cfg`],
      },
    ]);
  });
});

const DATABASE_URL = process.env.DATABASE_URL;

let pgsql: ReturnType<typeof postgres>;
let db: ReturnType<typeof drizzle<typeof schema>>;

beforeAll(() => {
  if (!DATABASE_URL) return;
  pgsql = postgres(DATABASE_URL, { max: 5 });
  db = drizzle(pgsql, { schema });
});

afterAll(async () => {
  if (pgsql) await pgsql.end({ timeout: 5 });
});

async function insertServer(): Promise<string> {
  const id = uuidv7();
  await db.insert(servers).values({
    id,
    displayName: 'Config versions test',
    slug: `config-versions-${id}`,
    status: 'pending',
  });
  return id;
}

const digest = (content: string) => createHash('sha256').update(content).digest();

describeIfDb('withConfigFileLock', () => {
  it('holds the lock the pre-extraction key expression takes, and releases it on commit', async () => {
    const serverId = uuidv7();
    let seenWhileHeld: boolean | undefined;
    await withConfigFileLock(db, serverId, 'LayerRotation.cfg', async () => {
      const probe = await pgsql.begin(async (conn) => {
        const rows = await conn<{ locked: boolean }[]>`
          SELECT pg_try_advisory_xact_lock(
            hashtextextended('config-write:' || ${serverId}::text || ':' || ${'LayerRotation.cfg'}::text, 0)
          ) AS locked`;
        return rows[0]?.locked;
      });
      seenWhileHeld = probe;
    });
    expect(seenWhileHeld).toBe(false);

    const afterRelease = await pgsql.begin(async (conn) => {
      const rows = await conn<{ locked: boolean }[]>`
        SELECT pg_try_advisory_xact_lock(
          hashtextextended('config-write:' || ${serverId}::text || ':' || ${'LayerRotation.cfg'}::text, 0)
        ) AS locked`;
      return rows[0]?.locked;
    });
    expect(afterRelease).toBe(true);
  });

  it('does not block a different file of the same server', async () => {
    const serverId = uuidv7();
    let otherFileFree: boolean | undefined;
    await withConfigFileLock(db, serverId, 'LayerRotation.cfg', async () => {
      otherFileFree = await pgsql.begin(async (conn) => {
        const rows = await conn<{ locked: boolean }[]>`
          SELECT pg_try_advisory_xact_lock(
            hashtextextended('config-write:' || ${serverId}::text || ':' || ${'Rcon.cfg'}::text, 0)
          ) AS locked`;
        return rows[0]?.locked;
      });
    });
    expect(otherFileFree).toBe(true);
  });
});

describeIfDb('appendConfigVersion', () => {
  const input = (serverId: string, content: string) => ({
    serverId,
    name: 'LayerRotation.cfg' as const,
    content,
    sha256: digest(content),
    authorPlayerId: null,
    authorLabel: 'rotation-scheduler',
    authorIp: null,
    message: 'test',
  });

  it('inserts the first version without a parent and links the next to it', async () => {
    const serverId = await insertServer();
    const first = await appendConfigVersion(db, input(serverId, 'A\r\n'));
    expect(first).toMatchObject({ unchanged: false, previousSha256: null });

    const second = await appendConfigVersion(db, input(serverId, 'B\r\n'));
    expect(second).toMatchObject({ unchanged: false });
    if (first.unchanged || second.unchanged) throw new Error('both appends must insert');
    expect(second.previousSha256?.equals(digest('A\r\n'))).toBe(true);

    const rows = await db
      .select()
      .from(configVersions)
      .where(eq(configVersions.serverId, serverId));
    const byId = new Map(rows.map((row) => [row.id, row]));
    expect(byId.get(second.versionId)?.parentVersionId).toBe(first.versionId);
    expect(byId.get(first.versionId)).toMatchObject({
      authorLabel: 'rotation-scheduler',
      authorPlayerId: null,
      filename: 'LayerRotation.cfg',
    });
  });

  it('orders versions appended in one transaction, so the later one is the tip', async () => {
    const serverId = await insertServer();

    await db.transaction(async (tx) => {
      await appendConfigVersion(tx, input(serverId, 'snapshot\r\n'));
      await appendConfigVersion(tx, input(serverId, 'write\r\n'));
    });

    const rows = await db
      .select({
        createdAt: sql<string>`${configVersions.createdAt}::text`,
        content: configVersions.content,
      })
      .from(configVersions)
      .where(eq(configVersions.serverId, serverId));
    const snapshot = rows.find((row) => row.content === 'snapshot\r\n');
    const write = rows.find((row) => row.content === 'write\r\n');
    // Compared as text: the timestamps differ by microseconds, below what a JS Date keeps.
    expect(write!.createdAt > snapshot!.createdAt).toBe(true);

    const third = await appendConfigVersion(db, input(serverId, 'next\r\n'));
    if (third.unchanged) throw new Error('expected an insert');
    expect(third.previousSha256?.equals(digest('write\r\n'))).toBe(true);
  });

  it('adds no row when the content equals the current tip', async () => {
    const serverId = await insertServer();
    await appendConfigVersion(db, input(serverId, 'same\r\n'));

    const again = await appendConfigVersion(db, input(serverId, 'same\r\n'));
    expect(again.unchanged).toBe(true);
    if (!again.unchanged) throw new Error('expected unchanged');
    expect(again.previousSha256.equals(digest('same\r\n'))).toBe(true);

    const [{ count } = { count: '0' }] = await db
      .select({ count: sql<string>`count(*)` })
      .from(configVersions)
      .where(eq(configVersions.serverId, serverId));
    expect(Number(count)).toBe(1);
  });
});
