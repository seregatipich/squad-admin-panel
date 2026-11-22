import { randomUUID } from 'node:crypto';
import { mediaFiles, mediaTimecodes, players, roles } from '@squad/db/schema';
import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { invalidateAllPermissionCaches, invalidatePermissionCache } from '../src/lib/rbac.js';
import { createSession } from '../src/lib/sessions.js';
import { testSteamId } from './helpers/snapshot-restore.js';
import {
  assertAuditRow,
  buildIntegrationApp,
  type IntegrationHarness,
  loginAsOwner,
} from './integration/harness.js';

/**
 * Route → service → database coverage of the video timecode routes
 * (`/api/v1/media/:id/timecodes`), including validation, the author /
 * `can_manage_media` rule, the image rejection and the cascade on a hard delete.
 */

const OWNER_STEAM = testSteamId(979500);
const AUTHOR_STEAM = testSteamId(979501);
const OTHER_STEAM = testSteamId(979502);
const MANAGER_STEAM = testSteamId(979503);
const NO_PANEL_STEAM = testSteamId(979504);

let h: IntegrationHarness;
let ownerCookie: string;
let authorCookie: string;
let otherCookie: string;
let managerCookie: string;
let noPanelCookie: string;
let authorPlayerId: string;

interface TimecodeBody {
  id: string;
  media_file_id: string;
  offset_seconds: number;
  note: string;
  created_by_player_id: string | null;
  created_at: string;
  can_edit: boolean;
}

async function cookieFor(steamId64: bigint): Promise<string> {
  const [row] = await h.db
    .select({ id: players.id })
    .from(players)
    .where(eq(players.steamId64, steamId64))
    .limit(1);
  if (!row) throw new Error(`no player seeded for steamId64=${steamId64}`);
  invalidateAllPermissionCaches();
  const { token } = await createSession(h.db, h.redis, {
    playerId: row.id,
    ip: null,
    userAgent: 'media-timecodes-test',
    ttlMs: 21_600_000,
  });
  return `__Host-sid=${token}`;
}

async function insertPlayer(steamId64: bigint, name: string, roleId: string | null) {
  const [row] = await h.db
    .insert(players)
    .values({
      steamId64,
      canonicalName: name,
      canonicalNameNormalized: name.toLowerCase(),
      roleId,
    })
    .returning({ id: players.id });
  if (!row) throw new Error('player insert returned no row');
  return row.id;
}

/** Inserts a bare stored `media_files` row of `kind` (no bytes on disk; the routes never read them). */
async function insertMedia(kind: 'video' | 'image' | 'external_link'): Promise<string> {
  const id = randomUUID();
  const stored = kind !== 'external_link';
  await h.db.insert(mediaFiles).values({
    id,
    uploaderPlayerId: h.seed.ownerPlayerId ?? null,
    kind,
    originalFilename: `${kind}-${id}`,
    mimeType: kind === 'video' ? 'video/mp4' : kind === 'image' ? 'image/png' : 'text/uri-list',
    sizeBytes: 10,
    sha256: randomUUID().replace(/-/g, ''),
    storagePath: stored ? `2026/10/${id}` : null,
    externalUrl: stored ? null : `https://clips.example.com/${id}`,
  });
  return id;
}

function create(cookie: string, mediaId: string, payload: unknown) {
  return h.app.inject({
    method: 'POST',
    url: `/api/v1/media/${mediaId}/timecodes`,
    headers: { cookie },
    payload: payload as Record<string, unknown>,
  });
}

function list(cookie: string, mediaId: string) {
  return h.app.inject({
    method: 'GET',
    url: `/api/v1/media/${mediaId}/timecodes`,
    headers: { cookie },
  });
}

