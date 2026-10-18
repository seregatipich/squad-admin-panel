import { z } from 'zod';

export const MEDIA_UPLOAD_MIME_TYPES = [
  'video/mp4',
  'video/webm',
  'image/png',
  'image/jpeg',
] as const;
export type MediaUploadMimeType = (typeof MEDIA_UPLOAD_MIME_TYPES)[number];

export const mediaKind = z.enum(['video', 'image', 'external_link']);
export type MediaKind = z.infer<typeof mediaKind>;

export const mediaUploadMetadata = z.strictObject({
  title: z.string().trim().min(1).max(200).optional(),
  description: z.string().trim().max(2000).optional(),
});
export type MediaUploadMetadata = z.infer<typeof mediaUploadMetadata>;

/**
 * An external evidence URL. Only `http:`/`https:` are accepted: `z.url()`
 * alone lets `javascript:`, `data:` and `file:` through, and the stored value is
 * rendered as a link by the web UI and served to every API consumer.
 */
export const externalMediaUrl = z
  .url()
  .max(2000)
  .refine((value) => {
    // Zod still runs refinements after a failed `.url()` check.
    try {
      const { protocol } = new URL(value);
      return protocol === 'http:' || protocol === 'https:';
    } catch {
      return false;
    }
  }, 'external_url must be an http(s) URL');

export const mediaLinkInput = z.strictObject({
  external_url: externalMediaUrl,
  title: z.string().trim().min(1).max(200).optional(),
  description: z.string().trim().max(2000).optional(),
});
export type MediaLinkInput = z.infer<typeof mediaLinkInput>;

/**
 * Response shape for a single media file/link row.
 *
 * `upload_token_id` is non-null only for files delivered through a one-time delegated-upload
 * link; together with a null `uploader_player_id` it marks evidence as anonymous/untrusted in the UI.
 */
export const mediaFileResponse = z.strictObject({
  id: z.guid(),
  uploader_player_id: z.guid().nullable(),
  upload_token_id: z.guid().nullable(),
  kind: mediaKind,
  original_filename: z.string(),
  mime_type: z.string(),
  size_bytes: z.number().int().nonnegative(),
  sha256: z.string(),
  external_url: z.string().nullable(),
  title: z.string().nullable(),
  description: z.string().nullable(),
  created_at: z.iso.datetime(),
  deleted_at: z.iso.datetime().nullable(),
});
export type MediaFileResponse = z.infer<typeof mediaFileResponse>;

/** Polymorphic entity kinds a `media_links` row can attach evidence to. */
export const mediaLinkEntityType = z.enum(['player', 'moderation_action', 'match', 'issue']);
export type MediaLinkEntityType = z.infer<typeof mediaLinkEntityType>;

/** Request body for `POST /api/v1/media/:id/links` and query for its `DELETE` counterpart. */
export const mediaLinkAttachInput = z.strictObject({
  entity_type: mediaLinkEntityType,
  entity_id: z.guid(),
});
export type MediaLinkAttachInput = z.infer<typeof mediaLinkAttachInput>;

export const mediaLinkResponse = z.strictObject({
  id: z.guid(),
  media_id: z.guid(),
  entity_type: mediaLinkEntityType,
  entity_id: z.guid(),
  linked_by_player_id: z.guid().nullable(),
  created_at: z.iso.datetime(),
});
export type MediaLinkResponse = z.infer<typeof mediaLinkResponse>;

/** Default lifetime of a delegated upload token: two hours. */
export const MEDIA_UPLOAD_TOKEN_DEFAULT_TTL_SECONDS = 7200;
/** Hard ceiling on a mint-time `expires_in_seconds` — seven days. */
export const MEDIA_UPLOAD_TOKEN_MAX_TTL_SECONDS = 604_800;

/**
 * Request body for `POST /api/v1/media/upload-tokens`.
 *
 * `target_entity_type` and `target_entity_id` must be supplied together or not
 * at all; the pairing is rejected with `400 invalid_target` by the route (and
 * backed by a CHECK constraint on `media_upload_tokens`) rather than encoded
 * here, so the caller gets a stable error code instead of a schema dump.
 * `max_size_bytes` is a request, not a grant — the route clamps it to the
 * server-wide upload cap.
 */
