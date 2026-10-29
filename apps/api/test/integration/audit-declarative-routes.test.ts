import { auditLog, clanMembers, clans, players, roles } from '@squad/db/schema';
import { and, desc, eq, gt } from 'drizzle-orm';
import { v7 as uuidv7 } from 'uuid';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { describeIfDb } from '../../../../packages/db/test/helpers/describe-if.js';
import { invalidateAllPermissionCaches } from '../../src/lib/rbac.js';
import { createSession } from '../../src/lib/sessions.js';
import { waitForAuditRows } from '../helpers/audit-since.js';
import { withFailingAuditInsert } from '../helpers/row-lock.js';
import { testSteamId } from '../helpers/snapshot-restore.js';
import {
  buildIntegrationApp,
  type IntegrationHarness,
  loginAsOwner,
  makeFakeBridge,
} from './harness.js';

/**
 * Routes that used to write their own audit row (success path
 * only, after the commit) now declare `config.audit` and pass before/after
 * through `req.auditSnapshots`. This suite pins what that changes for a few
 * routes of each shape: a denied attempt, a rejected attempt and a success
 * each write exactly one row, the success row keeps its snapshots, a handler
 * that audits inside its transaction is not audited a second time by the
 * hook, and a failed anonymous request on a public route writes nothing.
 */

const OWNER_STEAM = testSteamId(884001);
const VIEWER_STEAM = testSteamId(884002);
const MEMBER_STEAM = testSteamId(884003);

const SENTINEL_ACTION = 'settings.banlist_publication.update';

let h: IntegrationHarness;
let ownerCookie: string;
let viewerCookie: string;
let viewerPlayerId: string;
let memberPlayerId: string;

async function auditMark(): Promise<bigint> {
  const [latest] = await h.db
    .select({ id: auditLog.id })
    .from(auditLog)
    .orderBy(desc(auditLog.id))
    .limit(1);
  return latest?.id ?? 0n;
}

/** Rows of one action written after `mark`, once the audit hook of every earlier request is done. */
async function rowsSince(mark: bigint, action: string) {
  // The hook writes after the response is sent and audit writes are serialised
  // on the hash chain, so once a later audited request has its own row, every
  // earlier request's hook has finished. The sentinel is a request no case
  // above sends, so its row cannot be mistaken for a case's.
  const sentinelMark = await auditMark();
  await h.app.inject({
    method: 'PUT',
    url: '/api/v1/settings/banlist-publication',
    headers: { cookie: ownerCookie },
    payload: {},
  });
  // The sentinel is rejected with a 400, which a case's own PUT (a 200) never is: waiting
  // for any row of the action could be satisfied by a case's row that lands after the mark and
  // return before the sentinel's row exists.
  await waitForAuditRows(
    h.db,
    and(
      eq(auditLog.actionType, SENTINEL_ACTION),
      eq(auditLog.statusCode, 400),
      gt(auditLog.id, sentinelMark),
    ),
  );
  return h.db
    .select()
    .from(auditLog)
    .where(and(eq(auditLog.actionType, action), gt(auditLog.id, mark)))
    .orderBy(auditLog.id);
}

beforeAll(async () => {
  h = await buildIntegrationApp({
    seedOwner: { steamId64: OWNER_STEAM },
    bridge: makeFakeBridge(),
  });
  ownerCookie = await loginAsOwner(h);

  const [role] = await h.db
    .insert(roles)
    .values({ id: uuidv7(), name: `audit-viewer-${uuidv7()}`, panelAccess: true })
    .returning({ id: roles.id });
  const [viewer] = await h.db
    .insert(players)
    .values({
      steamId64: VIEWER_STEAM,
      canonicalName: 'AuditViewer',
      canonicalNameNormalized: 'auditviewer',
      roleId: role?.id,
    })
    .returning({ id: players.id });
  const [member] = await h.db
    .insert(players)
    .values({
      steamId64: MEMBER_STEAM,
      canonicalName: 'AuditMember',
      canonicalNameNormalized: 'auditmember',
    })
    .returning({ id: players.id });
  if (!viewer || !member) throw new Error('seed failed');
  viewerPlayerId = viewer.id;
  memberPlayerId = member.id;
  invalidateAllPermissionCaches();
  const { token } = await createSession(h.db, h.redis, {
    playerId: viewer.id,
    ip: null,
    userAgent: 'audit-declarative-routes-test',
    ttlMs: 21_600_000,
  });
  viewerCookie = `__Host-sid=${token}`;
}, 60_000);

afterAll(async () => {
  await h?.cleanup();
}, 60_000);

describeIfDb('a denied attempt on a migrated route is audited once, with its actor', () => {
  it('records the 403 of a role without the changemap squad permission', async () => {
    const mark = await auditMark();
    const res = await h.app.inject({
      method: 'POST',
      url: `/api/v1/servers/${uuidv7()}/map/next`,
      headers: { cookie: viewerCookie },
      payload: { layer: 'Anything' },
    });
    expect(res.statusCode).toBe(403);

    const rows = await rowsSince(mark, 'server.map.set_next');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      actorKind: 'steam',
      actorPlayerId: viewerPlayerId,
      targetType: 'server',
      statusCode: 403,
      beforeSnapshot: null,
      afterSnapshot: null,
    });
  });

  it('records the 403 of a catalogue-key guard (alt-detection settings need player:manage_alt_detection)', async () => {
    const mark = await auditMark();
    const res = await h.app.inject({
      method: 'PUT',
      url: '/api/v1/settings/alt-detection',
      headers: { cookie: viewerCookie },
      payload: { weight_shared_ip: 3 },
    });
    expect(res.statusCode).toBe(403);

    const rows = await rowsSince(mark, 'alt_detection.settings.update');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ actorPlayerId: viewerPlayerId, statusCode: 403 });
  });
});

