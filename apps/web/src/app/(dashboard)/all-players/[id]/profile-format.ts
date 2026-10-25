import { resolveBanExpiry } from '@squad/shared-config/ban-length';
import { moderationActionLabel } from '@/lib/moderation-actions';

/**
 * Formatting and mapping rules of the player profile page, kept apart from the JSX so they
 * are unit-tested. Dates follow the profile rule: `ДД.ММ` inside the current year, the year
 * appended only for another year.
 */

const pad = (value: number) => String(value).padStart(2, '0');

function parseDate(iso: string | null | undefined): Date | null {
  if (!iso) return null;
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? null : date;
}

/**
 * `ДД.ММ`, or `ДД.ММ.ГГГГ` when the date falls outside the current year (local time).
 *
 * @param iso ISO timestamp; `null`/unparseable gives `—`.
 * @param now Reference time, injectable for tests.
 */
export function fmtShortDate(iso: string | null | undefined, now: Date = new Date()): string {
  const date = parseDate(iso);
  if (!date) return '—';
  const day = `${pad(date.getDate())}.${pad(date.getMonth() + 1)}`;
  return date.getFullYear() === now.getFullYear() ? day : `${day}.${date.getFullYear()}`;
}

/** `ДД.ММ ЧЧ:ММ` with the same year rule as {@link fmtShortDate}. */
export function fmtShortDateTime(iso: string | null | undefined, now: Date = new Date()): string {
  const date = parseDate(iso);
  if (!date) return '—';
  return `${fmtShortDate(iso, now)} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** Whole hours with a space as the thousands separator: `1 240 ч`. */
export function fmtHours(seconds: number | null | undefined): string {
  if (seconds == null || !Number.isFinite(seconds)) return '—';
  const hours = Math.floor(seconds / 3600);
  return `${String(hours).replace(/\B(?=(\d{3})+(?!\d))/g, ' ')} ч`;
}

/** Hours and zero-padded minutes: `1ч 54м`. */
export function fmtHm(seconds: number): string {
  const minutes = Math.max(0, Math.round(seconds / 60));
  return `${Math.floor(minutes / 60)}ч ${pad(minutes % 60)}м`;
}

/**
 * The `flag-icons` class suffix for an ISO 3166-1 alpha-2 code (`ru`), or `null` for anything
 * else, so a malformed value never becomes a class name.
 */
export function flagCode(countryCode: string | null | undefined): string | null {
  if (!countryCode || !/^[A-Za-z]{2}$/.test(countryCode)) return null;
  return countryCode.toLowerCase();
}

/** «ещё N аккаунт(а/ов)» with the Russian plural of «аккаунт». */
export function otherAccountsLabel(count: number): string {
  const mod10 = count % 10;
  const mod100 = count % 100;
  const word =
    mod10 === 1 && mod100 !== 11
      ? 'аккаунт'
      : mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)
        ? 'аккаунта'
        : 'аккаунтов';
  return `ещё ${count} ${word}`;
}

/** `UTC+03:00` from a minute offset. */
export function fmtUtcOffset(offsetMinutes: number): string {
  const sign = offsetMinutes < 0 ? '-' : '+';
  const abs = Math.abs(offsetMinutes);
  return `UTC${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`;
}

/** One piece of a chat line: plain text, or a run matching the search query. */
export interface TextSegment {
  text: string;
  match: boolean;
}

/**
 * Splits `text` into plain and matching runs of `query` (case-insensitive) for `<mark>`.
 * An empty query yields the whole text as one plain run.
 */
export function highlightSegments(text: string, query: string): TextSegment[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return [{ text, match: false }];
  const haystack = text.toLowerCase();
  const segments: TextSegment[] = [];
  let position = 0;
  let index = haystack.indexOf(needle);
  while (index > -1) {
    if (index > position) segments.push({ text: text.slice(position, index), match: false });
    segments.push({ text: text.slice(index, index + needle.length), match: true });
    position = index + needle.length;
    index = haystack.indexOf(needle, position);
  }
  if (position < text.length) segments.push({ text: text.slice(position), match: false });
  return segments;
}

/** Splits a leading `!command` off a chat message so it renders as a mono chip. */
export function splitChatCommand(message: string): { command: string | null; rest: string } {
  const found = /^(![^\s]+)(.*)$/s.exec(message);
  if (!found) return { command: null, rest: message };
  return { command: found[1] ?? null, rest: found[2] ?? '' };
}

/** A row of `GET /api/v1/players/:id/moderation-actions` as the activity card reads it. */
export interface ActivityAction {
  id: string;
  action_type: string;
  reason: string | null;
  context?: Record<string, unknown> | null;
  created_at: string;
  reverted_at: string | null;
  in_force?: boolean | null;
  author:
    | { kind: 'player'; id: string; name: string | null }
    | { kind: 'system'; label: string | null };
}

export type TagTone = 'ban' | 'banOff' | 'ok' | 'tk' | 'off';

const BAN_TYPES = new Set(['ban', 'name_ban', 'ip_ban', 'external_ban.local_ban']);

/**
 * The event pill of an activity row. A ban is red only while it binds; a reverted or expired
 * one turns into the muted «Бан». Unbans are green; everything else is a grey pill.
 */
export function activityTag(action: ActivityAction): { label: string; tone: TagTone } {
  if (BAN_TYPES.has(action.action_type)) {
    return { label: 'Бан', tone: action.in_force ? 'ban' : 'banOff' };
  }
  if (action.action_type === 'unban') return { label: 'Разбан', tone: 'ok' };
  return { label: moderationActionLabel(action.action_type), tone: 'off' };
}

/** Name of whoever issued the action, or the system label. */
export function activityAuthor(action: ActivityAction): string {
  if (action.author.kind === 'player') return action.author.name ?? 'Неизвестный';
  return action.author.label ?? 'Система';
}

/**
 * The muted tail of an activity row: `до ДД.ММ` for a temporary ban, then the reason.
 */
export function activityDetails(action: ActivityAction, now: Date = new Date()): string {
  const parts: string[] = [];
  if (BAN_TYPES.has(action.action_type)) {
    const expiry = resolveBanExpiry(action.context ?? {}, new Date(action.created_at));
    parts.push(expiry ? `до ${fmtShortDate(expiry.toISOString(), now)}` : 'навсегда');
  }
  if (action.reason) {
    parts.push(action.action_type === 'unban' ? `причина: ${action.reason}` : action.reason);
  }
  return parts.join(' · ');
}

/**
 * The red line under the name while a ban binds: `Забанен до ДД.ММ · причина`
 * (`навсегда` for a permanent one); `null` when no ban in the list is in force.
 */
export function activeBanLine(
  actions: ActivityAction[],
  now: Date = new Date(),
): {
  text: string;
  actionId: string;
} | null {
  const active = actions.find((action) => BAN_TYPES.has(action.action_type) && action.in_force);
  if (!active) return null;
  const expiry = resolveBanExpiry(active.context ?? {}, new Date(active.created_at));
  const until = expiry ? `до ${fmtShortDate(expiry.toISOString(), now)}` : 'навсегда';
  return {
    text: `Забанен ${until}${active.reason ? ` · ${active.reason}` : ''}`,
    actionId: active.id,
  };
}

/** One day of `GET /api/v1/players/:id/presence/daily`. */
export interface DailyPresencePoint {
  day: string;
  online_seconds: number;
  boost_seconds: number;
  seed_seconds: number;
}

/**
 * Hours played per day from `from` to `to` inclusive (UTC day keys), with days that have no
 * row filled with zero, so the chart always shows the whole range.
 */
export function dailyHours(
  series: DailyPresencePoint[],
  from: string,
  to: string,
): Array<{ day: string; hours: number }> {
  const byDay = new Map(
    series.map((point) => [
      point.day,
      (point.online_seconds + point.boost_seconds + point.seed_seconds) / 3600,
    ]),
  );
  const result: Array<{ day: string; hours: number }> = [];
  const end = Date.parse(`${to}T00:00:00Z`);
  for (let cursor = Date.parse(`${from}T00:00:00Z`); cursor <= end; cursor += 86_400_000) {
    const day = new Date(cursor).toISOString().slice(0, 10);
    result.push({ day, hours: byDay.get(day) ?? 0 });
  }
  return result;
}

/** Y-axis top of the daily chart: 10 h, or the next even hour above the busiest day. */
export function dailyAxisMax(hours: number[]): number {
  const peak = Math.max(0, ...hours);
  return Math.max(10, Math.ceil(peak / 2) * 2);
}

const WEEKDAYS = ['Вс', 'Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб'];

/** `20.10` for a UTC day key, with the year rule of {@link fmtShortDate}. */
export function fmtDayShort(day: string, now: Date = new Date()): string {
  const date = new Date(`${day}T00:00:00Z`);
  const short = `${pad(date.getUTCDate())}.${pad(date.getUTCMonth() + 1)}`;
  return date.getUTCFullYear() === now.getFullYear() ? short : `${short}.${date.getUTCFullYear()}`;
}

/** `Пн 20.10` for a UTC day key. */
export function fmtDayLabel(day: string, now: Date = new Date()): string {
  return `${WEEKDAYS[new Date(`${day}T00:00:00Z`).getUTCDay()]} ${fmtDayShort(day, now)}`;
}
