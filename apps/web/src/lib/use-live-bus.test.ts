// @vitest-environment happy-dom
import { renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

const onStateChange = vi.fn(() => () => {});
const subscribe = vi.fn(() => () => {});
vi.mock('./live-bus', () => ({
  getLiveBus: () => ({ onStateChange, state: () => 'open', subscribe }),
}));

import { useLiveBusState, useLiveSubscription } from './use-live-bus';

describe('use-live-bus exports', () => {
  it('useLiveSubscription is a function', () => {
    expect(typeof useLiveSubscription).toBe('function');
  });
});

describe('useLiveSubscription', () => {
  it('subscribes to the type by default', () => {
    subscribe.mockClear();
    renderHook(() => useLiveSubscription('combat.event', () => {}));
    expect(subscribe).toHaveBeenCalledTimes(1);
    expect(subscribe).toHaveBeenCalledWith(expect.any(Function), 'combat.event');
  });

  it('stays unsubscribed while disabled and subscribes once enabled', () => {
    subscribe.mockClear();
    const handler = () => {};
    const { rerender } = renderHook(
      ({ enabled }: { enabled: boolean }) => useLiveSubscription('combat.event', handler, enabled),
      { initialProps: { enabled: false } },
    );
    expect(subscribe).not.toHaveBeenCalled();
    rerender({ enabled: true });
    expect(subscribe).toHaveBeenCalledTimes(1);
  });
});

describe('useLiveBusState', () => {
  it('returns the bus state', () => {
    const { result } = renderHook(() => useLiveBusState());
    expect(result.current).toBe('open');
  });

  it('subscribes once across re-renders', () => {
    onStateChange.mockClear();
    const { rerender } = renderHook(() => useLiveBusState());
    rerender();
    rerender();
    expect(onStateChange).toHaveBeenCalledTimes(1);
  });
});
