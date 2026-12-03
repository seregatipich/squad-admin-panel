// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useOverviewTab } from './overview-tabs';

const replace = vi.fn();
let search = '';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace }),
  usePathname: () => '/servers/srv-1',
  useSearchParams: () => new URLSearchParams(search),
}));

beforeEach(() => {
  replace.mockReset();
  search = '';
});

describe('useOverviewTab', () => {
  it('читает вкладку из адреса и пишет её обратно', () => {
    search = 'tab=chat';
    const { result, rerender } = renderHook(() => useOverviewTab({ chat: true, logs: false }));
    expect(result.current[0]).toBe('chat');

    act(() => result.current[1]('map'));
    expect(replace).toHaveBeenCalledWith('/servers/srv-1?tab=map', { scroll: false });

    search = 'tab=logs';
    rerender();
    expect(result.current[0]).toBe('players');
  });

  it('убирает параметр на вкладке игроков', () => {
    search = 'tab=map';
    const { result } = renderHook(() => useOverviewTab({ chat: true, logs: true }));
    act(() => result.current[1]('players'));
    expect(replace).toHaveBeenCalledWith('/servers/srv-1', { scroll: false });
  });

  it('убирает ?tab=logs из адреса у сервера, где логов не бывает, но не пока грузятся права', () => {
    search = 'tab=logs&x=1';
    renderHook(() => useOverviewTab({ chat: true, logs: false }));
    expect(replace).not.toHaveBeenCalled();

    renderHook(() => useOverviewTab({ chat: true, logs: false }, { logs: true }));
    expect(replace).toHaveBeenCalledWith('/servers/srv-1?x=1', { scroll: false });
  });
});