export const mintUploadTokenInput = z.strictObject({
  target_entity_type: mediaLinkEntityType.optional(),
  target_entity_id: z.guid().optional(),
  expires_in_seconds: z
    .number()
    .int()
    .min(60)
    .max(MEDIA_UPLOAD_TOKEN_MAX_TTL_SECONDS)
    .default(MEDIA_UPLOAD_TOKEN_DEFAULT_TTL_SECONDS),
  max_size_bytes: z.number().int().positive().optional(),
});
export type MintUploadTokenInput = z.infer<typeof mintUploadTokenInput>;

/**
 * Response of a successful mint. `token` and the `upload_url` embedding it are
 * returned exactly once — neither is stored, logged, or auditable afterwards.
 */
export const uploadTokenResponse = z.strictObject({
  id: z.guid(),
  token: z.string(),
  upload_url: z.url(),
  expires_at: z.iso.datetime(),
  max_size_bytes: z.number().int().positive(),
  target_entity_type: mediaLinkEntityType.nullable(),
  target_entity_id: z.guid().nullable(),
});
export type UploadTokenResponse = z.infer<typeof uploadTokenResponse>;

export const publicMediaUploadQuery = z.strictObject({ token: z.string().min(1).max(512) });
export type PublicMediaUploadQuery = z.infer<typeof publicMediaUploadQuery>;

/** Longest note a video timecode may carry, in characters (mirrors the `media_timecodes` CHECK). */
export const MEDIA_TIMECODE_NOTE_MAX_LENGTH = 200;
/**
 * Upper bound on a timecode offset: 24 hours. The server never learns a clip's
 * duration, so this only rejects absurd values; the web player additionally
 * refuses an offset past the end of the clip it has loaded.
 */
export const MEDIA_TIMECODE_MAX_OFFSET_SECONDS = 86_400;
/** Most timecodes a delegated (anonymous) upload may carry. */
export const PUBLIC_UPLOAD_MAX_TIMECODES = 50;

/** True when `value` has at most one decimal digit (12, 12.5 — not 12.25). */
function hasAtMostOneDecimal(value: number): boolean {
  const tenths = value * 10;
  return Math.abs(tenths - Math.round(tenths)) < 1e-6;
}

/** Offset into a video in seconds: `>= 0`, at most one decimal, at most {@link MEDIA_TIMECODE_MAX_OFFSET_SECONDS}. */
export const mediaTimecodeOffset = z
  .number()
  .min(0)
  .max(MEDIA_TIMECODE_MAX_OFFSET_SECONDS)
  .refine(hasAtMostOneDecimal, 'offset_seconds allows at most one decimal');

/** Timecode note: trimmed, 1..{@link MEDIA_TIMECODE_NOTE_MAX_LENGTH} characters. */
export const mediaTimecodeNote = z.string().trim().min(1).max(MEDIA_TIMECODE_NOTE_MAX_LENGTH);

/** Request body for `POST /api/v1/media/:id/timecodes`; also one entry of a delegated upload's `timecodes` field. */
export const mediaTimecodeInput = z.strictObject({
  offset_seconds: mediaTimecodeOffset,
  note: mediaTimecodeNote,
});
export type MediaTimecodeInput = z.infer<typeof mediaTimecodeInput>;

/** Request body for `PATCH /api/v1/media/:id/timecodes/:timecodeId`: at least one field. */
export const mediaTimecodeUpdateInput = z
  .strictObject({
    offset_seconds: mediaTimecodeOffset.optional(),
    note: mediaTimecodeNote.optional(),
  })
  .refine(
    (body) => body.offset_seconds !== undefined || body.note !== undefined,
    'at least one of offset_seconds, note is required',
  );
export type MediaTimecodeUpdateInput = z.infer<typeof mediaTimecodeUpdateInput>;

/**
 * The optional `timecodes` multipart field of `POST /api/v1/public/media`: a
 * JSON array of {@link mediaTimecodeInput}, video uploads only.
 */
export const publicUploadTimecodes = z.array(mediaTimecodeInput).max(PUBLIC_UPLOAD_MAX_TIMECODES);

/**
 * One `media_timecodes` row as the API returns it. `can_edit` is computed for the
 * caller: true for the timecode's author and for a `can_manage_media` holder.
 * `created_by_player_id` is null for a timecode an anonymous uploader attached.
 */
export const mediaTimecodeResponse = z.strictObject({
  id: z.guid(),
  media_file_id: z.guid(),
  offset_seconds: z.number().nonnegative(),
  note: z.string(),
  created_by_player_id: z.guid().nullable(),
  created_at: z.iso.datetime(),
  can_edit: z.boolean(),
});
export type MediaTimecodeResponse = z.infer<typeof mediaTimecodeResponse>;
