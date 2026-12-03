import { ApiError } from '@/lib/api';
import { backendErrorText } from '@/lib/error-texts';

/**
 * `POST /public/media` (`features/media/routes.rs:113-120`): the file is the raw request body. The method sits
 * next to the path because the api-contract scanner reads it from there (the upload goes through `XMLHttpRequest`).
 */
export const PUBLIC_UPLOAD = { path: '/api/v1/public/media', method: 'POST' } as const;

/** Header of the one-time token (`features/media/service.rs:46`, `UPLOAD_TOKEN_HEADER`). */
export const UPLOAD_TOKEN_HEADER = 'X-Upload-Token';

/** `EntityType::as_str` (`features/media/types.rs:25-31`). */
export type MediaEntityType = 'report' | 'ban' | 'note' | 'player' | 'moderation_action';

/** `EntityRef` (`types.rs:55`). */
export interface MediaEntityRef {
  entity_type: MediaEntityType;
  entity_id: number;
}

/** `Timecode` (`types.rs:62`). */
export interface MediaTimecode {
  at_ms: number;
  label: string;
}

/** `MediaView` (`types.rs:72-100`): the answer of `201` on `POST /public/media`. */
export interface UploadedMedia {
  id: string;
  mime: string;
  size_bytes: number;
  sha256: string;
  original_name: string;
  timecodes: MediaTimecode[];
  links: MediaEntityRef[];
  created_by_player_id: number | null;
  created_by_service_account_id: string | null;
  upload_token_id: string | null;
  created_at: string;
}

/** MIME types the backend identifies from the content (`media/magic.rs:12-23`). */
export const ACCEPTED_UPLOAD_TYPES = [
  'video/mp4',
  'video/webm',
  'image/png',
  'image/jpeg',
  'image/webp',
] as const;

/**
 * URL of a public upload. `PublicUploadQuery` (`types.rs:127`) takes only `name` and denies unknown keys, so the
 * token never goes into the query: it is the {@link UPLOAD_TOKEN_HEADER} header.
 */
export function publicUploadUrl(fileName: string): string {
  return `${PUBLIC_UPLOAD.path}?name=${encodeURIComponent(fileName)}`;
}

/** Texts of this screen for the status without a usable envelope (a proxy page, an empty body). */
const STATUS_TEXTS: Readonly<Record<number, string>> = {
  403: 'Ссылка для загрузки неизвестна, уже использована или устарела. Попросите новую у администратора.',
  413: 'Файл больше допустимого размера.',
  429: 'Слишком много загрузок с этого адреса. Попробуйте позже.',
};

/**
 * Russian text of a failed public upload from its status and body. The backend envelope is flat
 * `{code, message, details, request_id}`; the message is never shown. A `403 invalid_upload_token` means the link is
 * spent, so the uploader is not told about a missing permission.
 */
export function publicUploadErrorMessage(status: number, responseText: string): string {
  const code = new ApiError(PUBLIC_UPLOAD.path, status, responseText).errorBody()?.code;
  if (code !== undefined) return backendErrorText(code);
  return STATUS_TEXTS[status] ?? `Не удалось загрузить файл (код ${status}).`;
}
