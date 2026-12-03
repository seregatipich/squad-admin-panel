import type { CSSProperties } from 'react';
import type { PlayerId } from '@/lib/ids';
import { isArrayOf, isFiniteNumber, isRecord } from '@/lib/json-guards';

import {
  buildWeekGrid,
  DAY_MS,
  fmtDuration,
  type PresenceSession,
  utcDayKey,
  WEEK_DAYS,
} from '../presence';

/** `OnlineInterval` (`players/types.rs:617`): a session clipped to the period. */
export interface OnlineInterval {
  server_id: string;
  from: string;
  to: string;
}

/** `PlayerOnline`: one compared player's minutes and sessions, oldest first. */
export interface PlayerOnline {
  player_id: PlayerId;
  minutes: number;
  intervals: OnlineInterval[];
}

/** `OnlineOverlap`: a time when at least two compared players were on one server. */
export interface OnlineOverlap {
  server_id: string;
  from: string;
  to: string;
  players: PlayerId[];
}

/** `CompareOnline` — the body of `GET /players/compare-online`. */
export interface CompareOnlineResponse {
  from: string;
  to: string;
  /** In the requested order: this player first, the second one next. */
  players: PlayerOnline[];
  overlaps: OnlineOverlap[];
}

/** `GET /players/compare-online?players=a,b&from&to` (2–10 players, at most 31 days). */
export function compareOnlinePath(a: PlayerId, b: PlayerId, from: string, to: string): string {
  const params = new URLSearchParams();
  params.set('players', `${a},${b}`);
  params.set('from', from);
  params.set('to', to);
  return `/api/v1/players/compare-online?${params.toString()}`;
}

function isInterval(value: unknown): value is OnlineInterval {
  return (
    isRecord(value) &&
    typeof value.server_id === 'string' &&
    typeof value.from === 'string' &&
    typeof value.to === 'string'
  );
}

function isPlayerOnline(value: unknown): value is PlayerOnline {
  return (
    isRecord(value) &&
    isFiniteNumber(value.player_id) &&
    isFiniteNumber(value.minutes) &&
    isArrayOf(value.intervals, isInterval)
  );
}

function isOverlap(value: unknown): value is OnlineOverlap {
  return isInterval(value) && isArrayOf((value as { players?: unknown }).players, isFiniteNumber);
}

/**
 * Validates a decoded `/players/compare-online` body; `null` on shape mismatch so the view
 * reports an error instead of crashing.
 */
export function parseCompareOnlineResponse(json: unknown): CompareOnlineResponse | null {
  if (!isRecord(json)) return null;
  const { from, to, players, overlaps } = json;
  if (typeof from !== 'string' || typeof to !== 'string') return null;
  if (!isArrayOf(players, isPlayerOnline) || players.length < 2) return null;
  if (!isArrayOf(overlaps, isOverlap)) return null;
  return json as unknown as CompareOnlineResponse;
}

/** Backend intervals as week-grid sessions (`buildWeekGrid` reads only the times). */
export function intervalsAsSessions(intervals: readonly OnlineInterval[]): PresenceSession[] {
  return intervals.map((interval, index) => ({
    id: String(index),
    server_id: interval.server_id,
    server_name: null,
    server_slug: null,
    mode: 'online',
    connected_at: interval.from,
    disconnected_at: interval.to,
  }));
}

/** One 1-hour cell of the co-presence week grid. */
export interface CompareCell {
  dayIndex: number;
  hour: number;
  /** Seconds player A was online during this hour. */
  aSeconds: number;
  /** Seconds player B was online during this hour. */
  bSeconds: number;
  /** Seconds both players were online at the same time during this hour. */
  overlapSeconds: number;
}

export interface CompareWeekGrid {
  days: string[];
  cells: CompareCell[][];
}

/**
 * Builds the 7x24 co-presence week grid: each player's online seconds per hour from their
 * intervals, and the shared seconds from the backend's `overlaps` (no client-side intersection).
 */
