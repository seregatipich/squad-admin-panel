import {
  MEDIA_TIMECODE_MAX_OFFSET_SECONDS,
  MEDIA_TIMECODE_NOTE_MAX_LENGTH,
  type MediaTimecodeResponse,
} from '@squad/shared-types';

/** One timecode as `GET /api/v1/media/:id/timecodes` and the player media listing return it. */
export type MediaTimecode = MediaTimecodeResponse;

/** A timecode not stored yet: what the add/edit form and the public upload page hold. */
export interface TimecodeDraft {
  offset_seconds: number;
  note: string;
}

export { MEDIA_TIMECODE_NOTE_MAX_LENGTH };

/** Rounds a playback position down to the tenth of a second a timecode can store. */
export function toTimecodeOffset(seconds: number): number {
  if (!Number.isFinite(seconds) || seconds <= 0) return 0;
  return Math.floor(seconds * 10) / 10;
}

/**
 * Formats an offset as `m:ss` or `h:mm:ss`, with the tenth when it is not zero:
 * `0:05`, `1:23.5`, `1:02:03`.
 */
export function formatTimecode(seconds: number): string {
  const tenths = Math.round(seconds * 10);
  const whole = Math.floor(tenths / 10);
  const fraction = tenths % 10;
  const h = Math.floor(whole / 3600);
  const m = Math.floor((whole % 3600) / 60);
  const s = whole % 60;
  const ss = String(s).padStart(2, '0');
  const clock = h > 0 ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
  return fraction === 0 ? clock : `${clock}.${fraction}`;
}

/**
 * Parses what a user typed as a timecode: seconds (`83`, `83.5`), `m:ss` or
 * `h:mm:ss`, each with an optional single decimal on the seconds, and a comma
 * accepted as the decimal separator. Minutes and seconds after the first part
 * must be below 60.
 *
 * @returns The offset in seconds, or `null` for anything else.
 */
export function parseTimecode(input: string): number | null {
  const text = input.trim().replace(',', '.');
  const match = /^(?:(\d+):)?(?:(\d+):)?(\d+)(?:\.(\d))?$/.exec(text);
  if (!match) return null;
  const [, first, second, secondsPart, tenthPart] = match;
  const parts = [first, second].filter((part): part is string => part !== undefined);
  const seconds = Number(secondsPart);
  if (parts.length > 0 && seconds >= 60) return null;
  if (parts.length === 2 && Number(parts[1]) >= 60) return null;
  let total = seconds;
  if (parts.length === 1) total += Number(parts[0]) * 60;
  if (parts.length === 2) total += Number(parts[0]) * 3600 + Number(parts[1]) * 60;
  return tenthPart === undefined ? total : total + Number(tenthPart) / 10;
}

/** Outcome of {@link validateTimecodeDraft}: the draft to send, or a Russian error caption. */
export type TimecodeDraftCheck = { ok: true; draft: TimecodeDraft } | { ok: false; error: string };

/**
 * Checks the add/edit form before it is sent: the time must parse, stay within
 * the API's bound and, when the video's duration is known, not pass its end;
 * the note must be 1..200 characters after trimming.
 *
 * @param durationSeconds The loaded video's duration; `NaN` or `Infinity` while unknown.
 */
export function validateTimecodeDraft(
  offsetText: string,
  noteText: string,
  durationSeconds: number,
): TimecodeDraftCheck {
  const offset = parseTimecode(offsetText);
  if (offset === null) return { ok: false, error: 'Время в формате 83, 1:23 или 1:02:03.' };
  if (offset > MEDIA_TIMECODE_MAX_OFFSET_SECONDS) {
    return { ok: false, error: 'Таймкод не может быть дальше 24 часов.' };
  }
  if (Number.isFinite(durationSeconds) && offset > durationSeconds) {
    return { ok: false, error: 'Таймкод дальше конца видео.' };
  }
  const note = noteText.trim();
  if (note.length === 0) return { ok: false, error: 'Добавьте описание момента.' };
  if (note.length > MEDIA_TIMECODE_NOTE_MAX_LENGTH) {
    return { ok: false, error: `Описание длиннее ${MEDIA_TIMECODE_NOTE_MAX_LENGTH} символов.` };
  }
  return { ok: true, draft: { offset_seconds: offset, note } };
}

/** Orders timecodes the way the API does: by offset, ties in their current order. */
export function sortTimecodes<T extends { offset_seconds: number }>(timecodes: readonly T[]): T[] {
  return [...timecodes].sort((a, b) => a.offset_seconds - b.offset_seconds);
}

/** Seeks `video` to `seconds` and starts playback; a refused autoplay is ignored. */
export function seekAndPlay(video: HTMLVideoElement | null, seconds: number): void {
  if (!video) return;
  video.currentTime = seconds;
  // Older engines return undefined instead of a promise; a blocked autoplay rejects.
  const playing: Promise<void> | undefined = video.play();
  playing?.catch(() => undefined);
}
