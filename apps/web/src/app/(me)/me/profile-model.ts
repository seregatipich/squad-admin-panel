/** Pure helpers of the self-service profile, testable without a DOM. */
import type { AssignmentView } from '@squad/api-client';

/**
 * One or two letters for the avatar placeholder (`/me` has no avatar): the
 * first letters of the first two words, clan tags in brackets dropped. A name
 * that is only a SteamID or `#id` gives `#`.
 */
export function initials(name: string): string {
  const words = name
    .replace(/\[[^\]]*\]|\([^)]*\)/g, ' ')
    .split(/\s+/)
    .map((word) => word.replace(/[^\p{L}\p{N}]/gu, ''))
    .filter((word) => word.length > 0);
  if (words.length === 0 || words.every((word) => /^\d+$/.test(word))) return '#';
  return words
    .slice(0, 2)
    .map((word) => (word[0] ?? '').toLocaleUpperCase('ru'))
    .join('');
}

/** Where a role applies, for the roles list. */
export function roleScope(role: Pick<AssignmentView, 'server_id'>): string {
  return role.server_id === null ? 'Все серверы' : `Сервер ${role.server_id.slice(0, 8)}…`;
}

/** Russian label of a role's kind. */
export function roleKindLabel(role: Pick<AssignmentView, 'role_kind'>): string {
  switch (role.role_kind) {
    case 'staff':
      return 'Состав';
    case 'special':
      return 'Особая роль';
    default: {
      const exhaustive: never = role.role_kind;
      return exhaustive;
    }
  }
}
