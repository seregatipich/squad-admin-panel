import { BULK_MAX, type BulkResult, type MemberRecord } from '@/lib/data/roles';

export const PAGE_LIMIT = 50;

const STEAM_ID = /^7656\d{13}$/;
const EOS_ID = /^[0-9a-f]{32}$/i;

export type ImportParse = { ok: true; members: MemberRecord[] } | { ok: false; error: string };

/**
 * The text of the import box as members: the export format (`{"members": [...]}`), a bare JSON array of
 * records, or one SteamID64 / EOS ID per line. At most {@link BULK_MAX} (`roles/service.rs:29`).
 */
export function parseImport(text: string): ImportParse {
  const trimmed = text.trim();
  if (!trimmed)
    return {
      ok: false,
      error: 'Вставьте список: JSON из экспорта или SteamID64 по одному в строке.',
    };
  let members: MemberRecord[];
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      return { ok: false, error: 'Не удалось разобрать JSON.' };
    }
    const list = Array.isArray(parsed)
      ? parsed
      : typeof parsed === 'object' && parsed !== null && 'members' in parsed
        ? (parsed as { members: unknown }).members
        : null;
    if (!Array.isArray(list) || !list.every((item) => typeof item === 'object' && item !== null)) {
      return { ok: false, error: 'Ожидается массив записей или объект с полем members.' };
    }
    members = list as MemberRecord[];
  } else {
    members = [];
    for (const line of trimmed.split(/\r?\n/)) {
      const id = line.trim();
      if (!id) continue;
      if (STEAM_ID.test(id)) members.push({ steam_id: id });
      else if (EOS_ID.test(id)) members.push({ eos_id: id });
      else return { ok: false, error: `Не похоже на SteamID64 или EOS ID: «${id}».` };
    }
  }
  if (members.length === 0) return { ok: false, error: 'В списке нет ни одного игрока.' };
  if (members.length > BULK_MAX)
    return { ok: false, error: `За раз можно не больше ${BULK_MAX} игроков.` };
  return { ok: true, members };
}

/** Reasons a bulk item was skipped (`roles/types.rs:230`). */
export const SKIP_REASONS: Record<string, string> = {
  own_role: 'нельзя менять свои роли',
  insufficient_rank: 'недостаточно ранга',
  already_assigned: 'уже назначена',
  staff_role_exists: 'у игрока уже есть роль персонала',
  invalid_player: 'игрок не найден',
  unknown_server: 'сервер не найден',
  invalid_expiry: 'срок должен быть в будущем',
  not_found: 'назначение не найдено',
  last_owner: 'последнего владельца снять нельзя',
};

export function describeBulk(result: BulkResult, verb: string): string {
  const base = `${verb}: ${result.applied}.`;
  if (result.skipped.length === 0) return base;
  const reasons = result.skipped
    .slice(0, 5)
    .map((skip) => `${skip.item} — ${SKIP_REASONS[skip.code] ?? skip.code}`)
    .join('; ');
  const more = result.skipped.length > 5 ? ` и ещё ${result.skipped.length - 5}` : '';
  return `${base} Пропущено ${result.skipped.length}: ${reasons}${more}.`;
}
