'use client';

import type { ChatMessage } from '@/lib/live-bus';
import { ChatPanel } from '../../ChatPanel';

/**
 * Phone chat: the feed fills the tab and the announcement field stays above the tab bar.
 * `onLiveMessage` counts unread lines while the tab is hidden.
 */
export function MobileChatTab({
  serverId,
  serverName,
  canBan,
  canChat,
  onLiveMessage,
}: {
  serverId: string;
  serverName: string;
  canBan: boolean;
  canChat: boolean;
  onLiveMessage?: (message: ChatMessage) => void;
}) {
  return (
    <ChatPanel
      serverId={serverId}
      serverName={serverName}
      canBan={canBan}
      canChat={canChat}
      variant="stream"
      className="h-[calc(100dvh-16rem)]"
      {...(onLiveMessage ? { onLiveMessage } : {})}
    />
  );
}
