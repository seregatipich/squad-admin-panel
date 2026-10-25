/** Pure helpers for the self-service page: wire shape, date formatting and error mapping, testable without a DOM. */

/** Body of `GET /api/v1/me/role`: the session's own role and its expiry. */
export interface MeRole {
  role_id: string | null;
  role_name: string | null;
  role_expires_at: string | null;
}

/** Whole days left until `value`, floored at 0; `null` when there is no date. */
export function daysUntil(value: string | null | undefined, now: Date = new Date()): number | null {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return Math.max(0, Math.ceil((date.getTime() - now.getTime()) / 86_400_000));
}

const ERROR_MESSAGES: Record<string, string> = {
  player_not_found: 'Игрок не найден.',
  unauthenticated: 'Сессия истекла — войдите заново.',
};

/**
 * Maps an API error code to a Russian message. Unknown codes fall back to a
 * generic message with the raw code appended, so a new server-side code is
 * still actionable rather than silent.
 */
export function errorMessage(code: string | null | undefined): string {
  if (!code) return 'Не удалось выполнить операцию.';
  return ERROR_MESSAGES[code] ?? `Не удалось выполнить операцию (${code}).`;
}
