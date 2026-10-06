import { createDatabaseClient, serverCredentials, serverSettings, servers } from '@squad/db';
import { inArray } from 'drizzle-orm';
import { v7 as uuidv7 } from 'uuid';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { describeIfDb } from '../../../../packages/db/test/helpers/describe-if.js';
import { listLiveRconServers } from '../src/live-servers.js';

const db = createDatabaseClient(process.env.DATABASE_URL ?? 'postgres://unused/unused');

const RUNNING = uuidv7();
const STARTING = uuidv7();
const STOPPED = uuidv7();
const DELETED_RUNNING = uuidv7();
const DELETED_STARTING = uuidv7();
const SEEDED = [RUNNING, STARTING, STOPPED, DELETED_RUNNING, DELETED_STARTING];

describeIfDb('listLiveRconServers (#136)', () => {
  beforeAll(async () => {
    const deletedAt = new Date();
    await db.insert(servers).values([
      {
        id: RUNNING,
        displayName: 'running',
        slug: `lr-running-${RUNNING.slice(0, 8)}`,
        status: 'running',
      },
      {
        id: STARTING,
        displayName: 'starting',
        slug: `lr-starting-${STARTING.slice(0, 8)}`,
        status: 'starting',
      },
      {
        id: STOPPED,
        displayName: 'stopped',
        slug: `lr-stopped-${STOPPED.slice(0, 8)}`,
        status: 'stopped',
      },
      {
        id: DELETED_RUNNING,
        displayName: 'deleted running',
        slug: `lr-delrun-${DELETED_RUNNING.slice(0, 8)}`,
        status: 'running',
        deletedAt,
      },
      {
        id: DELETED_STARTING,
        displayName: 'deleted starting',
        slug: `lr-delstart-${DELETED_STARTING.slice(0, 8)}`,
        status: 'starting',
        deletedAt,
      },
    ]);
    await db.insert(serverSettings).values(
      SEEDED.map((serverId, i) => ({
        serverId,
        installPath: `/tmp/${serverId}`,
        gamePort: 7900 + i,
        queryPort: 27300 + i,
        beaconPort: 15200 + i,
        rconPort: 21300 + i,
      })),
    );
    await db.insert(serverCredentials).values(
      SEEDED.map((serverId, i) => ({
        serverId,
        rconPort: 21300 + i,
        rconPasswordEncrypted: Buffer.alloc(64, 0x01),
      })),
    );
  });

  afterAll(async () => {
    await db.delete(servers).where(inArray(servers.id, SEEDED));
    await db.$client.end();
  });

  it('targets live servers only, never a soft-deleted one that kept a live status', async () => {
    const rows = await listLiveRconServers(db);
    const ours = rows.filter((r) => SEEDED.includes(r.serverId));

    expect(ours.map((r) => r.serverId).sort()).toEqual([RUNNING, STARTING].sort());
  });

  it('returns the credentials and settings the supervisor needs', async () => {
    const rows = await listLiveRconServers(db);
    const running = rows.find((r) => r.serverId === RUNNING);

    expect(running).toMatchObject({ runtime: 'container', port: 21300, queryPort: 27300 });
    expect(Buffer.from(running?.blob ?? []).length).toBe(64);
  });
});