describeIfDb('a rejected attempt on a migrated route is audited once', () => {
  it('records the 404 for an unknown server', async () => {
    const mark = await auditMark();
    const unknownServer = uuidv7();
    const res = await h.app.inject({
      method: 'POST',
      url: `/api/v1/servers/${unknownServer}/scheduled-tasks`,
      headers: { cookie: ownerCookie },
      payload: {
        name: 'Restart',
        task_type: 'restart',
        scheduled_at: new Date(Date.now() + 3_600_000).toISOString(),
      },
    });
    expect(res.statusCode).toBe(404);

    const rows = await rowsSince(mark, 'server.scheduled_task.create');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      targetId: unknownServer,
      statusCode: 404,
      afterSnapshot: null,
    });
  });
});

describeIfDb('a successful mutation keeps its before/after snapshots in one row', () => {
  // Rows are filtered by the id of a mark type this case creates, so neither the sentinel of
  // rowsSince (same action as the old settings target) nor any other writer of the action can be
  // taken for the case's row when the hooks commit out of request order under load.
  it('audits an update with the entity before and after', async () => {
    const created = await h.app.inject({
      method: 'POST',
      url: '/api/v1/mark-types',
      headers: { cookie: ownerCookie },
      payload: {
        slug: `audit_snapshot_${uuidv7().replaceAll('-', '').slice(-12)}`,
        label_en: 'Before',
        label_ru: 'До',
        icon: 'scan-eye',
        severity: 2,
      },
    });
    expect(created.statusCode).toBe(201);
    const markTypeId = String((created.json() as { id: number }).id);

    const mark = await auditMark();
    const res = await h.app.inject({
      method: 'PATCH',
      url: `/api/v1/mark-types/${markTypeId}`,
      headers: { cookie: ownerCookie },
      payload: { label_en: 'After' },
    });
    expect(res.statusCode).toBe(200);

    const rows = (await rowsSince(mark, 'mark_type.update')).filter(
      (row) => row.targetId === markTypeId,
    );
    expect(rows).toHaveLength(1);
    const [own] = rows;
    expect(own).toMatchObject({
      actorPlayerId: h.seed.ownerPlayerId,
      targetType: 'mark_type',
      targetId: markTypeId,
      statusCode: 200,
    });
    expect(own?.beforeSnapshot).toMatchObject({ label_en: 'Before' });
    expect(own?.afterSnapshot).toMatchObject({ label_en: 'After' });
    expect(own?.context).toMatchObject({
      method: 'PATCH',
      url: `/api/v1/mark-types/${markTypeId}`,
    });
  });
});

describeIfDb('a handler that audits inside its transaction is not audited twice', () => {
  it('writes one clan.update row for a clan edit, with before/after', async () => {
    const clanId = uuidv7();
    await h.db
      .insert(clans)
      .values({ id: clanId, name: `Аудит${clanId.slice(-8)}`, description: 'до' });
    await h.db.insert(clanMembers).values({
      clanId,
      playerId: memberPlayerId,
      memberRole: 'leader',
      hasPriority: false,
    });

    const mark = await auditMark();
    const res = await h.app.inject({
      method: 'PATCH',
      url: `/api/v1/clans/${clanId}`,
      headers: { cookie: ownerCookie },
      payload: { description: 'после' },
    });
    expect(res.statusCode).toBe(200);

    const rows = await rowsSince(mark, 'clan.update');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ targetType: 'clan', targetId: clanId, statusCode: 200 });
    expect(rows[0]?.afterSnapshot).toMatchObject({ description: 'после' });
  });

  it('rolls the change back and answers 500 when that row cannot be written', async () => {
    const clanId = uuidv7();
    await h.db
      .insert(clans)
      .values({ id: clanId, name: `Откат${clanId.slice(-8)}`, description: 'до' });

    const res = await withFailingAuditInsert(h.db, 'clan.update', () =>
      h.app.inject({
        method: 'PATCH',
        url: `/api/v1/clans/${clanId}`,
        headers: { cookie: ownerCookie },
        payload: { description: 'после' },
      }),
    );
    expect(res.statusCode).toBe(500);
    const [row] = await h.db
      .select({ description: clans.description })
      .from(clans)
      .where(eq(clans.id, clanId));
    expect(row?.description).toBe('до');
  });
});

describeIfDb('a failed anonymous request on a public route writes no audit row', () => {
  it('does not record a public upload with an unknown token', async () => {
    const mark = await auditMark();
    const res = await h.app.inject({
      method: 'POST',
      url: '/api/v1/public/media?token=not-a-real-token',
      headers: { 'content-type': 'multipart/form-data; boundary=x' },
      payload: '--x--\r\n',
    });
    expect(res.statusCode).toBeGreaterThanOrEqual(400);
    expect(await rowsSince(mark, 'media.public_upload')).toHaveLength(0);
  });
});
