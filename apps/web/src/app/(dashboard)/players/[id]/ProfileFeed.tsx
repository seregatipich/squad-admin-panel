'use client';

import Link from 'next/link';
import { type ReactNode, useState } from 'react';
import {
  Badge,
  type BadgeTone,
  Button,
  SegmentedControl,
  Select,
  TextInput,
} from '@/components/ui';
import { apiFetch } from '@/lib/api';
import type { ChatDto, EventRecord, Page } from '@/lib/data/dto';
import { eventKey } from '@/lib/data/events';
import type { ActionView, NoteView } from '@/lib/data/moderation';
import { describeLoadError } from '@/lib/load-error';
import { actionAuthor, actionAuthorText } from '@/lib/moderation-actions';
import { usePlayerNames } from '@/lib/use-player-names';
import { useApiResource } from '@/lib/use-polled-resource';
import { kindLabel } from '../../events/helpers';
import {
  CHAT_WINDOW_DAYS,
  channelLabel,
  parseChatPage,
  playerChatHistoryPath,
} from './chat-history';
import { notesListPath, notesPostPath, parseNotes } from './notes';
import {
  activityDetails,
  activityTag,
  fmtShortDate,
  fmtShortDateTime,
  highlightSegments,
  splitChatCommand,
} from './profile-format';

/** Feed filters: everything the page knows about the player, or one kind of entry. */
type FeedFilter = 'all' | 'punish' | 'chat' | 'notes' | 'joins' | 'squads';

/** `GET /players/{id}/events?types=` per event filter. */
const EVENT_FILTER_TYPES = {
  joins: ['PLAYER_CONNECTED', 'PLAYER_DISCONNECTED'],
  squads: ['PLAYER_SQUAD_CHANGED', 'SQUAD_CREATED', 'SQUAD_DISBANDED'],
} as const;

const EVENT_LIMIT = 50;
/** Without `from` the backend returns only the last 24 hours. */
const EVENT_WINDOW_DAYS = 30;
const CHAT_LIMITS = [10, 25, 50] as const;

type Entry =
  | { type: 'punish'; key: string; at: string; action: ActionView }
  | { type: 'chat'; key: string; at: string; message: ChatDto }
  | { type: 'note'; key: string; at: string; note: NoteView }
  | { type: 'event'; key: string; at: string; event: EventRecord };

type Tone = 'crit' | 'warn' | 'good' | 'neutral';

const MARKER_FILL: Record<Tone, string> = {
  crit: 'bg-crit',
  warn: 'bg-warn',
  good: 'bg-good',
  neutral: 'bg-ink-3',
};

function eventsPath(playerId: string, types: readonly string[], from: string): string {
  const params = new URLSearchParams({ from, limit: String(EVENT_LIMIT) });
  params.set('types', types.join(','));
  return `/api/v1/players/${encodeURIComponent(playerId)}/events?${params.toString()}`;
}

/** Date and clock of a timestamp as two strings (`ДД.ММ`, `ЧЧ:ММ`) for the feed's time column. */
function splitDateTime(iso: string): { date: string; clock: string } {
  const [date = '—', clock = ''] = fmtShortDateTime(iso).split(' ');
  return { date, clock };
}

/** A decision's pill: a ban is red only while it binds, a warning amber, an unban green. */
function punishTone(action: ActionView, activeBanIds: ReadonlySet<number>): Tone {
  const { tone } = activityTag(action, activeBanIds);
  if (tone === 'ban') return 'crit';
  if (tone === 'ok') return 'good';
  if (action.kind === 'warn') return 'warn';
  return 'neutral';
}

function eventBadge(type: string): { label: string; tone: BadgeTone } {
  if (type === 'PLAYER_CONNECTED') return { label: 'Вход', tone: 'good' };
  if (type === 'PLAYER_DISCONNECTED') return { label: 'Выход', tone: 'neutral' };
  if (type === 'PLAYER_SQUAD_CHANGED' || type.startsWith('SQUAD_')) {
    return { label: 'Сквад', tone: 'neutral' };
  }
  return { label: 'Событие', tone: 'neutral' };
}