beforeAll(async () => {
  h = await buildIntegrationApp({
    seedOwner: { steamId64: OWNER_STEAM, canonicalName: 'TimecodeOwner' },
  });
  ownerCookie = await loginAsOwner(h);

  const [plainRole] = await h.db
    .insert(roles)
    .values({ id: randomUUID(), name: 'TimecodePlainTest', panelAccess: true })
    .returning({ id: roles.id });
  const [managerRole] = await h.db
    .insert(roles)
    .values({
      id: randomUUID(),
      name: 'TimecodeManagerTest',
      panelAccess: true,
      canManageMedia: true,
    })
    .returning({ id: roles.id });
  const [queuePriority] = await h.db
    .select({ id: roles.id })
    .from(roles)
    .where(eq(roles.name, 'QueuePriority'))
    .limit(1);

  authorPlayerId = await insertPlayer(AUTHOR_STEAM, 'TimecodeAuthor', plainRole?.id ?? null);
  await insertPlayer(OTHER_STEAM, 'TimecodeOther', plainRole?.id ?? null);
  await insertPlayer(MANAGER_STEAM, 'TimecodeManager', managerRole?.id ?? null);
  await insertPlayer(NO_PANEL_STEAM, 'TimecodeNoPanel', queuePriority?.id ?? null);

  authorCookie = await cookieFor(AUTHOR_STEAM);
  otherCookie = await cookieFor(OTHER_STEAM);
  managerCookie = await cookieFor(MANAGER_STEAM);
  noPanelCookie = await cookieFor(NO_PANEL_STEAM);
});

afterEach(() => {
  if (h.seed.ownerPlayerId) invalidatePermissionCache(h.seed.ownerPlayerId);
});

afterAll(async () => {
  await h?.cleanup();
});

describe('POST /api/v1/media/:id/timecodes', () => {
  it('creates a timecode on a video, returns 201 and audits it', async () => {
    const videoId = await insertMedia('video');
    const res = await create(authorCookie, videoId, { offset_seconds: 12.5, note: '  убийство  ' });
    expect(res.statusCode, res.body).toBe(201);
    const body = res.json() as TimecodeBody;
    expect(body).toMatchObject({
      media_file_id: videoId,
      offset_seconds: 12.5,
      note: 'убийство',
      created_by_player_id: authorPlayerId,
      can_edit: true,
    });

    const [row] = await h.db.select().from(mediaTimecodes).where(eq(mediaTimecodes.id, body.id));
    expect(row?.offsetSeconds).toBe(12.5);
    expect(row?.createdByPlayerId).toBe(authorPlayerId);

    const audit = await assertAuditRow(h, {
      action: 'media.timecode.create',
      resource: 'media_timecode',
      targetId: body.id,
    });
    expect(audit.statusCode).toBe(201);
  });

  it('accepts an integer offset and zero', async () => {
    const videoId = await insertMedia('video');
    expect(
      (await create(authorCookie, videoId, { offset_seconds: 0, note: 'старт' })).statusCode,
    ).toBe(201);
    expect(
      (await create(authorCookie, videoId, { offset_seconds: 90, note: 'минута' })).statusCode,
    ).toBe(201);
  });

  it.each([
    ['a negative offset', { offset_seconds: -1, note: 'x' }],
    ['two decimals', { offset_seconds: 1.25, note: 'x' }],
    ['an offset past 24 hours', { offset_seconds: 86_400.1, note: 'x' }],
    ['a string offset', { offset_seconds: '5', note: 'x' }],
    ['an empty note', { offset_seconds: 1, note: '   ' }],
    ['a 201-character note', { offset_seconds: 1, note: 'я'.repeat(201) }],
    ['a missing note', { offset_seconds: 1 }],
    ['an unknown field', { offset_seconds: 1, note: 'x', extra: true }],
  ])('rejects %s with 400', async (_label, payload) => {
    const videoId = await insertMedia('video');
    const res = await create(authorCookie, videoId, payload);
    expect(res.statusCode).toBe(400);
    expect(
      await h.db.select().from(mediaTimecodes).where(eq(mediaTimecodes.mediaFileId, videoId)),
    ).toEqual([]);
  });

  it('accepts a 200-character note', async () => {
    const videoId = await insertMedia('video');
    const res = await create(authorCookie, videoId, { offset_seconds: 1, note: 'я'.repeat(200) });
    expect(res.statusCode).toBe(201);
  });

  it.each(['image', 'external_link'] as const)(
    'rejects a timecode on an %s with 422',
    async (kind) => {
      const mediaId = await insertMedia(kind);
      const res = await create(authorCookie, mediaId, { offset_seconds: 1, note: 'x' });
      expect(res.statusCode).toBe(422);
      expect(res.json()).toEqual({ error: 'timecodes_require_video', kind });
    },
  );

  it('answers 404 for a missing or soft-deleted video', async () => {
    const missing = await create(authorCookie, randomUUID(), { offset_seconds: 1, note: 'x' });
    expect(missing.statusCode).toBe(404);
    expect(missing.json()).toEqual({ error: 'media_not_found' });

    const videoId = await insertMedia('video');
    await h.db.update(mediaFiles).set({ deletedAt: new Date() }).where(eq(mediaFiles.id, videoId));
    const deleted = await create(authorCookie, videoId, { offset_seconds: 1, note: 'x' });
    expect(deleted.statusCode).toBe(404);
  });

  it('refuses a caller without panel access and an anonymous caller', async () => {
    const videoId = await insertMedia('video');
    expect(
      (await create(noPanelCookie, videoId, { offset_seconds: 1, note: 'x' })).statusCode,
    ).toBe(401);
    const anonymous = await h.app.inject({
      method: 'POST',
      url: `/api/v1/media/${videoId}/timecodes`,
      payload: { offset_seconds: 1, note: 'x' },
    });
    expect(anonymous.statusCode).toBe(401);
  });
});

