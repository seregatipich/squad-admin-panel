'use client';

import type { WsServerFrame } from '@squad/api-client';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { listChat } from '@/lib/data/chat';
import type { ChatDto } from '@/lib/data/dto';
import { playerNames } from '@/lib/data/players';
import type { PlayerId } from '@/lib/ids';
import type { ChatMessage } from '@/lib/live-bus';
import { useLiveBusState, useLiveChannel } from '@/lib/use-live-bus';
import { usePolledResource } from '@/lib/use-polled-resource';
import {
  appendFeedItem,
  CHAT_HISTORY_LIMIT,
  type ChatAuthorNames,
  type ChatFilterScope,
  chatMessageFromWsEvent,
  type FeedItem,
  historyToFeed,
  isInChannel,
  mergeHistoryWithLive,
} from '../chat-log';

interface ChatHistory {
  items: readonly ChatDto[];
  names: ChatAuthorNames;
}

/** The newest archive page of one server (`GET /chat`, last 24 h) and its senders' names. */
async function loadHistory(serverId: string, signal: AbortSignal): Promise<ChatHistory> {
  const page = await listChat({ serverId, limit: CHAT_HISTORY_LIMIT }, { signal });
  const ids = page.items.flatMap((item) => (item.player_id === null ? [] : [item.player_id]));
  const names: ReadonlyMap<PlayerId, string | null> = await playerNames(ids);
  return { items: page.items, names };
}

/**
 * Archive page plus the live `GET /ws` `chat` channel, both narrowed to the chosen
 * channel on render, so a channel change needs no new request and keeps the lines
 * that arrived meanwhile. A local announcement is a live row until a later archive
 * read is newer than it.
 *
 * The legacy `chat.message` live-bus frames are not sent by garnison-backend; this
 * hook subscribes to `{ channel: 'chat', server_id }` and maps `CHAT_MESSAGE`
 * event frames. History is re-read after a reconnect, `resync_required`, or a
 * return to a visible tab, to catch lines missed while the socket was down.
 */
export function useChatFeed(
  serverId: string,
  scope: ChatFilterScope | null,
  onLiveMessage?: (message: ChatMessage) => void,
) {
  const [liveItems, setLiveItems] = useState<FeedItem[]>([]);
  // One request per server: the channel is narrowed client-side (no channel filter on `GET /chat`).
  const history = usePolledResource<ChatHistory>(`chat-history:${serverId}`, (signal) =>
    loadHistory(serverId, signal),
  );
  const refreshHistory = history.refresh;

  const onFrame = useCallback(
    (frame: WsServerFrame) => {
      if (frame.type === 'resync_required') {
        if (frame.server_id === serverId) void refreshHistory({ skipIfInFlight: true });
        return;
      }
      if (frame.type !== 'event') return;
      if (frame.event.server_id !== serverId) return;
      const message = chatMessageFromWsEvent(frame.event);
      if (!message) return;
      setLiveItems((prev) => appendFeedItem(prev, { kind: 'chat', message }, { serverId }));
      if (isInChannel(message, scope)) onLiveMessage?.(message);
    },
    [serverId, scope, onLiveMessage, refreshHistory],
  );
  useLiveChannel({ channel: 'chat', server_id: serverId }, onFrame);

  const busState = useLiveBusState();
  const seenOpen = useRef(false);
  useEffect(() => {
    if (busState !== 'open') return;
    if (!seenOpen.current) {
      seenOpen.current = true;
      return;
    }
    void refreshHistory({ skipIfInFlight: true });
  }, [busState, refreshHistory]);

  useEffect(() => {
    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        void refreshHistory({ skipIfInFlight: true });
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, [refreshHistory]);

  const pushLocalBroadcast = useCallback(
    (message: string, requestId: string, author: string) => {
      setLiveItems((prev) =>
        appendFeedItem(
          prev,
          {
            kind: 'broadcast',
            id: `local:${requestId}`,
            ts: new Date().toISOString(),
            author,
            message,
          },
          { serverId },
        ),
      );
    },
    [serverId],
  );

  const items = useMemo(
    () =>
      mergeHistoryWithLive(
        history.data ? historyToFeed(history.data.items, history.data.names, scope) : [],
        liveItems.filter((item) => item.kind !== 'chat' || isInChannel(item.message, scope)),
      ),
    [history.data, liveItems, scope],
  );

  return { items, history, pushLocalBroadcast };
}
