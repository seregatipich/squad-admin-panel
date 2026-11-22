'use client';

import Link from 'next/link';
import { memo, useState } from 'react';
import { BannedNameRuleModal } from '@/components/BannedNameRuleModal';
import { DirectMessageModal, type DirectMessageTarget } from '@/components/DirectMessageModal';
import { BottomSheet, Button, Card, CardHeader, InlineBanner } from '@/components/ui';
import type { ChatMessage } from '@/lib/live-bus';
import { useLiveBusState } from '@/lib/use-live-bus';
import { type ChatFilterScope, playerHref } from '../chat-log';
import { ChannelFilter } from './ChannelFilter';
import { broadcastFieldId, ChatComposer } from './ChatComposer';
import { ChatFeed } from './ChatFeed';
import { ChatHeaderMenu, ChatLiveStatus, useShowChatTime } from './ChatHeader';
import { CHAT_ACTION_LABEL, type ChatActionKind, chatActionKinds } from './chat-actions';
import { useChatFeed } from './use-chat-feed';

export { broadcastFieldId } from './ChatComposer';
export { ChatMessageList } from './ChatFeed';

/**
 * Server chat: archive plus live lines, channel chips, and the announcement field.
 * `stream` is the phone feed: a row opens a sheet instead of a hover menu.
 */
export const ChatPanel = memo(function ChatPanel({
  serverId,
  serverName = '',
  canBan = false,
  canChat = false,
  authorName = 'Вы',
  variant = 'panel',
  className,
  onLiveMessage,
  onSelectMessage,
}: {
  serverId: string;
  serverName?: string;
  canBan?: boolean;
  canChat?: boolean;
  /** Name stamped on an announcement the operator just sent. */
  authorName?: string;
  variant?: 'panel' | 'stream';
  className?: string;
  onLiveMessage?: (message: ChatMessage) => void;
  onSelectMessage?: (message: ChatMessage) => void;
}) {
  const [scope, setScope] = useState<ChatFilterScope | null>(null);
  const [stickToken, setStickToken] = useState(0);
  const [selected, setSelected] = useState<ChatMessage | null>(null);
  const [banName, setBanName] = useState<string | null>(null);
  const [dmTarget, setDmTarget] = useState<DirectMessageTarget | null>(null);
  const [showTime, setShowTime] = useShowChatTime();
  const connected = useLiveBusState() === 'open';
  const { items, history, pushLocalBroadcast } = useChatFeed(serverId, scope, onLiveMessage);
  const historyLoading = history.loading && items.length === 0;

  function handleAction(kind: ChatActionKind, message: ChatMessage) {
    if (kind === 'copy') {
      void navigator.clipboard.writeText(message.message).catch(() => undefined);
      return;
    }
    if (kind === 'ban') {
      setBanName(message.player_name);
      return;
    }
    if (kind === 'message' && message.player_id) {
      setDmTarget({
        serverId,
        serverName,
        playerId: message.player_id,
        playerName: message.player_name,
      });
    }
  }

  const selectedHref = selected ? playerHref(selected) : null;
  const selectedKinds = selected ? chatActionKinds(selected, { canBan, canChat }) : [];

  return (
    <Card
      padding="none"
      as="section"
      className={`flex min-h-0 flex-col overflow-hidden ${className ?? ''}`}
    >
      <CardHeader
        title="Чат сервера"
        actions={
          <span className="flex items-center gap-1.5">
            <ChatLiveStatus connected={connected} />
            <ChatHeaderMenu serverId={serverId} showTime={showTime} onShowTime={setShowTime} />
          </span>
        }
      />
      <ChannelFilter scope={scope} onChange={setScope} />
      {history.error ? (
        <div className="px-3 pt-3">
          <InlineBanner
            tone="warn"
            title="Не удалось загрузить историю чата"
            description="Новые сообщения всё равно приходят в реальном времени."
            action={
              <Button size="sm" onClick={() => void history.refresh()}>
                Повторить
              </Button>
            }
          />
        </div>
      ) : null}
      <ChatFeed
        items={items}
        loading={historyLoading}
        scope={scope}
        canBan={canBan}
        canChat={canChat}
        showTime={showTime}
        variant={variant}
        stickToken={stickToken}
        onAction={handleAction}
        {...(variant === 'stream'
          ? {
              onSelectMessage: (message: ChatMessage) => {
                setSelected(message);
                onSelectMessage?.(message);
              },
            }
          : {})}
      />
      <div
        className={`shrink-0 border-t border-line ${
          variant === 'stream' ? 'pb-[env(safe-area-inset-bottom)]' : ''
        }`}
      >
        <ChatComposer
          serverId={serverId}
          serverName={serverName}
          canChat={canChat}
          fieldId={broadcastFieldId(serverId)}
          largeText={variant === 'stream'}
          onSent={(text, requestId) => {
            pushLocalBroadcast(text, requestId, authorName);
            setStickToken((token) => token + 1);
          }}
        />
      </div>
      <BannedNameRuleModal
        open={banName !== null}
        initial={{ pattern: banName ?? '', match_type: 'exact' }}
        onClose={() => setBanName(null)}
        onSaved={() => setBanName(null)}
      />
      <DirectMessageModal
        target={dmTarget}
        onOpenChange={(open) => {
          if (!open) setDmTarget(null);
        }}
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
            {selectedKinds.map((kind) =>
              kind === 'open' && selectedHref ? (
                <Link
                  key={kind}
                  href={selectedHref}
                  className="rounded-ctl px-3 py-2 text-sm text-accent"
                >
                  {CHAT_ACTION_LABEL[kind]}
                </Link>
              ) : (
                <Button
                  key={kind}
                  variant={kind === 'ban' ? 'destructive' : 'ghost'}
                  className="h-11 justify-start"
                  onClick={() => {
                    handleAction(kind, selected);
                    if (kind !== 'ban') setSelected(null);
                  }}
                >
                  {CHAT_ACTION_LABEL[kind]}
                </Button>
              ),
            )}
          </div>
        ) : null}
      </BottomSheet>
    </Card>
  );
});