export function buildCompareWeekGrid(
  data: Pick<CompareOnlineResponse, 'players' | 'overlaps'>,
  weekStartMs: number,
): CompareWeekGrid {
  const [a, b] = data.players;
  const nowMs = weekStartMs + WEEK_DAYS * DAY_MS;
  const gridA = buildWeekGrid(intervalsAsSessions(a?.intervals ?? []), weekStartMs, nowMs);
  const gridB = buildWeekGrid(intervalsAsSessions(b?.intervals ?? []), weekStartMs, nowMs);
  const gridBoth = buildWeekGrid(intervalsAsSessions(data.overlaps), weekStartMs, nowMs);
  const cells: CompareCell[][] = gridA.days.map((_, dayIndex) =>
    Array.from({ length: 24 }, (_, hour) => ({
      dayIndex,
      hour,
      aSeconds: gridA.cells[dayIndex]?.[hour]?.total_seconds ?? 0,
      bSeconds: gridB.cells[dayIndex]?.[hour]?.total_seconds ?? 0,
      overlapSeconds: gridBoth.cells[dayIndex]?.[hour]?.total_seconds ?? 0,
    })),
  );
  return { days: gridA.days, cells };
}

/** Seconds of the backend's overlaps (they do not intersect each other for one server pair). */
export function overlapTotalSeconds(overlaps: readonly OnlineOverlap[]): number {
  return overlaps.reduce(
    (total, overlap) =>
      total + Math.max(0, (Date.parse(overlap.to) - Date.parse(overlap.from)) / 1000),
    0,
  );
}

const PLAYER_A_HEX = '#6c8fa3'; // steel
const PLAYER_B_HEX = '#c99a3e'; // amber
const OVERLAP_HEX = '#5fa377'; // green

function hexWithAlpha(hex: string, alpha: number): string {
  const clamped = Math.max(0, Math.min(1, alpha));
  const byte = Math.round(clamped * 255)
    .toString(16)
    .padStart(2, '0');
  return `${hex}${byte}`;
}

function intensity(seconds: number): number {
  return 0.25 + 0.65 * Math.min(1, seconds / 3600);
}

/**
 * Background for a co-presence cell: emerald stripe when both overlapped, sky (A-only), amber
 * (B-only), or a sky/amber split when both were online that hour but never concurrently.
 */
export function cellStyle(cell: CompareCell): CSSProperties | undefined {
  if (cell.overlapSeconds > 0) {
    const base = hexWithAlpha(OVERLAP_HEX, intensity(cell.overlapSeconds));
    return {
      backgroundColor: base,
      backgroundImage:
        'repeating-linear-gradient(45deg, rgba(255,255,255,0.18) 0, rgba(255,255,255,0.18) 2px, transparent 2px, transparent 6px)',
    };
  }
  if (cell.aSeconds > 0 && cell.bSeconds > 0) {
    return {
      backgroundImage: `linear-gradient(90deg, ${hexWithAlpha(PLAYER_A_HEX, intensity(cell.aSeconds))} 50%, ${hexWithAlpha(PLAYER_B_HEX, intensity(cell.bSeconds))} 50%)`,
    };
  }
  if (cell.aSeconds > 0)
    return { backgroundColor: hexWithAlpha(PLAYER_A_HEX, intensity(cell.aSeconds)) };
  if (cell.bSeconds > 0)
    return { backgroundColor: hexWithAlpha(PLAYER_B_HEX, intensity(cell.bSeconds)) };
  return undefined;
}

export function cellTitle(cell: CompareCell, dayKey: string): string {
  const hourLabel = `${String(cell.hour).padStart(2, '0')}:00`;
  const parts: string[] = [];
  if (cell.overlapSeconds > 0) parts.push(`совместно ${fmtDuration(cell.overlapSeconds)}`);
  if (cell.aSeconds > 0) parts.push(`A: ${fmtDuration(cell.aSeconds)}`);
  if (cell.bSeconds > 0) parts.push(`B: ${fmtDuration(cell.bSeconds)}`);
  if (parts.length === 0) return `${dayKey} ${hourLabel} — нет активности`;
  return `${dayKey} ${hourLabel} — ${parts.join(' · ')}`;
}

/** «Совместный онлайн за период: Xч Yм · совпадений: N» summary line. */
export function summaryLabel(totalSeconds: number, overlapCount: number): string {
  return `Совместный онлайн за период: ${fmtDuration(totalSeconds)} · совпадений: ${overlapCount}`;
}

/** Day-key of the Monday..Sunday(-equivalent) week ending `endDay`, one week earlier. */
export function prevWeekEndDay(endDay: string): string {
  const endMidnight = Date.parse(`${endDay}T00:00:00.000Z`);
  return utcDayKey(endMidnight - WEEK_DAYS * DAY_MS);
}

/** Day-key of the week ending `endDay`, one week later. */
export function nextWeekEndDay(endDay: string): string {
  const endMidnight = Date.parse(`${endDay}T00:00:00.000Z`);
  return utcDayKey(endMidnight + WEEK_DAYS * DAY_MS);
}
