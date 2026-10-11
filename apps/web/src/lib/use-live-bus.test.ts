// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react';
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

describe('useLiveSubscription handler identity', () => {
  it('does not resubscribe when the handler changes, and calls the latest one', () => {
    subscribe.mockClear();
    const calls: string[] = [];
    const { rerender } = renderHook(
      ({ label }: { label: string }) =>
        useLiveSubscription('combat.event', () => {
          calls.push(label);
        }),
      { initialProps: { label: 'first' } },
    );
    rerender({ label: 'second' });
    rerender({ label: 'third' });

    expect(subscribe).toHaveBeenCalledTimes(1);
    const listener = (subscribe.mock.calls[0] as unknown as [(event: unknown) => void])[0];
    act(() => listener({ type: 'chat.message' }));
    act(() => listener({ type: 'combat.event' }));
    expect(calls).toEqual(['third']);
  });

  it('resubscribes when the event type changes', () => {
    subscribe.mockClear();
    const { rerender } = renderHook(
      ({ type }: { type: 'combat.event' | 'chat.message' }) => useLiveSubscription(type, () => {}),
      { initialProps: { type: 'combat.event' as 'combat.event' | 'chat.message' } },
    );
    rerender({ type: 'chat.message' });
    expect(subscribe).toHaveBeenCalledTimes(2);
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
