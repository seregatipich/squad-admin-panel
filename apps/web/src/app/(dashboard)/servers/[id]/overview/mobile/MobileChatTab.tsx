'use client';

import Link from 'next/link';
import { useState } from 'react';
import { BanNickButton } from '@/components/BannedNameRuleModal';
import { BroadcastComposer } from '@/components/BroadcastComposer';
import { BottomSheet, Button } from '@/components/ui';
import type { ChatMessage } from '@/lib/live-bus';
import { ChatPanel } from '../../ChatPanel';
import { playerHref } from '../../chat-log';

/**
 * Чат на телефоне: строки переносятся, тап открывает действия, объявление
 * стоит под лентой. `onLiveMessage` считает непрочитанные, пока вкладка скрыта.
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
  const [selected, setSelected] = useState<ChatMessage | null>(null);
  const href = selected ? playerHref(selected) : null;

  async function copyMessage() {
    if (!selected) return;
    try {
      await navigator.clipboard.writeText(selected.message);
    } catch {
      // Буфер обмена может быть недоступен.
    }
  }

  return (
    <div className="space-y-3">
      <ChatPanel
        serverId={serverId}
        canBan={canBan}
        variant="stream"
        listClassName="max-h-[calc(100dvh-18rem)]"
        onSelectMessage={setSelected}
        {...(onLiveMessage ? { onLiveMessage } : {})}
      />
      <BroadcastComposer
        serverId={serverId}
        serverName={serverName}
        canChat={canChat}
        fieldId={`server-broadcast-${serverId}`}
      />
      <BottomSheet
        open={selected !== null}
        onOpenChange={(open) => {
          if (!open) setSelected(null);
        }}
        title={selected?.player_name ?? 'Сообщение'}
        description={selected?.message}
      >
        {selected ? (
          <div className="flex flex-col gap-2 pb-2">
            <BanNickButton
              nick={selected.player_name}
              canBan={canBan}
              className="h-11 rounded-ctl border border-crit/60 px-3 text-left text-sm text-crit"
            />
            {href ? (
              <Link href={href} className="rounded-ctl px-3 py-2 text-sm text-accent">
                Открыть игрока
              </Link>
            ) : null}
            <Button variant="ghost" onClick={() => void copyMessage()}>
              Скопировать текст
            </Button>
          </div>
        ) : null}
      </BottomSheet>
    </div>
  );
}