function Highlighted({ text, query }: { text: string; query: string }) {
  return (
    <>
      {highlightSegments(text, query).map((segment, index) =>
        segment.match ? (
          // biome-ignore lint/suspicious/noArrayIndexKey: segments are positional and rebuilt on every query
          <mark key={index} className="rounded-sm bg-accent-dim text-ink">
            {segment.text}
          </mark>
        ) : (
          // biome-ignore lint/suspicious/noArrayIndexKey: segments are positional and rebuilt on every query
          <span key={index}>{segment.text}</span>
        ),
      )}
    </>
  );
}

/** Count shown next to a filter name; hidden until the source has loaded. */
function Count({ value }: { value: number | undefined }) {
  if (value === undefined) return null;
  return <em className="font-mono text-2xs font-normal not-italic text-ink-4">{value}</em>;
}

/** The marker on the timeline rail: a filled dot for decisions, a ring for notes, a speck for the rest. */
function Marker({ kind, tone = 'neutral' }: { kind: 'punish' | 'note' | 'quiet'; tone?: Tone }) {
  const shape =
    kind === 'punish'
      ? `size-[9px] ${MARKER_FILL[tone]}`
      : kind === 'note'
        ? 'size-[9px] border-2 border-ink-4 bg-surface'
        : 'size-[5px] bg-ink-4';
  return (
    <span aria-hidden="true" className="relative z-[1] flex h-5 items-center justify-center">
      <i className={`block rounded-full ring-[3px] ring-surface ${shape}`} />
    </span>
  );
}

/** One feed row: time | rail marker | content, with the rail drawn behind the markers. */
function FeedRow({
  time,
  marker,
  framed,
  dimmed,
  children,
}: {
  time: ReactNode;
  marker: ReactNode;
  /** Two-line entries (decisions, notes) are set off by a hairline; chat rows stay quiet. */
  framed: boolean;
  dimmed?: boolean;
  children: ReactNode;
}) {
  return (
    <li
      className={`relative grid grid-cols-[40px_20px_minmax(0,1fr)] items-start gap-x-2 px-4 before:absolute before:inset-y-0 before:left-[74px] before:w-px before:bg-line ${
        framed ? 'border-t border-line py-2.5' : 'py-[3px]'
      } ${dimmed ? '[&>*:not(:nth-child(2))]:opacity-55' : ''}`}
    >
      {time}
      {marker}
      {children}
    </li>
  );
}

function AuthorName({
  author,
  name,
}: {
  author: ReturnType<typeof actionAuthor>;
  name: string | null | undefined;
}) {
  const text = actionAuthorText(author, name);
  return author.kind === 'player' ? (
    <Link
      href={`/players/${author.id}`}
      className="font-medium text-ink no-underline hover:underline"
    >
      {text}
    </Link>
  ) : (
    <span className="font-medium text-ink">{text}</span>
  );
}

/** Date over clock, for entries that stand on their own (decisions and notes). */
function TwoLineTime({ iso }: { iso: string }) {
  const { date, clock } = splitDateTime(iso);
  return (
    <span className="flex flex-col font-mono text-xs leading-5 tabular-nums text-ink-3">
      <span>{date}</span>
      <span className="text-ink-4">{clock}</span>
    </span>
  );
}

/**
 * Лента игрока: наказания, чат и заметки одним списком от новых к старым. Переключатель
 * фильтрует по виду записи (число рядом — сколько их загружено), поиск сужает загруженные
 * строки по тексту, поле выше добавляет заметку. С правом `events:view` добавляются чат и
 * записи «Входы» / «Сквады» из `GET /players/{id}/events` за последние 30 дней.
 */