describe('GET /api/v1/media/:id/timecodes', () => {
  it('lists timecodes in offset order with can_edit for the caller', async () => {
    const videoId = await insertMedia('video');
    await create(authorCookie, videoId, { offset_seconds: 30, note: 'позже' });
    await create(otherCookie, videoId, { offset_seconds: 5.5, note: 'раньше' });

    const asAuthor = await list(authorCookie, videoId);
    expect(asAuthor.statusCode).toBe(200);
    const body = asAuthor.json() as { items: TimecodeBody[]; can_manage_media: boolean };
    expect(body.can_manage_media).toBe(false);
    expect(body.items.map((t) => [t.offset_seconds, t.note, t.can_edit])).toEqual([
      [5.5, 'раньше', false],
      [30, 'позже', true],
    ]);

    const asManager = (await list(managerCookie, videoId)).json() as {
      items: TimecodeBody[];
      can_manage_media: boolean;
    };
    expect(asManager.can_manage_media).toBe(true);
    expect(asManager.items.map((t) => t.can_edit)).toEqual([true, true]);
  });

  it('answers 422 for an image and 404 for a missing file', async () => {
    expect((await list(authorCookie, await insertMedia('image'))).statusCode).toBe(422);
    expect((await list(authorCookie, randomUUID())).statusCode).toBe(404);
  });
});

describe('PATCH /api/v1/media/:id/timecodes/:timecodeId', () => {
  async function seedTimecode(): Promise<{ videoId: string; timecode: TimecodeBody }> {
    const videoId = await insertMedia('video');
    const res = await create(authorCookie, videoId, { offset_seconds: 10, note: 'исходная' });
    return { videoId, timecode: res.json() as TimecodeBody };
  }

  function patch(cookie: string, videoId: string, timecodeId: string, payload: unknown) {
    return h.app.inject({
      method: 'PATCH',
      url: `/api/v1/media/${videoId}/timecodes/${timecodeId}`,
      headers: { cookie },
      payload: payload as Record<string, unknown>,
    });
  }

  it('lets the author change the offset and the note, and audits before/after', async () => {
    const { videoId, timecode } = await seedTimecode();
    const res = await patch(authorCookie, videoId, timecode.id, { offset_seconds: 11.1 });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({ offset_seconds: 11.1, note: 'исходная' });

    const second = await patch(authorCookie, videoId, timecode.id, { note: 'новая' });
    expect(second.json()).toMatchObject({ offset_seconds: 11.1, note: 'новая' });

    const audit = await assertAuditRow(h, {
      action: 'media.timecode.update',
      resource: 'media_timecode',
      targetId: timecode.id,
    });
    expect(audit.statusCode).toBe(200);
  });

  it('lets a can_manage_media holder edit another user timecode', async () => {
    const { videoId, timecode } = await seedTimecode();
    const res = await patch(managerCookie, videoId, timecode.id, { note: 'модератор' });
    expect(res.statusCode).toBe(200);
  });

  it('forbids another panel user with 403', async () => {
    const { videoId, timecode } = await seedTimecode();
    const res = await patch(otherCookie, videoId, timecode.id, { note: 'чужая' });
    expect(res.statusCode).toBe(403);
    expect(res.json()).toEqual({ error: 'forbidden', required: ['can_manage_media'] });
    const [row] = await h.db
      .select()
      .from(mediaTimecodes)
      .where(eq(mediaTimecodes.id, timecode.id));
    expect(row?.note).toBe('исходная');
  });

  it('rejects an empty body and an invalid offset with 400', async () => {
    const { videoId, timecode } = await seedTimecode();
    expect((await patch(authorCookie, videoId, timecode.id, {})).statusCode).toBe(400);
    expect(
      (await patch(authorCookie, videoId, timecode.id, { offset_seconds: 2.22 })).statusCode,
    ).toBe(400);
  });

  it('answers 404 for a timecode of another video', async () => {
    const { timecode } = await seedTimecode();
    const otherVideo = await insertMedia('video');
    const res = await patch(authorCookie, otherVideo, timecode.id, { note: 'x' });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: 'timecode_not_found' });
  });
});

