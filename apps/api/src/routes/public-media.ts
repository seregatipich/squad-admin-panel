import { rm } from 'node:fs/promises';
import { mediaFiles, mediaLinks, mediaTimecodes } from '@squad/db/schema';
import {
  MEDIA_UPLOAD_MIME_TYPES,
  type MediaLinkEntityType,
  type MediaTimecodeInput,
  type MediaUploadMimeType,
  publicMediaUploadQuery,
  publicUploadTimecodes,
} from '@squad/shared-types';
import { and, eq, isNull, sql } from 'drizzle-orm';
import type { FastifyPluginAsync } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { v7 as uuidv7 } from 'uuid';
import { hitFixedWindow } from '../lib/fixed-window-rate-limit.js';
import {
  MediaMagicByteMismatchError,
  MediaSizeLimitExceededError,
  storeMediaUpload,
} from '../lib/media-storage.js';
import {
  isUploadTokenRedeemable,
  loadUploadTokenByRaw,
  redeemUploadToken,
} from '../lib/media-upload-tokens.js';
import { auditRequestInTransaction } from '../lib/request-audit.js';

/** Anonymous uploads allowed from one IP per hour before the endpoint answers 429. */
export const PUBLIC_MEDIA_UPLOADS_PER_HOUR = 10;
export const PUBLIC_MEDIA_RATE_LIMIT_PREFIX = 'public-media:upload-rl:';
const RATE_LIMIT_WINDOW_SECONDS = 3600;

/** Audit actor label for uploads that arrive with no panel identity at all. */
const PUBLIC_UPLOAD_ACTOR_LABEL = 'public-upload';

function isUploadMimeType(value: string): value is MediaUploadMimeType {
  return (MEDIA_UPLOAD_MIME_TYPES as readonly string[]).includes(value);
}

/**
 * Parses the optional `timecodes` multipart field (a JSON array, see
 * `publicUploadTimecodes`). An absent or blank field is no timecodes;
 * malformed JSON or an invalid entry is `'invalid'`.
 */
function parseTimecodesField(field: unknown): MediaTimecodeInput[] | 'invalid' {
  const value: unknown = Array.isArray(field) ? field[0] : field;
  if (!value || typeof value !== 'object' || (value as { type?: string }).type !== 'field') {
    return [];
  }
  const raw = String((value as { value: unknown }).value).trim();
  if (raw === '') return [];
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return 'invalid';
  }
  const parsed = publicUploadTimecodes.safeParse(json);
  return parsed.success ? parsed.data : 'invalid';
}

/**
 * Redeeming half of the delegated-upload flow. Deliberately
 * unauthenticated: the one-time token in the query string *is* the credential,
 * so the route never consults `req.user` and works with no cookie at all.
 *
 * Security shape:
 *  - every rejection of a bad, spent, or expired token is the same `410` with
 *    the same body, so the endpoint cannot be used to probe which tokens exist;
 *  - the token is burned only after the bytes are safely on disk, by the
 *    conditional `UPDATE` in `redeemUploadToken`, in the same transaction as
 *    the `media_files`/`media_links` rows and the audit entry — an aborted,
 *    rejected, or unpersisted upload leaves the link usable, while two
 *    concurrent uploads can never both succeed;
 *  - the raw token never reaches the database, the audit trail, the response,
 *    or the request logs (`redactSensitiveUrl` in `lib/logger.ts` masks
 *    `?token=`); the stored row records only `upload_token_id`.
 *
 * A video upload may carry timecodes in an optional `timecodes` multipart field
 * sent before the file (a JSON array of `{ offset_seconds, note }`, at most
 * 50): `400 invalid_timecodes` when malformed, `422 timecodes_require_video`
 * on an image. They are stored in the same transaction, without an author.
 *
 * The per-IP limiter is a Redis fixed window ({@link hitFixedWindow}) rather
 * than the declarative `@fastify/rate-limit` config, because that plugin is
 * not registered in the integration harness and a declarative limit would
 * therefore be untestable. It fails closed: while Redis cannot count the
 * upload the route answers `503 rate_limit_unavailable` instead of accepting
 * it unmetered.
 */
