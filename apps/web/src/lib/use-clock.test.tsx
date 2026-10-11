// @vitest-environment happy-dom
import { act, cleanup, render, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useClock } from './use-clock';

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-10-11T12:00:00.000Z'));
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('useClock', () => {
  it('runs one timer for any number of callers of the same length and stops with the last', () => {
    function Probe() {
      useClock(1000);
      return null;
    }
    const first = render(<Probe />);
    const second = render(<Probe />);
    expect(vi.getTimerCount()).toBe(1);

    first.unmount();
    expect(vi.getTimerCount()).toBe(1);
    second.unmount();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('gives each tick length its own timer', () => {
    renderHook(() => [useClock(1000), useClock(5000)]);
    expect(vi.getTimerCount()).toBe(2);
  });

  it('returns the time of the latest tick and re-renders its callers on it', () => {
    let renders = 0;
    const { result } = renderHook(() => {
      renders += 1;
      return useClock(1000);
    });
    const start = result.current;
    expect(start).toBe(Date.parse('2026-10-11T12:00:00.000Z'));

    for (let tick = 0; tick < 3; tick++) {
      act(() => {
        vi.advanceTimersByTime(1000);
      });
    }

    expect(result.current).toBe(start + 3000);
    expect(renders).toBe(4);
  });

  it('starts from the current time after a period with no caller mounted', () => {
    const first = renderHook(() => useClock(1000));
    first.unmount();

    vi.setSystemTime(new Date('2026-10-11T13:00:00.000Z'));
    const second = renderHook(() => useClock(1000));

    expect(second.result.current).toBe(Date.parse('2026-10-11T13:00:00.000Z'));
  });
});