describe('DELETE /api/v1/media/:id/timecodes/:timecodeId', () => {
  function remove(cookie: string, videoId: string, timecodeId: string) {
    return h.app.inject({
      method: 'DELETE',
      url: `/api/v1/media/${videoId}/timecodes/${timecodeId}`,
      headers: { cookie },
    });
  }

  it('lets the author delete a timecode and audits it', async () => {
    const videoId = await insertMedia('video');
    const timecode = (
      await create(authorCookie, videoId, { offset_seconds: 1, note: 'x' })
    ).json() as TimecodeBody;
    const res = await remove(authorCookie, videoId, timecode.id);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ ok: true });
    expect(
      await h.db.select().from(mediaTimecodes).where(eq(mediaTimecodes.id, timecode.id)),
    ).toEqual([]);
    await assertAuditRow(h, {
      action: 'media.timecode.delete',
      resource: 'media_timecode',
      targetId: timecode.id,
    });
  });

  it('forbids another panel user and allows the owner (can_manage_media)', async () => {
    const videoId = await insertMedia('video');
    const timecode = (
      await create(authorCookie, videoId, { offset_seconds: 1, note: 'x' })
    ).json() as TimecodeBody;
    expect((await remove(otherCookie, videoId, timecode.id)).statusCode).toBe(403);
    expect((await remove(ownerCookie, videoId, timecode.id)).statusCode).toBe(200);
    expect((await remove(ownerCookie, videoId, timecode.id)).statusCode).toBe(404);
  });
});

describe('media_timecodes lifecycle', () => {
  it('cascades on a hard delete of the media file', async () => {
    const videoId = await insertMedia('video');
    await create(authorCookie, videoId, { offset_seconds: 1, note: 'x' });
    await create(authorCookie, videoId, { offset_seconds: 2, note: 'y' });
    await h.db.delete(mediaFiles).where(eq(mediaFiles.id, videoId));
    expect(
      await h.db.select().from(mediaTimecodes).where(eq(mediaTimecodes.mediaFileId, videoId)),
    ).toEqual([]);
  });

  it('hides the timecodes of a soft-deleted media file', async () => {
    const videoId = await insertMedia('video');
    await create(authorCookie, videoId, { offset_seconds: 1, note: 'x' });
    const del = await h.app.inject({
      method: 'DELETE',
      url: `/api/v1/media/${videoId}`,
      headers: { cookie: ownerCookie },
    });
    expect(del.statusCode).toBe(200);
    expect((await list(authorCookie, videoId)).statusCode).toBe(404);
  });

  it('refuses a negative offset and an empty note at the database too', async () => {
    const videoId = await insertMedia('video');
    await expect(
      h.db
        .insert(mediaTimecodes)
        .values({ id: randomUUID(), mediaFileId: videoId, offsetSeconds: -0.1, note: 'x' }),
    ).rejects.toThrow();
    await expect(
      h.db
        .insert(mediaTimecodes)
        .values({ id: randomUUID(), mediaFileId: videoId, offsetSeconds: 1, note: '' }),
    ).rejects.toThrow();
  });
});
