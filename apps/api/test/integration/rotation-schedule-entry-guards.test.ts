import { players, roles, rotationSchedule, servers } from '@squad/db/schema';
import { eq } from 'drizzle-orm';
import { v7 as uuidv7 } from 'uuid';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { describeIfDb } from '../../../../packages/db/test/helpers/describe-if.js';
import { invalidatePermissionCache } from '../../src/lib/rbac.js';
import { createSession } from '../../src/lib/sessions.js';
import { testSteamId } from '../helpers/snapshot-restore.js';
import {
  assertAuditRow,
  buildIntegrationApp,
  type IntegrationHarness,
  loginAsOwner,
} from './harness.js';

/**
 * `DELETE` and `PATCH /api/v1/servers/:id/rotation-schedule/:entryId`: the
 * success and refusal paths `rotation-calendar.test.ts` leaves out. An entry is
 * only reachable through the server it belongs to, and writes need the squad
 * `changemap` permission.
 */

let h: IntegrationHarness;
let serverId: string;
let otherServerId: string;
let viewerCookie: string;

async function seedServer(name: string): Promise<string> {
  const id = uuidv7();
  await h.db.insert(servers).values({ id, displayName: name, slug: `${name}-${id}` });
  return id;
}

async function seedEntry(forServerId: string): Promise<string> {
  const [row] = await h.db
    .insert(rotationSchedule)
    .values({
      serverId: forServerId,
      scheduledAt: new Date('2030-01-01T10:00:00Z'),
      layer: 'Yehorivka RAAS v11',
    })
    .returning({ id: rotationSchedule.id });
  if (!row) throw new Error('entry seed failed');
  return row.id;
}

async function entryExists(entryId: string): Promise<boolean> {
  const rows = await h.db.select().from(rotationSchedule).where(eq(rotationSchedule.id, entryId));
  return rows.length > 0;
}

function entryUrl(forServerId: string, entryId: string): string {
  return `/api/v1/servers/${forServerId}/rotation-schedule/${entryId}`;
}

