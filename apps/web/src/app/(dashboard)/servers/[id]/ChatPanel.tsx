'use client';
import Link from 'next/link';
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BanNickButton } from '@/components/BannedNameRuleModal';
import {
  Badge,
  Button,
  Card,
  CardHeader,
  EmptyState,
  InlineBanner,
  SegmentedControl,
  StatusDot,
} from '@/components/ui';
import { isRecord } from '@/lib/json-guards';
import type { ChatMessage, LiveEvent } from '@/lib/live-bus';
import { useLiveBusState, useLiveSubscription } from '@/lib/use-live-bus';
import { useApiResource } from '@/lib/use-polled-resource';
import type { ChatApiItem } from '../../chat/helpers';
import {
  appendChatMessage,
  CHAT_FILTER_SCOPES,
  type ChatFilterScope,
  channelMeta,
  chatHistoryPath,
  formatChatTime,
  historyToMessages,
  isInChannel,
  mergeHistoryWithLive,
  playerHref,
} from './chat-log';

const ALL_CHANNELS = 'all-channels';

/** Названия каналов в переключателе: «Общий» — внутриигровой чат всем, чтобы не путать с «Все каналы». */
const CHANNEL_FILTER_ITEMS = [
  { value: ALL_CHANNELS, label: 'Все каналы' },
  { value: 'all', label: 'Общий' },
  { value: 'team', label: 'Команда' },
  { value: 'squad', label: 'Отряд' },
  { value: 'admin', label: 'Админ' },
] satisfies Array<{ value: ChatFilterScope | typeof ALL_CHANNELS; label: string }>;

interface ChatHistoryBody {
  items: ChatApiItem[];
}

function parseHistory(body: unknown): ChatHistoryBody | null {
  return isRecord(body) && Array.isArray(body.items)
    ? { items: body.items as ChatApiItem[] }
    : null;
}

function asFilterScope(value: string): ChatFilterScope | null {
  return CHAT_FILTER_SCOPES.find((scope) => scope === value) ?? null;
}

/**
 * Чат сервера: история из архива плюс живые строки с шины событий.
 *
 * Фильтр по каналу — серверный: переключатель меняет параметр `scope` запроса
 * `GET /api/v1/chat/messages`, а загруженная страница на клиенте не отфильтровывается. Живая
 * строка попадает в список, только если её канал совпадает с выбранным; при смене канала
 * накопленные живые строки сбрасываются, потому что новая история уже содержит свежие.
 */
export const ChatPanel = memo(function ChatPanel({
  serverId,
  canBan = false,
}: {
  serverId: string;
  canBan?: boolean;
}) {
  const [scope, setScope] = useState<ChatFilterScope | null>(null);
  const [liveMessages, setLiveMessages] = useState<ChatMessage[]>([]);
  const state = useLiveBusState();
  const listRef = useRef<HTMLDivElement>(null);
  const history = useApiResource<ChatHistoryBody>(chatHistoryPath(serverId, scope), {
    parse: parseHistory,
  });

  const onChat = useCallback(
    (event: Extract<LiveEvent, { type: 'chat.message' }>) => {
      if (!isInChannel(event.data, scope)) return;
      setLiveMessages((prev) => appendChatMessage(prev, event.data, { serverId }));
    },
    [serverId, scope],
  );
  useLiveSubscription('chat.message', onChat);

  const messages = useMemo(
    () => mergeHistoryWithLive(historyToMessages(history.data?.items ?? []), liveMessages),
    [history.data, liveMessages],
  );

  // Depends on the last message id, not messages.length: once the buffer hits CHAT_LOG_CAP its
  // length stops changing and a length-only dependency would freeze the panel.
  const lastMessageId = messages.at(-1)?.id;
  // biome-ignore lint/correctness/useExhaustiveDependencies: scroll follows the last message id, not its own use inside the effect
  useEffect(() => {
    const node = listRef.current;
    if (node) node.scrollTop = node.scrollHeight;
  }, [lastMessageId]);

  const connected = state === 'open';
  const historyLoading = history.loading && messages.length === 0;

  return (
    <Card padding="none" as="section">
      <CardHeader
        title="Чат сервера"
        actions={
          // Пульсация означает ровно одно: сообщения идут прямо сейчас (§9).
          <StatusDot
            state={connected ? 'good' : 'idle'}
            label={connected ? 'в эфире' : 'нет связи'}
            size="sm"
            pulse={connected}
          />
        }
      />
      <div className="border-b border-line px-4 py-2">
        <SegmentedControl
          size="sm"
          ariaLabel="Канал чата"
          items={CHANNEL_FILTER_ITEMS}
          value={scope ?? ALL_CHANNELS}
          onChange={(value) => {
            setScope(asFilterScope(value));
            setLiveMessages([]);
          }}
        />
      </div>
      {history.error ? (
        <div className="px-4 pt-3">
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
      <div ref={listRef} aria-busy={historyLoading} className="max-h-96 overflow-y-auto px-4 py-3">
        {historyLoading ? (
          <p className="text-xs text-ink-3">Загружаем историю чата…</p>
        ) : (
          <ChatMessageList messages={messages} canBan={canBan} scope={scope} />
        )}
      </div>
    </Card>
  );
});

export function ChatMessageList({
  messages,
  canBan = false,
  scope = null,
}: {
  messages: ChatMessage[];
  canBan?: boolean;
  /** Выбранный канал: пустой список при фильтре объясняется иначе, чем пустой чат. */
  scope?: ChatFilterScope | null;
}) {
  if (messages.length === 0 && scope !== null) {
    return (
      <EmptyState
        variant="initial"
        title="В этом канале пока нет сообщений"
        description="Новые сообщения канала появятся здесь сами."
      />
    );
  }
  if (messages.length === 0) {
    return (
      <EmptyState
        variant="initial"
        title="Сообщения появятся, когда игроки начнут писать"
        description="Чат читается при работающем сервере и подключённом RCON."
      />
    );
  }
  return (
    <ul className="space-y-1.5">
      {messages.map((message) => (
        <ChatRow key={message.id} message={message} canBan={canBan} />
      ))}
    </ul>
  );
}

function ChatRow({ message, canBan }: { message: ChatMessage; canBan: boolean }) {
  const meta = channelMeta(message.channel);
  const href = playerHref(message);
  return (
    <li className="flex items-baseline gap-2 text-[13px]">
      <span className="w-16 shrink-0 font-mono text-2xs text-ink-3">
        {formatChatTime(message.ts)}
      </span>
      <span className="shrink-0">
        <Badge tone={meta.tone} size="sm" title={message.channel}>
          {meta.label}
        </Badge>
      </span>
      {href ? (
        <Link href={href} className="shrink-0 font-medium text-accent">
          {message.player_name}
        </Link>
      ) : (
        <span className="shrink-0 font-medium text-ink">{message.player_name}</span>
      )}
      <span className="break-words text-ink-2">{message.message}</span>
      <BanNickButton
        nick={message.player_name}
        canBan={canBan}
        className="ml-auto h-6 shrink-0 rounded-ctl px-1.5 text-2xs text-ink-3 transition-colors hover:bg-crit/15 hover:text-crit"
      />
    </li>
  );
}
