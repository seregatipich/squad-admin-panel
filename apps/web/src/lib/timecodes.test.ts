import { describe, expect, it, vi } from 'vitest';
import {
  formatTimecode,
  parseTimecode,
  seekAndPlay,
  sortTimecodes,
  toTimecodeOffset,
  validateTimecodeDraft,
} from './timecodes';

describe('formatTimecode', () => {
  it.each([
    [0, '0:00'],
    [5, '0:05'],
    [83.5, '1:23.5'],
    [3723, '1:02:03'],
    [59.9, '0:59.9'],
  ])('formats %s as %s', (seconds, text) => {
    expect(formatTimecode(seconds)).toBe(text);
  });
});

describe('parseTimecode', () => {
  it.each([
    ['83', 83],
    ['83.5', 83.5],
    ['83,5', 83.5],
    ['1:23', 83],
    ['1:23.5', 83.5],
    ['01:02:03', 3723],
    [' 0:05 ', 5],
  ])('parses %j as %s', (text, seconds) => {
    expect(parseTimecode(text)).toBe(seconds);
  });

  it.each(['', 'abc', '1:60', '1:60:00', '1.25', '-5', '1::2', '1:2:3:4'])('rejects %j', (text) => {
    expect(parseTimecode(text)).toBeNull();
  });

  it('round-trips what formatTimecode prints', () => {
    for (const seconds of [0, 7.3, 83.5, 3599.9, 3723]) {
      expect(parseTimecode(formatTimecode(seconds))).toBe(seconds);
    }
  });
});

describe('toTimecodeOffset', () => {
  it('rounds a playback position down to a tenth', () => {
    expect(toTimecodeOffset(12.37)).toBe(12.3);
    expect(toTimecodeOffset(Number.NaN)).toBe(0);
    expect(toTimecodeOffset(-1)).toBe(0);
  });
});

describe('validateTimecodeDraft', () => {
  it('accepts a time within the clip and trims the note', () => {
    expect(validateTimecodeDraft('1:00', '  момент ', 90)).toEqual({
      ok: true,
      draft: { offset_seconds: 60, note: 'момент' },
    });
  });

  it('refuses a time past the end of a clip of known duration', () => {
    expect(validateTimecodeDraft('1:31', 'x', 90)).toEqual({
      ok: false,
      error: 'Таймкод дальше конца видео.',
    });
    expect(validateTimecodeDraft('1:31', 'x', Number.NaN).ok).toBe(true);
  });

  it('refuses an unparsable time, an empty note and an overlong note', () => {
    expect(validateTimecodeDraft('x', 'a', 10).ok).toBe(false);
    expect(validateTimecodeDraft('1', '  ', 10)).toEqual({
      ok: false,
      error: 'Добавьте описание момента.',
    });
    expect(validateTimecodeDraft('1', 'я'.repeat(201), 10).ok).toBe(false);
    expect(validateTimecodeDraft('1', 'я'.repeat(200), 10).ok).toBe(true);
    expect(validateTimecodeDraft('24:00:01', 'x', Number.NaN).ok).toBe(false);
  });
});

describe('sortTimecodes', () => {
  it('orders by offset without mutating the input', () => {
    const input = [{ offset_seconds: 5 }, { offset_seconds: 1 }];
    expect(sortTimecodes(input)).toEqual([{ offset_seconds: 1 }, { offset_seconds: 5 }]);
    expect(input[0]?.offset_seconds).toBe(5);
  });
});

describe('seekAndPlay', () => {
  it('sets currentTime and plays, swallowing a refused autoplay', async () => {
    const play = vi.fn(() => Promise.reject(new Error('NotAllowedError')));
    const video = { currentTime: 0, play } as unknown as HTMLVideoElement;
    seekAndPlay(video, 42.5);
    expect(video.currentTime).toBe(42.5);
    expect(play).toHaveBeenCalledOnce();
    await Promise.resolve();
  });

  it('does nothing without a video', () => {
    expect(() => seekAndPlay(null, 1)).not.toThrow();
  });
});