describeIfDb('rotation schedule entry delete and update guards', () => {
  beforeAll(async () => {
    h = await buildIntegrationApp({ seedOwner: { steamId64: testSteamId(189100) } });
    serverId = await seedServer('rotation-guards-a');
    otherServerId = await seedServer('rotation-guards-b');

    const viewerRoleId = uuidv7();
    await h.db.insert(roles).values({
      id: viewerRoleId,
      name: 'RotationGuardsViewer',
      color: 'neutral',
      panelAccess: true,
    });
    const [viewer] = await h.db
      .insert(players)
      .values({
        steamId64: testSteamId(189101),
        canonicalName: 'RotationGuardsViewer',
        canonicalNameNormalized: 'rotationguardsviewer',
        roleId: viewerRoleId,
      })
      .returning({ id: players.id });
    if (!viewer) throw new Error('viewer seed failed');
    invalidatePermissionCache(viewer.id);
    const { token } = await createSession(h.db, h.redis, {
      playerId: viewer.id,
      ip: null,
      userAgent: 'rotation-entry-guards-test',
      ttlMs: 21_600_000,
    });
    viewerCookie = `__Host-sid=${token}`;
  });

  afterAll(async () => {
    await h?.cleanup();
  });

  it('DELETE removes the entry and audits the removed row', async () => {
    const entryId = await seedEntry(serverId);

    const res = await h.app.inject({
      method: 'DELETE',
      url: entryUrl(serverId, entryId),
      headers: { cookie: await loginAsOwner(h) },
    });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ deleted: true, id: entryId });
    expect(await entryExists(entryId)).toBe(false);
    const audit = await assertAuditRow(h, {
      action: 'server.rotation_schedule.delete',
      resource: 'rotation_schedule',
      targetId: entryId,
    });
    expect(audit.beforeSnapshot).toMatchObject({ id: entryId, layer: 'Yehorivka RAAS v11' });
  });

  it('DELETE answers 404 for an unknown entry and for an unknown server', async () => {
    const cookie = await loginAsOwner(h);

    const unknownEntry = await h.app.inject({
      method: 'DELETE',
      url: entryUrl(serverId, uuidv7()),
      headers: { cookie },
    });
    const unknownServer = await h.app.inject({
      method: 'DELETE',
      url: entryUrl(uuidv7(), await seedEntry(serverId)),
      headers: { cookie },
    });

    expect(unknownEntry.statusCode).toBe(404);
    expect(unknownEntry.json()).toEqual({ error: 'not_found' });
    expect(unknownServer.statusCode).toBe(404);
  });

  it('DELETE does not reach an entry through another server', async () => {
    const entryId = await seedEntry(serverId);

    const res = await h.app.inject({
      method: 'DELETE',
      url: entryUrl(otherServerId, entryId),
      headers: { cookie: await loginAsOwner(h) },
    });

    expect(res.statusCode).toBe(404);
    expect(await entryExists(entryId)).toBe(true);
  });

  it('DELETE is refused without the changemap permission and keeps the entry', async () => {
    const entryId = await seedEntry(serverId);

    const res = await h.app.inject({
      method: 'DELETE',
      url: entryUrl(serverId, entryId),
      headers: { cookie: viewerCookie },
    });

    expect(res.statusCode).toBe(403);
    expect(res.json()).toEqual({ error: 'forbidden', required_squad_permission: 'changemap' });
    expect(await entryExists(entryId)).toBe(true);
  });

  it('PATCH is refused without the changemap permission and leaves the entry unchanged', async () => {
    const entryId = await seedEntry(serverId);

    const res = await h.app.inject({
      method: 'PATCH',
      url: entryUrl(serverId, entryId),
      headers: { cookie: viewerCookie },
      payload: { enabled: false },
    });

    expect(res.statusCode).toBe(403);
    const [row] = await h.db
      .select()
      .from(rotationSchedule)
      .where(eq(rotationSchedule.id, entryId));
    expect(row?.enabled).toBe(true);
  });

  it('PATCH answers 404 for an entry reached through another server or unknown ids', async () => {
    const cookie = await loginAsOwner(h);
    const entryId = await seedEntry(serverId);

    const wrongServer = await h.app.inject({
      method: 'PATCH',
      url: entryUrl(otherServerId, entryId),
      headers: { cookie },
      payload: { enabled: false },
    });
    const unknownServer = await h.app.inject({
      method: 'PATCH',
      url: entryUrl(uuidv7(), entryId),
      headers: { cookie },
      payload: { enabled: false },
    });

    expect(wrongServer.statusCode).toBe(404);
    expect(unknownServer.statusCode).toBe(404);
    const [row] = await h.db
      .select()
      .from(rotationSchedule)
      .where(eq(rotationSchedule.id, entryId));
    expect(row?.enabled).toBe(true);
  });

  it('PATCH rejects a layer name with control characters and one the server does not know', async () => {
    const cookie = await loginAsOwner(h);
    const entryId = await seedEntry(serverId);

    const malformed = await h.app.inject({
      method: 'PATCH',
      url: entryUrl(serverId, entryId),
      headers: { cookie },
      payload: { layer: 'Bad\u0007Layer' },
    });
    const unknown = await h.app.inject({
      method: 'PATCH',
      url: entryUrl(serverId, entryId),
      headers: { cookie },
      payload: { layer: 'No Such Layer v1' },
    });

    expect(malformed.statusCode).toBe(400);
    expect(malformed.json()).toMatchObject({ error: 'invalid_layer_name' });
    expect(unknown.statusCode).toBe(400);
    expect(unknown.json()).toMatchObject({ error: 'unknown_layer', layer: 'No Such Layer v1' });
    const [row] = await h.db
      .select()
      .from(rotationSchedule)
      .where(eq(rotationSchedule.id, entryId));
    expect(row?.layer).toBe('Yehorivka RAAS v11');
  });
});
