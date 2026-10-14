// @vitest-environment happy-dom
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { formatSessionDuration, SessionClock } from './SessionClock';

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-07-14T12:00:00.000Z'));
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('formatSessionDuration', () => {
  const startedAt = '2026-07-14T12:00:00.000Z';
  const at = (seconds: number) => new Date(startedAt).getTime() + seconds * 1000;

  it.each([
    [0, '00:00'],
    [5, '00:05'],
    [65, '01:05'],
    [3599, '59:59'],
    [3600, '1:00:00'],
    [3725, '1:02:05'],
    [36_000, '10:00:00'],
  ])('shows %i seconds in session as %s', (seconds, expected) => {
    expect(formatSessionDuration(startedAt, at(seconds))).toBe(expected);
  });

  it('shows zero when the clock is behind the start (skew between server and browser)', () => {
    expect(formatSessionDuration(startedAt, at(-30))).toBe('00:00');
  });

  it('shows a dash for an unparsable timestamp', () => {
    expect(formatSessionDuration('not a date', Date.now())).toBe('—');
  });
});

describe('SessionClock', () => {
  it('ticks every second', () => {
    const { container } = render(<SessionClock startedAt="2026-07-14T11:59:50.000Z" />);
    expect(container.textContent).toBe('00:10');

    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(container.textContent).toBe('00:11');

    act(() => {
      vi.advanceTimersByTime(60_000);
    });
    expect(container.textContent).toBe('01:11');
  });
});
