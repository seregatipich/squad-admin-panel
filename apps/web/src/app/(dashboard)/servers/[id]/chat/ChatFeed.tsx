'use client';

import { MoreHorizontalIcon } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { BannedNameRuleModal } from '@/components/BannedNameRuleModal';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/shadcn/dropdown-menu';
import { ScrollArea } from '@/components/shadcn/scroll-area';
import { Badge, Button, EmptyState, MegaphoneIcon, Skeleton } from '@/components/ui';
import type { ChatMessage } from '@/lib/live-bus';
import {
  type ChatFilterScope,
  channelMeta,
  type FeedItem,
  feedItemId,
  formatChatTime,
  playerHref,
} from '../chat-log';
import { CHAT_ACTION_LABEL, type ChatActionKind, chatActionKinds } from './chat-actions';

const STUCK_GAP_PX = 48;

export function ChatFeed({
  items,
  loading,
  scope,
  canBan,
  canChat,
  showTime,
  variant,
  stickToken,
  onAction,
  onSelectMessage,
}: {
  items: FeedItem[];
  loading: boolean;
  scope: ChatFilterScope | null;
  canBan: boolean;
  canChat: boolean;
  showTime: boolean;
  variant: 'panel' | 'stream';
  /** Incremented after the operator sends an announcement, to jump back to the latest line. */
  stickToken: number;
  onAction: (kind: ChatActionKind, message: ChatMessage) => void;
  onSelectMessage?: (message: ChatMessage) => void;
}) {
  const listRef = useRef<HTMLDivElement>(null);
  const stuckToBottom = useRef(true);
  const newFromRef = useRef<number | null>(null);
  const [pending, setPending] = useState(0);
  const [dividerAt, setDividerAt] = useState<number | null>(null);
  const lastId = items.at(-1) ? feedItemId(items.at(-1) as FeedItem) : undefined;

  function releaseStuck() {
    stuckToBottom.current = true;
    newFromRef.current = null;
    setPending(0);
    setDividerAt(null);
  }

  function jumpToBottom() {
    const node = listRef.current;
    if (node) node.scrollTop = node.scrollHeight;
    releaseStuck();
  }

  // biome-ignore lint/correctness/useExhaustiveDependencies: a sent announcement must win over a scrolled-up feed
  useEffect(() => {
    if (stickToken === 0) return;
    jumpToBottom();
  }, [stickToken]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: scroll follows the last row id
  useEffect(() => {
    const node = listRef.current;
    if (!node) return;
    if (stuckToBottom.current) {
      node.scrollTop = node.scrollHeight;
      releaseStuck();
      return;
    }
    if (newFromRef.current == null) {
      newFromRef.current = Math.max(0, items.length - 1);
      setDividerAt(newFromRef.current);
    }
    setPending((count) => count + 1);
  }, [lastId]);

  return (
    <div className="relative min-h-0 flex-1">
      <ScrollArea
        className="h-full"
        viewportRef={listRef}
        onViewportScroll={() => {
          const node = listRef.current;
          if (!node) return;
          const atBottom = node.scrollHeight - node.scrollTop - node.clientHeight < STUCK_GAP_PX;
          if (atBottom) {
            if (!stuckToBottom.current || newFromRef.current != null) releaseStuck();
            stuckToBottom.current = true;
            return;
          }
          stuckToBottom.current = false;
        }}
      >
        <div aria-busy={loading} className="px-2 py-2">
          {loading ? (
            <div className="space-y-2 px-1">
              <Skeleton variant="text" count={6} label="Загружаем историю чата" />
            </div>
          ) : (
            <ChatMessageList
              items={items}
              scope={scope}
              canBan={canBan}
              canChat={canChat}
              showTime={showTime}
              variant={variant}
              dividerAt={dividerAt}
              onAction={onAction}
              {...(onSelectMessage ? { onSelectMessage } : {})}
            />
          )}
        </div>
      </ScrollArea>
      {pending > 0 ? (
        <Button
          size="sm"
          className="absolute bottom-3 left-1/2 z-10 -translate-x-1/2"
          onClick={jumpToBottom}
        >
          {`↓ ${pending} новых`}
        </Button>
      ) : null}
    </div>
  );
}

export function ChatMessageList({
  items,
  messages,
  scope = null,
  canBan = false,
  canChat = false,
  showTime = true,
  variant = 'panel',
  dividerAt = null,
  onAction,
  onSelectMessage,
}: {
  /** Preferred. `messages` remains for the list tests that render chat lines only. */
  items?: FeedItem[];
  messages?: ChatMessage[];
  scope?: ChatFilterScope | null;
  canBan?: boolean;
  canChat?: boolean;
  showTime?: boolean;
  variant?: 'panel' | 'stream';
  dividerAt?: number | null;
  onAction?: (kind: ChatActionKind, message: ChatMessage) => void;
  onSelectMessage?: (message: ChatMessage) => void;
}) {
  const rows = items ?? (messages ?? []).map((message): FeedItem => ({ kind: 'chat', message }));
  if (rows.length === 0 && scope !== null) {
    return (
      <EmptyState
        variant="initial"
        title="В этом канале пока нет сообщений"
        description="Новые сообщения канала появятся здесь сами."
      />
    );
  }
  if (rows.length === 0) {
    return (
      <EmptyState
        variant="initial"
        title="Сообщения появятся, когда игроки начнут писать"
        description="Чат читается при работающем сервере и подключённом RCON."
      />
    );
  }
  return (
    <ul className="space-y-0.5">
      {rows.map((item, index) => (
        <FeedRow
          key={feedItemId(item)}
          item={item}
          showDivider={dividerAt === index}
          canBan={canBan}
          canChat={canChat}
          showTime={showTime}
          variant={variant}
          {...(onAction ? { onAction } : {})}
          {...(onSelectMessage ? { onSelectMessage } : {})}
        />
      ))}
    </ul>
  );
}

function FeedRow({
  item,
  showDivider,
  canBan,
  canChat,
  showTime,
  variant,
  onAction,
  onSelectMessage,
}: {
  item: FeedItem;
  showDivider: boolean;
  canBan: boolean;
  canChat: boolean;
  showTime: boolean;
  variant: 'panel' | 'stream';
  onAction?: (kind: ChatActionKind, message: ChatMessage) => void;
  onSelectMessage?: (message: ChatMessage) => void;
}) {
  const divider = showDivider ? <NewDivider /> : null;
  if (item.kind === 'broadcast') {
    return (
      <>
        {divider}
        <BroadcastRow item={item} showTime={showTime} />
      </>
    );
  }
  return (
    <>
      {divider}
      <ChatRow
        message={item.message}
        canBan={canBan}
        canChat={canChat}
        showTime={showTime}
        variant={variant}
        {...(onAction ? { onAction } : {})}
        {...(onSelectMessage ? { onSelectMessage } : {})}
      />
    </>
  );
}

function NewDivider() {
  return (
    <li className="flex items-center gap-2 py-1 text-2xs text-ink-3">
      <span className="h-px flex-1 bg-line" />
      Новые сообщения
      <span className="h-px flex-1 bg-line" />
    </li>
  );
}

function BroadcastRow({
  item,
  showTime,
}: {
  item: Extract<FeedItem, { kind: 'broadcast' }>;
  showTime: boolean;
}) {
  return (
    <li className="my-1 border-l-2 border-accent bg-accent/8 px-2 py-1 text-[13px] leading-5">
      <p className="[overflow-wrap:anywhere]">
        <MegaphoneIcon className="mr-1 inline size-3.5 text-accent" aria-hidden="true" />
        <span className="font-medium text-ink">Объявление</span>
        <span className="text-ink-3"> · {item.author}</span>
        {showTime ? (
          <span className="font-mono text-2xs text-ink-3"> · {formatChatTime(item.ts)}</span>
        ) : null}
      </p>
      <p className="text-ink-2 [overflow-wrap:anywhere]">{item.message}</p>
    </li>
  );
}

function ChatRow({
  message,
  canBan,
  canChat,
  showTime,
  variant,
  onAction,
  onSelectMessage,
}: {
  message: ChatMessage;
  canBan: boolean;
  canChat: boolean;
  showTime: boolean;
  variant: 'panel' | 'stream';
  onAction?: (kind: ChatActionKind, message: ChatMessage) => void;
  onSelectMessage?: (message: ChatMessage) => void;
}) {
  const meta = channelMeta(message.channel);
  const href = playerHref(message);
  const kinds = chatActionKinds(message, { canBan, canChat });
  const [menuOpen, setMenuOpen] = useState(false);
  const [banOpen, setBanOpen] = useState(false);

  function run(kind: ChatActionKind) {
    if (kind === 'copy') {
      void navigator.clipboard.writeText(message.message).catch(() => undefined);
      return;
    }
    if (kind === 'ban') {
      setBanOpen(true);
      return;
    }
    onAction?.(kind, message);
  }
  const line = (
    <span className="min-w-0 text-[13px] leading-5 [overflow-wrap:anywhere]">
      {showTime ? (
        <span className="mr-1.5 font-mono text-2xs text-ink-3">{formatChatTime(message.ts)}</span>
      ) : null}
      <span className="mr-1.5 inline-block align-middle">
        <Badge tone={meta.tone} size="sm" title={message.channel}>
          {meta.label}
        </Badge>
      </span>
      {href && variant === 'panel' ? (
        <Link href={href} className="font-medium text-accent">
          {message.player_name}
        </Link>
      ) : (
        <span className="font-medium text-ink">{message.player_name}</span>
      )}
      <span className="text-ink-3">: </span>
      <span className="text-ink-2">{message.message}</span>
    </span>
  );

  if (variant === 'stream') {
    return (
      <li>
        <button
          type="button"
          onClick={() => onSelectMessage?.(message)}
          className="flex w-full rounded-sm px-1.5 py-0.5 text-left hover:bg-raised/40 pointer-coarse:min-h-10 pointer-coarse:items-center pointer-coarse:py-1.5"
        >
          {line}
        </button>
      </li>
    );
  }

  return (
    <li
      className="group/chat-row flex items-start gap-1 rounded-sm px-1.5 py-0.5 hover:bg-raised/40"
      onContextMenu={
        kinds.length > 0
          ? (event) => {
              event.preventDefault();
              setMenuOpen(true);
            }
          : undefined
      }
    >
      <div className="min-w-0 flex-1">{line}</div>
      {kinds.length > 0 ? (
        <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
          <DropdownMenuTrigger
            aria-label={`Действия: ${message.player_name}`}
            className="inline-flex size-7 shrink-0 items-center justify-center rounded-ctl text-ink-3 opacity-0 hover:bg-raised hover:text-ink focus-visible:opacity-100 group-hover/chat-row:opacity-100"
          >
            <MoreHorizontalIcon className="size-4" aria-hidden="true" />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-52">
            {kinds.map((kind) =>
              kind === 'open' && href ? (
                <DropdownMenuItem key={kind} render={<Link href={href} />}>
                  {CHAT_ACTION_LABEL[kind]}
                </DropdownMenuItem>
              ) : (
                <DropdownMenuItem
                  key={kind}
                  variant={kind === 'ban' ? 'destructive' : 'default'}
                  onClick={() => run(kind)}
                >
                  {CHAT_ACTION_LABEL[kind]}
                </DropdownMenuItem>
              ),
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      ) : null}
      {canBan ? (
        <BannedNameRuleModal
          open={banOpen}
          initial={{ pattern: message.player_name, match_type: 'exact' }}
          onClose={() => setBanOpen(false)}
          onSaved={() => setBanOpen(false)}
        />
      ) : null}
    </li>
  );
}
