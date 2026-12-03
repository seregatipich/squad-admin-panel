// @vitest-environment happy-dom
import type { WsSubscription } from '@squad/api-client';
import { act, renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

const onStateChange = vi.fn(() => () => {});
const subscribeChannel = vi.fn<(target: unknown, cb: (frame: unknown) => void) => () => void>(
  () => () => {},
);
vi.mock('./live-bus', () => ({
  getLiveBus: () => ({ onStateChange, state: () => 'open', subscribeChannel }),
}));

import { useLiveBusState, useLiveChannel } from './use-live-bus';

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
