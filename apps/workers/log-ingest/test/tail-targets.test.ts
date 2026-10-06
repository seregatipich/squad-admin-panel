import { createDatabaseClient, serverSettings, servers } from '@squad/db';
import { inArray } from 'drizzle-orm';
import { v7 as uuidv7 } from 'uuid';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { describeIfDb } from '../../../../packages/db/test/helpers/describe-if.js';
import { listContainerTailTargets } from '../src/tail-targets.js';

const db = createDatabaseClient(process.env.DATABASE_URL ?? 'postgres://unused/unused');

const LIVE = uuidv7();
const STARTING = uuidv7();
const STOPPED = uuidv7();
const DELETED_RUNNING = uuidv7();
const DELETED_STARTING = uuidv7();
const EXTERNAL = uuidv7();
const SEEDED = [LIVE, STARTING, STOPPED, DELETED_RUNNING, DELETED_STARTING, EXTERNAL];

describeIfDb('listContainerTailTargets (#136)', () => {
  beforeAll(async () => {
    const deletedAt = new Date();
    await db.insert(servers).values([
      { id: LIVE, displayName: 'live', slug: `tt-live-${LIVE.slice(0, 8)}`, status: 'running' },
      {
        id: STARTING,
        displayName: 'starting',
        slug: `tt-starting-${STARTING.slice(0, 8)}`,
        status: 'starting',
      },
      {
        id: STOPPED,
        displayName: 'stopped',
        slug: `tt-stopped-${STOPPED.slice(0, 8)}`,
        status: 'stopped',
      },
      {
        id: DELETED_RUNNING,
        displayName: 'deleted running',
        slug: `tt-delrun-${DELETED_RUNNING.slice(0, 8)}`,
        status: 'running',
        deletedAt,
      },
      {
        id: DELETED_STARTING,
        displayName: 'deleted starting',
        slug: `tt-delstart-${DELETED_STARTING.slice(0, 8)}`,
        status: 'starting',
        deletedAt,
      },
      {
        id: EXTERNAL,
        displayName: 'external',
        slug: `tt-ext-${EXTERNAL.slice(0, 8)}`,
        status: 'running',
        runtime: 'external',
      },
    ]);
    await db.insert(serverSettings).values(
      SEEDED.map((serverId, i) => ({
        serverId,
        installPath: `/tmp/${serverId}`,
        gamePort: 7800 + i,
        queryPort: 27200 + i,
        beaconPort: 15100 + i,
        rconPort: 21200 + i,
      })),
    );
  });

  afterAll(async () => {
    await db.delete(servers).where(inArray(servers.id, SEEDED));
    await db.$client.end();
  });

  it('wants live container servers only, never a soft-deleted one that kept a live status', async () => {
    const targets = await listContainerTailTargets(db);
    const ours = targets.filter((t) => SEEDED.includes(t.serverId));

    expect(ours.map((t) => t.serverId).sort()).toEqual([LIVE, STARTING].sort());
    expect(ours.every((t) => t.source.kind === 'container')).toBe(true);
  });

  it('carries the beacon port of each wanted server', async () => {
    const targets = await listContainerTailTargets(db);

    expect(targets.find((t) => t.serverId === LIVE)?.beaconPort).toBe(15100);
  });
});
