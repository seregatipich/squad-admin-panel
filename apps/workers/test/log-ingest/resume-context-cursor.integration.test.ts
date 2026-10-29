import { randomUUID } from 'node:crypto';
import { containerLogCursors, createDatabaseClient, serverSettings, servers } from '@squad/db';
import { eq } from 'drizzle-orm';
import { afterAll, beforeEach, expect, it, vi } from 'vitest';
import { describeIfDb } from '../../../../packages/db/test/helpers/describe-if.js';
import {
  saveContainerCursor,
  tailContainerWithCursor,
} from '../../src/log-ingest/container-cursor.js';

/**
 * A stored cursor the resume cannot shift back by its context window: one that does not parse, and
 * one ahead of the clock (the host clock was stepped back). Both are treated as unreadable: the
 * tail dials the last 100 lines without `since`, warns, and deletes the cursor so that new ones can
 * be stored again.
 */
describeIfDb('log-ingest resume from an unusable cursor', () => {
  const db = createDatabaseClient(process.env.DATABASE_URL as string);
  const serverIds: string[] = [];
  const log = { info: vi.fn(), warn: vi.fn(), debug: vi.fn(), error: vi.fn(), fatal: vi.fn() };
  const dials: Array<{ name: string; tail?: number; since?: string }> = [];

  async function createServer(): Promise<string> {
    const id = randomUUID();
    serverIds.push(id);
    await db
      .insert(servers)
      .values({ id, displayName: `cursor ${id}`, slug: `cursor-${id}`, status: 'running' });
    await db.insert(serverSettings).values({
      serverId: id,
      installPath: `/srv/${id}`,
      gamePort: 7787,
      queryPort: 27165,
      beaconPort: 15000,
      rconPort: 21114,
    });
    return id;
  }

  /** Starts a tail over a fake bridge whose follow records its dial and then stays open. */
  function startTail(serverId: string): () => void {
    return tailContainerWithCursor(
      {
        db,
        log: log as never,
        diag: { emit: vi.fn().mockResolvedValue(undefined) } as never,
        openBridge: () =>
          ({
            containerLogsFollow: async (params: (typeof dials)[number]) => {
              dials.push(params);
              await new Promise(() => undefined);
            },
            close: async () => undefined,
          }) as never,
        inspect: async () => ({ id: 'id-1' }),
        track: (work) => work,
      },
      { serverId, onLine: vi.fn(), onDead: vi.fn() },
    );
  }

  const storedCursor = async (serverId: string) =>
    (
      await db.select().from(containerLogCursors).where(eq(containerLogCursors.serverId, serverId))
    )[0];

  beforeEach(() => {
    dials.length = 0;
    log.warn.mockClear();
  });

  afterAll(async () => {
    for (const id of serverIds) await db.delete(servers).where(eq(servers.id, id));
    await db.$client.end();
  });

  it.each([
    ['does not parse', 'not-a-timestamp'],
    ['lies more than a minute ahead of the clock', new Date(Date.now() + 3_600_000).toISOString()],
  ])('dials the last 100 lines and forgets a cursor that %s', async (_case, lastLineAt) => {
    const serverId = await createServer();
    await saveContainerCursor(db, { serverId, lastLineAt, containerId: 'id-1' });

    const stop = startTail(serverId);
    try {
      await vi.waitFor(() => expect(dials).toHaveLength(1), { timeout: 10_000 });
      expect(dials[0]).toEqual({ name: `squad-${serverId}`, tail: 100 });
      expect(log.warn).toHaveBeenCalledWith(
        { serverId, cursor: lastLineAt },
        'container log cursor unusable; forgotten',
      );
      await vi.waitFor(async () => expect(await storedCursor(serverId)).toBeUndefined(), {
        timeout: 10_000,
      });
    } finally {
      stop();
    }
  });

  it('keeps resuming from a cursor less than a minute ahead of the clock', async () => {
    const serverId = await createServer();
    const lastLineAt = new Date(Date.now() + 30_000).toISOString();
    await saveContainerCursor(db, { serverId, lastLineAt, containerId: 'id-1' });

    const stop = startTail(serverId);
    try {
      await vi.waitFor(() => expect(dials).toHaveLength(1), { timeout: 10_000 });
      expect(dials[0]).toMatchObject({ name: `squad-${serverId}`, tail: 5000 });
      expect(log.warn).not.toHaveBeenCalled();
    } finally {
      stop();
    }
  });
});
