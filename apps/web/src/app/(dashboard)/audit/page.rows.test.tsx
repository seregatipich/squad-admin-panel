// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const rowRenders = vi.hoisted(() => ({ count: 0 }));

vi.mock('next/navigation', () => ({
  redirect: vi.fn(),
  useRouter: vi.fn(() => ({ push: vi.fn(), refresh: vi.fn() })),
  usePathname: vi.fn(() => '/audit'),
  useSearchParams: vi.fn(() => new URLSearchParams()),
}));
// Every row renders exactly one DateTime (its clock column), so its count is the row render count.
vi.mock('@/components/ui', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/components/ui')>();
  return {
    ...actual,
    DateTime: (props: Parameters<typeof actual.DateTime>[0]) => {
      rowRenders.count += 1;
      return actual.DateTime(props);
    },
  };
});

import AuditPage from './page';

function entry(index: number) {
  return {
    id: `id-${index}`,
    created_at: '2026-07-23T10:00:00Z',
    actor_kind: 'system',
    actor_player_id: null,
    actor_token_id: null,
    actor_system_label: 'panel',
    action_type: `action.${index}`,
    target_type: 'server',
    target_id: 'srv-1',
    status_code: 200,
    duration_ms: 5,
    context: { index },
    row_hash: 'a'.repeat(64),
    prev_hash: null,
  };
}

function stubAudit(items: unknown[]) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(JSON.stringify({ items }), { status: 200 })),
  );
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('AuditPage rows', () => {
  it('renders only the new rows when a poll prepends entries', async () => {
    vi.useFakeTimers();
    const old = Array.from({ length: 40 }, (_, index) => entry(index + 10));
    stubAudit(old);
    render(<AuditPage />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(rowRenders.count).toBe(40);

    stubAudit([entry(2), entry(1), ...old]);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(6000);
    });

    expect(screen.getByText(/«action 1»/)).toBeInTheDocument();
    expect(rowRenders.count).toBe(42);
  });

  it('renders nothing when a poll returns the same entries', async () => {
    vi.useFakeTimers();
    const items = Array.from({ length: 20 }, (_, index) => entry(index));
    stubAudit(items);
    render(<AuditPage />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    const afterLoad = rowRenders.count;

    await act(async () => {
      await vi.advanceTimersByTimeAsync(18_000);
    });

    expect(rowRenders.count).toBe(afterLoad);
  });

  it('renders only the rows whose details open or close', async () => {
    vi.useFakeTimers();
    stubAudit(Array.from({ length: 20 }, (_, index) => entry(index)));
    render(<AuditPage />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    const afterLoad = rowRenders.count;

    fireEvent.click(screen.getByRole('button', { name: /«action 3»/ }));
    expect(screen.getByText(/"index": 3/)).toBeInTheDocument();
    expect(rowRenders.count).toBe(afterLoad + 1);

    fireEvent.click(screen.getByRole('button', { name: /«action 7»/ }));
    expect(screen.queryByText(/"index": 3/)).not.toBeInTheDocument();
    expect(rowRenders.count).toBe(afterLoad + 3);
  });
});
