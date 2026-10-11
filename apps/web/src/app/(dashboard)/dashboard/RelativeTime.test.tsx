// @vitest-environment happy-dom
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RelativeTime } from './RelativeTime';

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-10-11T12:00:00.000Z'));
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('RelativeTime', () => {
  it('shares one timer between every label and clears it when the last one unmounts', () => {
    const ts = '2026-10-11T11:59:00.000Z';
    const { unmount } = render(
      <>
        <RelativeTime ts={ts} />
        <RelativeTime ts={ts} />
        <RelativeTime ts={ts} />
      </>,
    );
    expect(vi.getTimerCount()).toBe(1);

    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('moves every label forward on the shared tick', () => {
    render(<RelativeTime ts="2026-10-11T11:59:50.000Z" />);
    expect(screen.getByText('10 с назад')).toBeInTheDocument();

    act(() => {
      vi.advanceTimersByTime(10_000);
    });

    expect(screen.getByText('20 с назад')).toBeInTheDocument();
  });

  it('starts from the current time after a period with no label mounted', () => {
    const first = render(<RelativeTime ts="2026-10-11T11:59:50.000Z" />);
    first.unmount();

    vi.setSystemTime(new Date('2026-10-11T12:10:00.000Z'));
    render(<RelativeTime ts="2026-10-11T12:09:50.000Z" />);

    expect(screen.getByText('10 с назад')).toBeInTheDocument();
  });
});