const publicMediaRoutes: FastifyPluginAsync = async (app) => {
  const fast = app.withTypeProvider<ZodTypeProvider>();

  fast.post(
    '/api/v1/public/media',
    {
      schema: { querystring: publicMediaUploadQuery },
      config: { audit: { action: 'media.public_upload', resource: 'media_file' }, public: true },
    },
    async (req, reply) => {
      const verdict = await hitFixedWindow(
        app.redis,
        `${PUBLIC_MEDIA_RATE_LIMIT_PREFIX}${req.ip}`,
        PUBLIC_MEDIA_UPLOADS_PER_HOUR,
        RATE_LIMIT_WINDOW_SECONDS,
      );
      if (verdict === 'unavailable') {
        return reply.code(503).send({ error: 'rate_limit_unavailable' });
      }
      if (verdict === 'limited') return reply.code(429).send({ error: 'rate_limited' });

      const token = await loadUploadTokenByRaw(app.db, req.query.token);
      if (!token || !isUploadTokenRedeemable(token)) {
        return reply.code(410).send({ error: 'token_used_or_expired' });
      }

      if (!req.isMultipart()) return reply.code(400).send({ error: 'expected_multipart' });
      const filePart = await req.file();
      if (!filePart) return reply.code(400).send({ error: 'missing_file' });

      if (!isUploadMimeType(filePart.mimetype)) {
        filePart.file.resume();
        return reply
          .code(415)
          .send({ error: 'unsupported_media_type', mime_type: filePart.mimetype });
      }
      const mimeType = filePart.mimetype;

      const timecodes = parseTimecodesField(filePart.fields.timecodes);
      if (timecodes === 'invalid') {
        filePart.file.resume();
        return reply.code(400).send({ error: 'invalid_timecodes' });
      }
      const kind = mimeType.startsWith('video/') ? 'video' : 'image';
      if (timecodes.length > 0 && kind !== 'video') {
        filePart.file.resume();
        return reply.code(422).send({ error: 'timecodes_require_video', kind });
      }

      const id = uuidv7();
      let stored: Awaited<ReturnType<typeof storeMediaUpload>>;
      try {
        stored = await storeMediaUpload({
          baseDir: app.config.MEDIA_STORAGE_DIR,
          id,
          mimeType,
          source: filePart.file,
          maxBytes: token.maxSizeBytes,
        });
      } catch (err) {
        if (err instanceof MediaMagicByteMismatchError) {
          return reply.code(400).send({ error: 'magic_byte_mismatch' });
        }
        if (err instanceof MediaSizeLimitExceededError) {
          return reply.code(413).send({ error: 'file_too_large' });
        }
        throw err;
      }

      // Redemption, the dedup lookup, both inserts and the audit row commit as
      // one transaction: if any of them fails the token is not burned and the
      // freshly written file is removed, so the sender can simply retry.
      const targetType = token.targetEntityType as MediaLinkEntityType | null;
      let persisted: { claimed: false } | { claimed: true; dedupPath: string | null | undefined };
      try {
        persisted = await app.db.transaction(async (tx) => {
          if (!(await redeemUploadToken(tx, token.id))) return { claimed: false } as const;

          // Same content-hash dedup as the authenticated upload route:
          // identical bytes reuse the existing storage_path instead of being
          // written twice.
          const existing = await tx
            .select({ storagePath: mediaFiles.storagePath })
            .from(mediaFiles)
            .where(and(eq(mediaFiles.sha256, stored.sha256), isNull(mediaFiles.deletedAt)))
            .limit(1);
          let dedupPath = existing[0]?.storagePath;
          if (dedupPath) {
            // Same per-storage_path lock `softDeleteMedia` takes, then
            // re-check the row is still live: a concurrent delete could
            // otherwise remove the bytes this row is about to reference.
            await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${dedupPath}))`);
            const stillLive = await tx
              .select({ id: mediaFiles.id })
              .from(mediaFiles)
              .where(and(eq(mediaFiles.storagePath, dedupPath), isNull(mediaFiles.deletedAt)))
              .limit(1);
            if (stillLive.length === 0) dedupPath = null;
          }

          await tx.insert(mediaFiles).values({
            id,
            uploaderPlayerId: null,
            uploadTokenId: token.id,
            kind,
            originalFilename: filePart.filename,
            mimeType,
            sizeBytes: stored.sizeBytes,
            sha256: stored.sha256,
            storagePath: dedupPath ?? stored.relativePath,
            externalUrl: null,
            title: null,
            description: null,
          });

          if (timecodes.length > 0) {
            await tx.insert(mediaTimecodes).values(
              timecodes.map((timecode) => ({
                id: uuidv7(),
                mediaFileId: id,
                offsetSeconds: timecode.offset_seconds,
                note: timecode.note,
                createdByPlayerId: null,
              })),
            );
          }

          if (targetType && token.targetEntityId) {
            await tx.insert(mediaLinks).values({
              id: uuidv7(),
              mediaId: id,
              entityType: targetType,
              entityId: token.targetEntityId,
              linkedByPlayerId: token.issuedByPlayerId,
            });
          }

          req.auditSnapshots = {
            targetId: id,
            actor: { kind: 'system', label: PUBLIC_UPLOAD_ACTOR_LABEL },
            after: {
              id,
              upload_token_id: token.id,
              size_bytes: stored.sizeBytes,
              mime_type: mimeType,
              target_entity_type: targetType,
              target_entity_id: token.targetEntityId,
            },
            context: {
              token_id: token.id,
              deduped: Boolean(dedupPath),
              timecodes: timecodes.length,
            },
          };
          reply.code(201);
          await auditRequestInTransaction(tx, req, reply);
          return { claimed: true, dedupPath } as const;
        });
      } catch (err) {
        await rm(stored.absolutePath, { force: true });
        throw err;
      }

      if (!persisted.claimed) {
        await rm(stored.absolutePath, { force: true });
        return reply.code(410).send({ error: 'token_used_or_expired' });
      }
      if (persisted.dedupPath) await rm(stored.absolutePath, { force: true });

      app.liveBus.publish({
        type: 'media.uploaded',
        ts: new Date().toISOString(),
        data: {
          player_id: token.issuedByPlayerId,
          media_id: id,
          token_id: token.id,
          target_entity_type: targetType,
          target_entity_id: token.targetEntityId,
        },
      });

      reply.code(201);
      // Deliberately minimal: an anonymous uploader learns nothing about the
      // panel beyond the fact that their file landed.
      return { ok: true, media_id: id };
    },
  );
};

export default publicMediaRoutes;
