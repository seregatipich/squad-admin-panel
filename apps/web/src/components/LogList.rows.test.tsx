// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const rowRenders = vi.hoisted(() => ({ count: 0 }));

// A level badge is rendered once per row render, so its count is the row count.
vi.mock('@/components/ui', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/components/ui')>();
  return {
    ...actual,
    Badge: (props: Parameters<typeof actual.Badge>[0]) => {
      rowRenders.count += 1;
      return actual.Badge(props);
    },
  };
});

import { LogList } from './LogList';

function entry(index: number, ctx?: Record<string, unknown>) {
  return {
    id: `e${index}`,
    ts: Date.parse('2026-07-23T10:00:00.000Z') + index,
    source: 'api',
    level: 'info',
    msg: `запись ${index}`,
    ctx,
  };
}

function stubLogs(first: unknown[], next: unknown[]) {
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string) => {
      const tail = url.includes('after=');
      const entries = tail ? next : first;
      return Promise.resolve(
        new Response(JSON.stringify({ entries, newest_scanned_id: 'cursor' }), { status: 200 }),
      );
    }),
  );
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('LogList rows', () => {
  it('renders only the new rows when a poll prepends entries', async () => {
    vi.useFakeTimers();
    const old = Array.from({ length: 50 }, (_, index) => entry(index + 10));
    stubLogs(old, []);
    render(<LogList servers={[]} canExport={false} />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(rowRenders.count).toBe(50);

    stubLogs(old, [entry(2), entry(1)]);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });

    expect(screen.getByText('запись 1')).toBeInTheDocument();
    expect(rowRenders.count).toBe(52);
  });

  it('renders only the toggled row when a context is expanded', async () => {
    vi.useFakeTimers();
    const entries = [
      entry(1, { attempt: 3 }),
      ...Array.from({ length: 20 }, (_, i) => entry(i + 2)),
    ];
    stubLogs(entries, []);
    render(<LogList servers={[]} canExport={false} />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    const afterLoad = rowRenders.count;

    fireEvent.click(screen.getByRole('button', { name: 'запись 1' }));

    expect(screen.getByText(/"attempt": 3/)).toBeInTheDocument();
    expect(rowRenders.count).toBe(afterLoad + 1);
  });
});