export function ProfileFeed({
  playerId,
  actions,
  actionsError,
  activeBanIds,
  serverNames,
  canViewEvents,
}: {
  playerId: string;
  /** Moderation journal of the player; `undefined` while loading. */
  actions: readonly ActionView[] | undefined;
  actionsError: string | null;
  /** Ids of the dossier's active bans: a ban row is red only while its ban binds. */
  activeBanIds: ReadonlySet<number>;
  /** `server_id` → display name; a missing server prints nothing. */
  serverNames: ReadonlyMap<string, string>;
  canViewEvents: boolean;
}) {
  const [filter, setFilter] = useState<FeedFilter>('all');
  const [query, setQuery] = useState('');
  const [limit, setLimit] = useState<number>(CHAT_LIMITS[0]);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [noteError, setNoteError] = useState<string | null>(null);
  const [since] = useState(() => Date.now());
  const chatFrom = new Date(since - CHAT_WINDOW_DAYS * 86_400_000).toISOString();
  const eventsFrom = new Date(since - EVENT_WINDOW_DAYS * 86_400_000).toISOString();

  const chat = useApiResource(
    canViewEvents ? playerChatHistoryPath(playerId, chatFrom, limit) : null,
    { parse: parseChatPage },
  );
  const notesRead = useApiResource(notesListPath(playerId), { parse: parseNotes });
  const eventFilter = filter === 'joins' || filter === 'squads' ? filter : null;
  const events = useApiResource<Page<EventRecord>>(
    eventFilter && canViewEvents
      ? eventsPath(playerId, EVENT_FILTER_TYPES[eventFilter], eventsFrom)
      : null,
  );

  const notes = notesRead.data?.items;
  const authorIds = [
    ...(actions ?? []).flatMap((action) => {
      const author = actionAuthor(action);
      return author.kind === 'player' ? [author.id] : [];
    }),
    ...(notes ?? []).flatMap((note) =>
      note.created_by_player_id === null ? [] : [note.created_by_player_id],
    ),
  ];
  const authorNames = usePlayerNames(authorIds);
  const nameOf = (author: ReturnType<typeof actionAuthor>) =>
    author.kind === 'player' ? authorNames.get(author.id) : null;
  const detailsOf = (action: ActionView) =>
    activityDetails(
      action,
      action.server_id === null ? 'все серверы' : (serverNames.get(action.server_id) ?? null),
    );

  const entries: Entry[] = [];
  if (filter === 'all' || filter === 'punish') {
    for (const action of actions ?? []) {
      entries.push({ type: 'punish', key: `a${action.id}`, at: action.created_at, action });
    }
  }
  if (canViewEvents && (filter === 'all' || filter === 'chat')) {
    for (const message of chat.data?.items ?? []) {
      entries.push({
        type: 'chat',
        key: `c${message.server_id}:${message.event_id}`,
        at: message.at,
        message,
      });
    }
  }
  if (filter === 'all' || filter === 'notes') {
    for (const note of notes ?? []) {
      entries.push({ type: 'note', key: `n${note.id}`, at: note.created_at, note });
    }
  }
  if (eventFilter) {
    for (const event of events.data?.items ?? []) {
      entries.push({ type: 'event', key: `e${eventKey(event)}`, at: event.event_at, event });
    }
  }
  entries.sort((a, b) => Date.parse(b.at) - Date.parse(a.at));

  const needle = query.trim().toLowerCase();
  const textOf = (entry: Entry): string => {
    switch (entry.type) {
      case 'chat':
        return entry.message.message;
      case 'note':
        return entry.note.body;
      case 'punish':
        return [
          detailsOf(entry.action),
          actionAuthorText(actionAuthor(entry.action), nameOf(actionAuthor(entry.action))),
        ].join(' ');
      case 'event':
        return kindLabel(entry.event.event_type);
    }
  };
  const visible = needle
    ? entries.filter((entry) => textOf(entry).toLowerCase().includes(needle))
    : entries;

  const sources: Array<{ error: string | null; loaded: boolean; used: boolean }> = [
    {
      error: actionsError,
      loaded: actions !== undefined,
      used: filter === 'all' || filter === 'punish',
    },
    {
      error: chat.errorMessage,
      loaded: chat.data !== undefined && chat.data !== null,
      used: canViewEvents && (filter === 'all' || filter === 'chat'),
    },
    {
      error: notesRead.errorMessage,
      loaded: notes !== undefined,
      used: filter === 'all' || filter === 'notes',
    },
    {
      error: events.errorMessage,
      loaded: events.data !== undefined && events.data !== null,
      used: eventFilter !== null,
    },
  ];
  const errors = sources.flatMap((source) => (source.used && source.error ? [source.error] : []));
  const loading = sources.some((source) => source.used && !source.error && !source.loaded);

  const counts = {
    punish: actions?.length,
    chat: chat.data?.items.length,
    notes: notes?.length,
  };
  const total =
    counts.punish === undefined ||
    counts.notes === undefined ||
    (canViewEvents && counts.chat === undefined)
      ? undefined
      : counts.punish + counts.notes + (canViewEvents ? (counts.chat ?? 0) : 0);

  const segments = [
    { value: 'all', label: 'Все', badge: <Count value={total} /> },
    { value: 'punish', label: 'Наказания', badge: <Count value={counts.punish} /> },
    ...(canViewEvents
      ? [{ value: 'chat', label: 'Чат', badge: <Count value={counts.chat} /> }]
      : []),
    { value: 'notes', label: 'Заметки', badge: <Count value={counts.notes} /> },
    ...(canViewEvents
      ? [
          { value: 'joins', label: 'Входы' },
          { value: 'squads', label: 'Сквады' },
        ]
      : []),
  ];

  async function addNote() {
    const body = draft.trim();
    if (!body || busy) return;
    setBusy(true);
    setNoteError(null);
    try {
      await apiFetch(notesPostPath(playerId), { method: 'POST', json: { body } });
      setDraft('');
      await notesRead.refresh();
    } catch (err) {
      setNoteError(`Не удалось добавить заметку. ${describeLoadError(err)}`);
    } finally {
      setBusy(false);
    }
  }

  // A day heading goes above every day that holds a one-line row: those carry the clock only.
  const rows: ReactNode[] = [];
  let lastDay: string | null = null;
  visible.forEach((entry, index) => {
    const day = fmtShortDate(entry.at);
    if (day !== lastDay) {
      const needsHeading = visible
        .slice(index)
        .filter((candidate) => fmtShortDate(candidate.at) === day)
        .some((candidate) => candidate.type === 'chat' || candidate.type === 'event');
      if (needsHeading) {
        rows.push(
          <li
            key={`day-${day}-${entry.key}`}
            role="presentation"
            className="border-t border-line px-4 pb-1 pt-3 font-mono text-2xs tracking-[0.04em] tabular-nums text-ink-3 first:border-t-0"
          >
            {day}
          </li>,
        );
      }
      lastDay = day;
    }
    rows.push(renderEntry(entry));
  });

  function renderEntry(entry: Entry): ReactNode {
    switch (entry.type) {
      case 'punish': {
        const { action } = entry;
        const tag = activityTag(action, activeBanIds);
        const tone = punishTone(action, activeBanIds);
        const author = actionAuthor(action);
        const details = detailsOf(action);
        const cancelled = tag.tone === 'banOff';
        return (
          <FeedRow
            key={entry.key}
            framed
            dimmed={cancelled}
            time={<TwoLineTime iso={entry.at} />}
            marker={<Marker kind="punish" tone={cancelled ? 'neutral' : tone} />}
          >
            <span className="flex min-w-0 flex-col gap-0.5">
              <span className="flex items-center gap-2 leading-5">
                <Badge tone={cancelled ? 'neutral' : tone}>
                  {tag.label}
                  {cancelled ? <span className="sr-only"> (не действует)</span> : null}
                </Badge>
                <AuthorName author={author} name={nameOf(author)} />
              </span>
              {details ? <span className="leading-5 text-ink-2">{details}</span> : null}
            </span>
          </FeedRow>
        );
      }
      case 'note': {
        const { note } = entry;
        const author = actionAuthor(note);
        return (
          <FeedRow
            key={entry.key}
            framed
            time={<TwoLineTime iso={entry.at} />}
            marker={<Marker kind="note" />}
          >
            <span className="flex min-w-0 flex-col gap-0.5">
              <span className="leading-5">
                <AuthorName author={author} name={nameOf(author)} />
              </span>
              <span className="whitespace-pre-wrap break-words leading-5 text-ink-2">
                {note.body}
              </span>
            </span>
          </FeedRow>
        );
      }
      case 'chat': {
        const { message } = entry;
        const { command, rest } = splitChatCommand(message.message);
        return (
          <FeedRow
            key={entry.key}
            framed={false}
            time={
              <span className="font-mono text-xs leading-5 tabular-nums text-ink-3">
                {splitDateTime(entry.at).clock}
              </span>
            }
            marker={<Marker kind="quiet" />}
          >
            <span className="grid grid-cols-[64px_minmax(0,1fr)] gap-2 leading-5">
              <span className="text-xs text-ink-3">{channelLabel(message.channel)}</span>
              <span className="min-w-0 break-words text-ink-2">
                {needle || !command ? (
                  <Highlighted text={message.message} query={query} />
                ) : (
                  <>
                    <code className="mr-1 rounded-sm bg-accent-dim px-1 font-mono text-xs text-accent-ink">
                      {command}
                    </code>
                    {rest}
                  </>
                )}
              </span>
            </span>
          </FeedRow>
        );
      }
      case 'event': {
        const { event } = entry;
        const badge = eventBadge(event.event_type);
        const server = serverNames.get(event.server_id);
        return (
          <FeedRow
            key={entry.key}
            framed={false}
            time={
              <span className="font-mono text-xs leading-5 tabular-nums text-ink-3">
                {splitDateTime(entry.at).clock}
              </span>
            }
            marker={<Marker kind="quiet" />}
          >
            <span className="flex items-center gap-2 leading-5">
              <Badge tone={badge.tone} size="sm">
                {badge.label}
              </Badge>
              <span className="text-ink-2">{kindLabel(event.event_type)}</span>
              {server ? <span className="text-ink-3">· {server}</span> : null}
            </span>
          </FeedRow>
        );
      }
    }
  }

  const emptyText =
    filter === 'punish' ? 'Наказаний нет' : filter === 'chat' ? 'Сообщений нет' : 'Событий нет';

  return (
    <section
      aria-label="Активность игрока"
      className="overflow-hidden rounded-card border border-line bg-surface"
    >
      <h2 className="sr-only">Активность</h2>
      <div className="flex flex-col gap-3 border-b border-line px-4 py-3">
        <div className="flex flex-wrap items-center gap-3">
          <SegmentedControl
            ariaLabel="Активность: тип событий"
            items={segments}
            value={filter}
            onChange={(value) => setFilter(value as FeedFilter)}
          />
          <div className="ml-auto flex min-w-0 flex-wrap items-center gap-3">
            {filter === 'chat' ? (
              <Select
                aria-label="Количество сообщений"
                value={limit}
                className="w-40"
                onChange={(event) => setLimit(Number(event.target.value))}
              >
                {CHAT_LIMITS.map((value) => (
                  <option key={value} value={value}>
                    {value} сообщений
                  </option>
                ))}
              </Select>
            ) : null}
            <TextInput
              type="search"
              aria-label="Поиск по сообщениям"
              placeholder="Поиск по тексту…"
              value={query}
              className="w-full sm:w-40"
              onChange={(event) => setQuery(event.target.value)}
            />
            <Link
              href={`/events?q=${encodeURIComponent(playerId)}`}
              className="whitespace-nowrap text-xs font-medium text-accent no-underline hover:brightness-110"
            >
              Весь лог →
            </Link>
          </div>
        </div>
        <form
          className="flex gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            void addNote();
          }}
        >
          <TextInput
            aria-label="Новая заметка"
            placeholder="Новая заметка…"
            value={draft}
            className="min-w-0 flex-1"
            onChange={(event) => setDraft(event.target.value)}
          />
          <Button type="submit" disabled={busy}>
            Добавить
          </Button>
        </form>
        {noteError ? <div className="text-xs text-crit-ink">{noteError}</div> : null}
      </div>
      {needle ? (
        <output className="sr-only" aria-live="polite">
          Найдено записей: {visible.length}
        </output>
      ) : null}
      {errors.map((message) => (
        <div key={message} className="px-4 py-3 text-xs text-crit-ink">
          {message}
        </div>
      ))}
      {visible.length > 0 ? (
        <ul aria-label="События игрока" className="pb-1">
          {rows}
        </ul>
      ) : loading ? (
        <div className="px-4 py-6 text-center text-xs text-ink-3">Загрузка…</div>
      ) : errors.length === 0 ? (
        <div className="px-4 py-6 text-center text-xs text-ink-3">{emptyText}</div>
      ) : null}
    </section>
  );
}
