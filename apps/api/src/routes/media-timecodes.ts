import { type MediaTimecodeRow, mediaTimecodes } from '@squad/db/schema';
import { mediaTimecodeInput, mediaTimecodeUpdateInput } from '@squad/shared-types';
import { and, eq } from 'drizzle-orm';
import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { v7 as uuidv7 } from 'uuid';
import { z } from 'zod';
import { forbiddenBody } from '../lib/forbidden.js';
import { idParam } from '../lib/id-param.js';
import { loadActiveMediaFile } from '../lib/media-files.js';
import {
  canEditTimecode,
  loadTimecodesByMedia,
  serializeMediaTimecode,
  type TimecodeViewer,
} from '../lib/media-timecodes.js';
import { requestUser } from '../lib/request-user.js';

const timecodeParams = z.object({ id: z.guid(), timecodeId: z.guid() });

function viewerOf(req: FastifyRequest): TimecodeViewer {
  const user = requestUser(req);
  return { playerId: user.playerId, canManageMedia: user.permissions.canManageMedia };
}

/**
 * Loads the active video `mediaId` names, or sends the error reply and
 * returns null: `404 media_not_found` for a missing or soft-deleted file,
 * `422 timecodes_require_video` for an image or an external link.
 */
async function loadVideoOrReply(
  req: FastifyRequest,
  reply: FastifyReply,
  mediaId: string,
): Promise<{ id: string } | null> {
  const media = await loadActiveMediaFile(req.server.db, mediaId);
  if (!media) {
    await reply.code(404).send({ error: 'media_not_found' });
    return null;
  }
  if (media.kind !== 'video') {
    await reply.code(422).send({ error: 'timecodes_require_video', kind: media.kind });
    return null;
  }
  return media;
}

/**
 * Timecodes on a stored video (`media_timecodes`): an offset in seconds (one
 * decimal at most) plus a 1..200-character note, listed in offset order.
 *
 * - Reading and adding need `player:view`, like viewing and attaching evidence.
 * - Changing or deleting a timecode is for its author and for a
 *   `can_manage_media` holder (`403 { error: 'forbidden', required: ['can_manage_media'] }`
 *   otherwise), the same rule as deleting a media file or detaching a link.
 * - Only `kind = 'video'` files carry timecodes; anything else is
 *   `422 timecodes_require_video`. A soft-deleted file is `404 media_not_found`.
 *
 * Every mutation is audited (`media.timecode.create|update|delete` on
 * `media_timecode`). The player card also receives each video's timecodes
 * embedded in `GET /api/v1/players/:playerId/media`.
 */
const mediaTimecodesRoutes: FastifyPluginAsync = async (app) => {
  const fast = app.withTypeProvider<ZodTypeProvider>();

  fast.get(
    '/api/v1/media/:id/timecodes',
    { schema: { params: idParam }, config: { permissions: ['player:view'], audit: false } },
    async (req, reply) => {
      const media = await loadVideoOrReply(req, reply, req.params.id);
      if (!media) return reply;
      const byMedia = await loadTimecodesByMedia(app.db, [media.id], viewerOf(req));
      return {
        items: byMedia.get(media.id) ?? [],
        can_manage_media: requestUser(req).permissions.canManageMedia,
      };
    },
  );

  fast.post(
    '/api/v1/media/:id/timecodes',
    {
      schema: { params: idParam, body: mediaTimecodeInput },
      config: {
        permissions: ['player:view'],
        audit: { action: 'media.timecode.create', resource: 'media_timecode' },
      },
    },
    async (req, reply) => {
      const media = await loadVideoOrReply(req, reply, req.params.id);
      if (!media) return reply;

      const [row] = await app.db
        .insert(mediaTimecodes)
        .values({
          id: uuidv7(),
          mediaFileId: media.id,
          offsetSeconds: req.body.offset_seconds,
          note: req.body.note,
          createdByPlayerId: requestUser(req).playerId,
        })
        .returning();
      if (!row) throw new Error('media_timecodes insert returned no row');

      const response = serializeMediaTimecode(row, viewerOf(req));
      req.auditSnapshots = { targetId: row.id, after: response, context: { media_id: media.id } };
      return reply.code(201).send(response);
    },
  );

  /**
   * Loads the timecode the params name, on an active video, and checks the
   * caller may change it; sends the error reply and returns null otherwise.
   */
  async function loadEditableTimecode(
    req: FastifyRequest,
    reply: FastifyReply,
    params: z.infer<typeof timecodeParams>,
  ): Promise<MediaTimecodeRow | null> {
    const media = await loadVideoOrReply(req, reply, params.id);
    if (!media) return null;
    const [row] = await app.db
      .select()
      .from(mediaTimecodes)
      .where(
        and(eq(mediaTimecodes.id, params.timecodeId), eq(mediaTimecodes.mediaFileId, media.id)),
      )
      .limit(1);
    if (!row) {
      await reply.code(404).send({ error: 'timecode_not_found' });
      return null;
    }
    if (!canEditTimecode(row, viewerOf(req))) {
      await reply.code(403).send(forbiddenBody(['can_manage_media']));
      return null;
    }
    return row;
  }

  fast.patch(
    '/api/v1/media/:id/timecodes/:timecodeId',
    {
      schema: { params: timecodeParams, body: mediaTimecodeUpdateInput },
      config: {
        permissions: ['player:view'],
        audit: { action: 'media.timecode.update', resource: 'media_timecode' },
      },
    },
    async (req, reply) => {
      const existing = await loadEditableTimecode(req, reply, req.params);
      if (!existing) return reply;

      const [updated] = await app.db
        .update(mediaTimecodes)
        .set({
          ...(req.body.offset_seconds !== undefined
            ? { offsetSeconds: req.body.offset_seconds }
            : {}),
          ...(req.body.note !== undefined ? { note: req.body.note } : {}),
        })
        .where(eq(mediaTimecodes.id, existing.id))
        .returning();
      if (!updated) return reply.code(404).send({ error: 'timecode_not_found' });

      const viewer = viewerOf(req);
      const response = serializeMediaTimecode(updated, viewer);
      req.auditSnapshots = {
        targetId: updated.id,
        before: serializeMediaTimecode(existing, viewer),
        after: response,
        context: { media_id: updated.mediaFileId },
      };
      return response;
    },
  );

  fast.delete(
    '/api/v1/media/:id/timecodes/:timecodeId',
    {
      schema: { params: timecodeParams },
      config: {
        permissions: ['player:view'],
        audit: { action: 'media.timecode.delete', resource: 'media_timecode' },
      },
    },
    async (req, reply) => {
      const existing = await loadEditableTimecode(req, reply, req.params);
      if (!existing) return reply;

      await app.db.delete(mediaTimecodes).where(eq(mediaTimecodes.id, existing.id));

      req.auditSnapshots = {
        targetId: existing.id,
        before: serializeMediaTimecode(existing, viewerOf(req)),
        context: { media_id: existing.mediaFileId },
      };
      return { ok: true };
    },
  );
};

export default mediaTimecodesRoutes;
