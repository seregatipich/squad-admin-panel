// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatMessage, LiveEvent } from '@/lib/live-bus';
import { json } from '@/test-support';
import { CHAT_LOG_CAP } from './chat-log';

type ChatHandler = (event: Extract<LiveEvent, { type: 'chat.message' }>) => void;

let chatHandler: ChatHandler | null = null;

vi.mock('@/lib/use-live-bus', () => ({
  useLiveBusState: () => 'open',
  useLiveSubscription: (type: string, handler: ChatHandler) => {
    if (type === 'chat.message') chatHandler = handler;
  },
}));

import { ChatPanel } from './ChatPanel';

function message(seq: number): ChatMessage {
  return {
    id: `msg-${seq}`,
    server_id: 'srv-1',
    channel: 'ChatAll',
    player_name: `Игрок${seq}`,
    player_id: null,
    steam_id64: null,
    eos_id: null,
    source: 'log',
    message: `Сообщение ${seq}`,
    ts: new Date(2026, 0, 1, 0, 0, seq).toISOString(),
  };
}

function chatEvent(seq: number): Extract<LiveEvent, { type: 'chat.message' }> {
  return { type: 'chat.message', ts: new Date().toISOString(), data: message(seq) };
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
  chatHandler = null;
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
      for (let seq = 1; seq <= CHAT_LOG_CAP; seq += 1) chatHandler?.(chatEvent(seq));
    });
    expect(list.querySelectorAll('li').length).toBe(CHAT_LOG_CAP);

    // Each message gets its own `act` (batching would mask the bug). The buffer is capped, so
    // messages.length stops changing; the autoscroll effect must key off the last message id.
    for (let seq = CHAT_LOG_CAP + 1; seq <= CHAT_LOG_CAP + 3; seq += 1) {
      list.scrollTop = 0;
      act(() => {
        chatHandler?.(chatEvent(seq));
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
      chatHandler?.(chatEvent(1));
    });
    list.scrollTop = 0;
    fireEvent.scroll(list);
    act(() => {
      chatHandler?.(chatEvent(2));
    });

    expect(screen.getByText('Новые сообщения')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '↓ 1 новых' })).toBeInTheDocument();
  });
});
