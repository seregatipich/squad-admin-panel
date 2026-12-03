'use client';

import type { ChatMessage } from '@/lib/live-bus';
import { ChatPanel } from '../../ChatPanel';

/**
 * Phone chat: the feed fills the tab and the announcement field stays above the tab bar.
 * Height = viewport − the page header above the chat (~15rem) − the tab bar (3rem + 1px border)
 * − the safe area, so the composer and its «0/300» counter end above the bar.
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
      className="h-[calc(100dvh-18rem-1px-env(safe-area-inset-bottom))]"
      {...(onLiveMessage ? { onLiveMessage } : {})}
    />
  );
}
