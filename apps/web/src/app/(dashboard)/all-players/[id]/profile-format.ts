import type { ActiveBan } from '@/lib/data/dto';
import type { ActionView } from '@/lib/data/moderation';
import { actionResultNote, moderationActionLabel } from '@/lib/moderation-actions';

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

export type TagTone = 'ban' | 'banOff' | 'ok' | 'tk' | 'off';

/**
 * The event pill of a journal row. A ban is red only while it binds (its `ban_id` is among the
 * dossier's active bans); a lifted or expired one turns into the muted «Бан». Unbans are green;
 * everything else is a grey pill.
 */
export function activityTag(
  action: Pick<ActionView, 'kind' | 'ban_id' | 'reverted_at'>,
  activeBanIds: ReadonlySet<number>,
): { label: string; tone: TagTone } {
  if (action.kind === 'ban') {
    const binds = action.ban_id !== null && activeBanIds.has(action.ban_id) && !action.reverted_at;
    return { label: 'Бан', tone: binds ? 'ban' : 'banOff' };
  }
  if (action.kind === 'unban') return { label: 'Разбан', tone: 'ok' };
  return { label: moderationActionLabel(action.kind), tone: 'off' };
}

/**
 * The muted tail of a journal row: the reason or message, the server, a command that did not
 * go through, and a revert with its reason.
 */
export function activityDetails(
  action: Pick<ActionView, 'kind' | 'text' | 'result' | 'reverted_at' | 'revert_reason'>,
  serverName: string | null,
): string {
  const parts: string[] = [];
  if (action.text) parts.push(action.kind === 'unban' ? `причина: ${action.text}` : action.text);
  if (serverName) parts.push(serverName);
  const failed = actionResultNote(action.result);
  if (failed) parts.push(failed);
  if (action.reverted_at) {
    parts.push(action.revert_reason ? `отменено: ${action.revert_reason}` : 'отменено');
  }
  return parts.join(' · ');
}

/**
 * The red line under the name while a ban binds: `Забанен до ДД.ММ · причина`
 * (`навсегда` for a permanent one) from the dossier's active bans, newest first;
 * `null` when none binds or the caller may not read bans (`null` list).
 */
export function activeBanLine(
  bans: readonly ActiveBan[] | null,
  now: Date = new Date(),
): { text: string; banId: number } | null {
  const active = bans?.[0];
  if (!active) return null;
  const until = active.expires_at ? `до ${fmtShortDate(active.expires_at, now)}` : 'навсегда';
  return {
    text: `Забанен ${until}${active.reason ? ` · ${active.reason}` : ''}`,
    banId: active.id,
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
