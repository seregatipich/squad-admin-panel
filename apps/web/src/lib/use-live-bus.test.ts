// @vitest-environment happy-dom
import type { WsSubscription } from '@squad/api-client';
import { act, renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

const onStateChange = vi.fn(() => () => {});
const subscribe = vi.fn(() => () => {});
const subscribeChannel = vi.fn<(target: unknown, cb: (frame: unknown) => void) => () => void>(
  () => () => {},
);
vi.mock('./live-bus', () => ({
  getLiveBus: () => ({ onStateChange, state: () => 'open', subscribe, subscribeChannel }),
}));

import { useLiveBusState, useLiveChannel, useLiveSubscription } from './use-live-bus';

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

describe('useLiveChannel', () => {
  it('subscribes to the channel and unsubscribes on unmount', () => {
    subscribeChannel.mockClear();
    const release = vi.fn();
    subscribeChannel.mockReturnValue(release);
    const { unmount } = renderHook(() =>
      useLiveChannel({ channel: 'chat', server_id: 'srv-1' }, () => {}),
    );
    expect(subscribeChannel).toHaveBeenCalledTimes(1);
    expect(subscribeChannel).toHaveBeenCalledWith(
      { channel: 'chat', server_id: 'srv-1' },
      expect.any(Function),
    );
    unmount();
    expect(release).toHaveBeenCalledTimes(1);
  });

  it('stays unsubscribed while disabled or the target is null', () => {
    subscribeChannel.mockClear();
    const initial: { enabled: boolean; target: WsSubscription | null } = {
      enabled: false,
      target: { channel: 'chat', server_id: 'srv-1' },
    };
    const { rerender } = renderHook(
      ({ enabled, target }: { enabled: boolean; target: WsSubscription | null }) =>
        useLiveChannel(target, () => {}, enabled),
      { initialProps: initial },
    );
    expect(subscribeChannel).not.toHaveBeenCalled();
    rerender({ enabled: true, target: null });
    expect(subscribeChannel).not.toHaveBeenCalled();
    rerender({ enabled: true, target: { channel: 'chat', server_id: 'srv-1' } });
    expect(subscribeChannel).toHaveBeenCalledTimes(1);
  });

  it('does not resubscribe when the handler changes, and calls the latest one', () => {
    subscribeChannel.mockClear();
    const calls: string[] = [];
    const { rerender } = renderHook(
      ({ label }: { label: string }) =>
        useLiveChannel({ channel: 'chat', server_id: 'srv-1' }, () => {
          calls.push(label);
        }),
      { initialProps: { label: 'first' } },
    );
    rerender({ label: 'second' });
    expect(subscribeChannel).toHaveBeenCalledTimes(1);
    const firstCall = subscribeChannel.mock.calls[0];
    const listener = firstCall?.[1];
    if (typeof listener !== 'function') throw new Error('missing listener');
    act(() => listener({ type: 'event' }));
    expect(calls).toEqual(['second']);
  });

  it('resubscribes when the server changes', () => {
    subscribeChannel.mockClear();
    const { rerender } = renderHook(
      ({ serverId }: { serverId: string }) =>
        useLiveChannel({ channel: 'chat', server_id: serverId }, () => {}),
      { initialProps: { serverId: 'srv-1' } },
    );
    rerender({ serverId: 'srv-2' });
    expect(subscribeChannel).toHaveBeenCalledTimes(2);
    expect(subscribeChannel.mock.calls.at(1)?.[0]).toEqual({ channel: 'chat', server_id: 'srv-2' });
  });
});
