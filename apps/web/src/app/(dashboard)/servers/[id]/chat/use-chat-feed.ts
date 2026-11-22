'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { isRecord } from '@/lib/json-guards';
import type { ChatMessage, LiveEvent } from '@/lib/live-bus';
import { useLiveSubscription } from '@/lib/use-live-bus';
import { useApiResource } from '@/lib/use-polled-resource';
import type { ChatApiItem } from '../../../chat/helpers';
import {
  appendFeedItem,
  type ChatFilterScope,
  chatHistoryPath,
  type FeedItem,
  historyToFeed,
  isInChannel,
  mergeHistoryWithLive,
} from '../chat-log';

interface ChatHistoryBody {
  items: ChatApiItem[];
}

function parseHistory(body: unknown): ChatHistoryBody | null {
  return isRecord(body) && Array.isArray(body.items)
    ? { items: body.items as ChatApiItem[] }
    : null;
}

/**
 * Archive page plus the live buffer. A channel change drops the buffer: the new page already
 * contains what the server stored. A local announcement is a live row until a later archive
 * read is newer than it.
 */
export function useChatFeed(
  serverId: string,
  scope: ChatFilterScope | null,
  onLiveMessage?: (message: ChatMessage) => void,
) {
  const [liveItems, setLiveItems] = useState<FeedItem[]>([]);
  const history = useApiResource<ChatHistoryBody>(chatHistoryPath(serverId, scope), {
    parse: parseHistory,
  });

  const scopeKey = scope ?? '*';
  const seenScope = useRef(scopeKey);
  useEffect(() => {
    if (seenScope.current === scopeKey) return;
    seenScope.current = scopeKey;
    setLiveItems([]);
  }, [scopeKey]);

  const onChat = useCallback(
    (event: Extract<LiveEvent, { type: 'chat.message' }>) => {
      if (!isInChannel(event.data, scope)) return;
      setLiveItems((prev) =>
        appendFeedItem(prev, { kind: 'chat', message: event.data }, { serverId }),
      );
      onLiveMessage?.(event.data);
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
    () => mergeHistoryWithLive(historyToFeed(history.data?.items ?? []), liveItems),
    [history.data, liveItems],
  );

  return { items, history, pushLocalBroadcast };
}
