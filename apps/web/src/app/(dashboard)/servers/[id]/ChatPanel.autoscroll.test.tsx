// @vitest-environment happy-dom

import type { WsServerFrame, WsSubscription } from '@squad/api-client';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { json } from '@/test-support';
import { CHAT_LOG_CAP } from './chat-log';

type FrameHandler = (frame: WsServerFrame) => void;

let frameHandler: FrameHandler | null = null;

vi.mock('@/lib/use-live-bus', () => ({
  useLiveBusState: () => 'open',
  useLiveSubscription: () => {},
  useLiveChannel: (_target: WsSubscription, handler: FrameHandler) => {
    frameHandler = handler;
  },
}));

import { ChatPanel } from './ChatPanel';

function chatFrame(seq: number): WsServerFrame {
  return {
    type: 'event',
    event: {
      server_id: 'srv-1',
      id: seq,
      event_at: new Date(2026, 0, 1, 0, 0, seq).toISOString(),
      event_type: 'CHAT_MESSAGE',
      match_id: null,
      payload: {
        data: { channel: 'all', name: `Игрок${seq}`, message: `Сообщение ${seq}` },
        ctx: {},
      },
    },
  };
}

beforeEach(() => {
  vi.stubGlobal(
    'fetch',
    vi.fn(() => Promise.resolve(json({ items: [], next_cursor: null }))),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  frameHandler = null;
});

describe('ChatPanel autoscroll beyond the message cap', () => {
  it('keeps scrolling to the bottom after the 200-message buffer fills (#599)', () => {
    const { container } = render(<ChatPanel serverId="srv-1" />);
    const list = container.querySelector<HTMLDivElement>('.overflow-y-auto');
    if (!list) throw new Error('chat list container not found');

    // scrollHeight tracks rendered text length, so content height keeps changing even once the
    // visible row count is capped at CHAT_LOG_CAP (where a `messages.length`-only dependency goes stale).
    Object.defineProperty(list, 'scrollHeight', {
      configurable: true,
      get(this: HTMLDivElement) {
        return this.textContent?.length ?? 0;
      },
    });

    // Filling the buffer goes in one `act`: a render per message re-renders up to 200 rows each time.
    act(() => {
      for (let seq = 1; seq <= CHAT_LOG_CAP; seq += 1) frameHandler?.(chatFrame(seq));
    });
    expect(list.querySelectorAll('li').length).toBe(CHAT_LOG_CAP);

    // Each message gets its own `act` (batching would mask the bug). The buffer is capped, so
    // messages.length stops changing; the autoscroll effect must key off the last message id.
    for (let seq = CHAT_LOG_CAP + 1; seq <= CHAT_LOG_CAP + 3; seq += 1) {
      list.scrollTop = 0;
      act(() => {
        frameHandler?.(chatFrame(seq));
      });

      expect(list.querySelectorAll('li').length).toBe(CHAT_LOG_CAP);
      expect(list.textContent).toContain(`Сообщение ${seq}`);
      expect(list.scrollTop).toBeGreaterThan(0);
      expect(list.scrollTop).toBe(list.scrollHeight);
    }
    // Rendering 200 rows is CPU-bound, so a loaded CI host can exceed the 5 s default.
  }, 60_000);

  it('marks lines that arrived while the feed was scrolled up', () => {
    const { container } = render(<ChatPanel serverId="srv-1" />);
    const list = container.querySelector<HTMLDivElement>('.overflow-y-auto');
    if (!list) throw new Error('chat list container not found');
    Object.defineProperty(list, 'scrollHeight', { configurable: true, get: () => 400 });
    Object.defineProperty(list, 'clientHeight', { configurable: true, get: () => 100 });

    act(() => {
      frameHandler?.(chatFrame(1));
    });
    list.scrollTop = 0;
    fireEvent.scroll(list);
    act(() => {
      frameHandler?.(chatFrame(2));
    });

    expect(screen.getByText('Новые сообщения')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '↓ 1 новых' })).toBeInTheDocument();
  });
});
