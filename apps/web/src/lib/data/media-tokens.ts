/**
 * One-time upload tokens. DTOs are hand-written from garnison-backend `crates/panel/src/features/media`:
 * `types.rs:153-161` (`UploadTokenRequest`, `deny_unknown_fields`: only `entity_type` and `entity_id`),
 * `types.rs:163-176` (`UploadTokenView`), `routes.rs:96-102` (`POST /media/upload-tokens`, `media:write`) and
 * `service.rs:534-572` (`create_token`: `400 unknown_entity` when the entity does not exist, 7 days of validity).
 * The backend has no route to list or revoke tokens, so there is no such call here.
 */
import type { MediaEntityType } from './media-upload';
import { sendJson } from './transport';

/** Body of `POST /media/upload-tokens`. */
export interface UploadTokenRequest {
  entity_type: MediaEntityType;
  entity_id: number;
}

/** `201` of `POST /media/upload-tokens`; `token` is shown only in this answer (`types.rs:163`). */
export interface UploadTokenView {
  id: string;
  /** Value of the `X-Upload-Token` header and the last segment of the `/upload/<token>` link. */
  token: string;
  entity_type: MediaEntityType;
  entity_id: number;
  /** End of validity, RFC 3339. */
  expires_at: string;
}

export function createUploadToken(body: UploadTokenRequest): Promise<UploadTokenView> {
  return sendJson('POST', '/media/upload-tokens', body);
}

/** Link to hand to the uploader: the public page `/upload/[token]` of this panel. */
export function uploadLink(origin: string, token: string): string {
  return `${origin}/upload/${encodeURIComponent(token)}`;
}
