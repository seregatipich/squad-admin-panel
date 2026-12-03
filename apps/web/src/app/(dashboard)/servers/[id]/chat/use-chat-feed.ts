'use client';

import { useCallback, useMemo, useState } from 'react';
import { listChat } from '@/lib/data/chat';
import type { ChatDto } from '@/lib/data/dto';
import { playerNames } from '@/lib/data/players';
import type { PlayerId } from '@/lib/ids';
import type { ChatMessage, LiveEvent } from '@/lib/live-bus';
import { useLiveSubscription } from '@/lib/use-live-bus';
import { usePolledResource } from '@/lib/use-polled-resource';
import {
  appendFeedItem,
  CHAT_HISTORY_LIMIT,
  type ChatAuthorNames,
  type ChatFilterScope,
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
 * Archive page plus the live buffer, both narrowed to the chosen channel on render, so a
 * channel change needs no new request and keeps the lines that arrived meanwhile. A local
 * announcement is a live row until a later archive read is newer than it.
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

  const onChat = useCallback(
    (event: Extract<LiveEvent, { type: 'chat.message' }>) => {
      setLiveItems((prev) =>
        appendFeedItem(prev, { kind: 'chat', message: event.data }, { serverId }),
      );
      if (isInChannel(event.data, scope)) onLiveMessage?.(event.data);
    },
    [serverId, scope, onLiveMessage],
  );
  useLiveSubscription('chat.message', onChat);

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
