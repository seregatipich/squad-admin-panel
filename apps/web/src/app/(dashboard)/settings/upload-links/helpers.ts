import type { UploadTokenRequest } from '@/lib/data/media-tokens';
import type { MediaEntityType } from '@/lib/data/media-upload';
import { parseWholeNumber } from '../../servers/form-numbers';

/** `EntityType` of the backend (`media/types.rs:12-22`) with the names the operator knows. */
export const ENTITY_OPTIONS: readonly { value: MediaEntityType; label: string }[] = [
  { value: 'report', label: 'Жалоба' },
  { value: 'ban', label: 'Бан' },
  { value: 'note', label: 'Заметка' },
  { value: 'player', label: 'Игрок' },
  { value: 'moderation_action', label: 'Модерационное действие' },
];

/** Screen texts of codes `POST /media/upload-tokens` answers (`service.rs:538`). */
export const UPLOAD_LINK_ERRORS: Record<string, string> = {
  unknown_entity: 'Объекта с таким номером нет: проверьте тип и номер.',
};

export interface UploadLinkForm {
  entityType: MediaEntityType;
  entityId: string;
}

export const EMPTY_UPLOAD_LINK_FORM: UploadLinkForm = { entityType: 'report', entityId: '' };

/** The body of the request, or the Russian reason the form is not ready (`entity_id` is an `i64`). */
export function uploadTokenBody(
  form: UploadLinkForm,
): { ok: true; body: UploadTokenRequest } | { ok: false; error: string } {
  const id = parseWholeNumber(form.entityId, 'Номер', 1, Number.MAX_SAFE_INTEGER);
  if (!id.ok) return { ok: false, error: id.message };
  return { ok: true, body: { entity_type: form.entityType, entity_id: id.value } };
}
