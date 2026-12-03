'use client';

import Link from 'next/link';
import { useId, useState } from 'react';
import type { EventRecord, Page } from '@/lib/data/dto';
import { eventKey } from '@/lib/data/events';
import type { ActionView } from '@/lib/data/moderation';
import { actionAuthor, actionAuthorText } from '@/lib/moderation-actions';
import { usePlayerNames } from '@/lib/use-player-names';
import { useApiResource } from '@/lib/use-polled-resource';
import { kindLabel } from '../../events/helpers';
import s from './profile.module.css';
import { activityDetails, activityTag, fmtShortDateTime, type TagTone } from './profile-format';
import { ChevronIcon } from './profile-icons';

/** Activity filter values: the moderation journal, or the player's events of a kind. */
export type ActivityFilter = 'punish' | 'all' | 'joins' | 'squads';

/** `GET /players/{id}/events?types=` per filter; an empty list means every type. */
const EVENT_FILTER_TYPES: Record<Exclude<ActivityFilter, 'punish'>, readonly string[]> = {
  all: [],
  joins: ['PLAYER_CONNECTED', 'PLAYER_DISCONNECTED'],
  squads: ['PLAYER_SQUAD_CHANGED', 'SQUAD_CREATED', 'SQUAD_DISBANDED'],
};

const EVENT_LIMIT = 50;
/** Without `from` the backend returns only the last 24 hours. */
const EVENT_WINDOW_DAYS = 30;

const TONE_CLASS: Record<TagTone, string> = {
  ban: s.tgBan ?? '',
  banOff: s.tgBanOff ?? '',
  ok: s.tgOk ?? '',
  tk: s.tgTk ?? '',
  off: s.tgOff ?? '',
};

function eventTag(type: string): { label: string; tone: TagTone } {
  if (type === 'PLAYER_CONNECTED') return { label: 'Вход', tone: 'ok' };
  if (type === 'PLAYER_DISCONNECTED') return { label: 'Выход', tone: 'off' };
  if (type === 'PLAYER_SQUAD_CHANGED' || type.startsWith('SQUAD_')) {
    return { label: 'Сквад', tone: 'off' };
  }
  return { label: 'Событие', tone: 'off' };
}

function eventsPath(playerId: string, types: readonly string[], from: string): string {
  const params = new URLSearchParams({ from, limit: String(EVENT_LIMIT) });
  if (types.length > 0) params.set('types', types.join(','));
  return `/api/v1/players/${encodeURIComponent(playerId)}/events?${params.toString()}`;
}

function Row({
  time,
  tag,
  children,
}: {
  time: string;
  tag: { label: string; tone: TagTone };
  children: React.ReactNode;
}) {
  return (
    <li className={s.rAct}>
      <span className={`${s.t} ${s.mono}`}>{time}</span>
      <span className={`${s.tag} ${TONE_CLASS[tag.tone]}`}>
        {tag.label}
        {tag.tone === 'banOff' ? <span className={s.sr}> (не действует)</span> : null}
      </span>
      <span className={s.x}>{children}</span>
    </li>
  );
}

/**
 * «Активность»: by default only moderator decisions on the player (the moderation journal);
 * the header select switches to the player's events of the last 30 days (all, joins, squads,
 * `GET /players/{id}/events`). «Весь лог →» opens the event journal filtered by the player.
 */
export function ActivityCard({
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
  const [filter, setFilter] = useState<ActivityFilter>('punish');
  const [eventsFrom] = useState(() =>
    new Date(Date.now() - EVENT_WINDOW_DAYS * 86_400_000).toISOString(),
  );
  const filterId = useId();
  const authorIds = (actions ?? []).flatMap((a) => {
    const author = actionAuthor(a);
    return author.kind === 'player' ? [author.id] : [];
  });
  const authorNames = usePlayerNames(authorIds);

  const events = useApiResource<Page<EventRecord>>(
    filter !== 'punish' && canViewEvents
      ? eventsPath(playerId, EVENT_FILTER_TYPES[filter], eventsFrom)
      : null,
  );

  function body() {
    if (filter === 'punish') {
      if (actionsError) return <div className={s.errText}>{actionsError}</div>;
      if (!actions) return <div className={s.empty}>Загрузка…</div>;
      if (actions.length === 0) return <div className={s.empty}>Наказаний нет</div>;
      return (
        <ul className={s.list} aria-label="События игрока">
          {actions.map((action) => {
            const details = activityDetails(
              action,
              action.server_id === null
                ? 'все серверы'
                : (serverNames.get(action.server_id) ?? null),
            );
            const author = actionAuthor(action);
            const authorText = actionAuthorText(
              author,
              author.kind === 'player' ? authorNames.get(author.id) : null,
            );
            return (
              <Row
                key={action.id}
                time={fmtShortDateTime(action.created_at)}
                tag={activityTag(action, activeBanIds)}
              >
                {author.kind === 'player' ? (
                  <Link href={`/all-players/${author.id}`}>
                    <b>{authorText}</b>
                  </Link>
                ) : (
                  <b>{authorText}</b>
                )}
                {details ? <span className={s.nil}> · {details}</span> : null}
              </Row>
            );
          })}
        </ul>
      );
    }
    if (!canViewEvents) return <div className={s.empty}>Нет доступа к журналу событий</div>;
    if (events.errorMessage) return <div className={s.errText}>{events.errorMessage}</div>;
    if (!events.data) return <div className={s.empty}>Загрузка…</div>;
    if (events.data.items.length === 0) return <div className={s.empty}>Событий нет</div>;
    return (
      <ul className={s.list} aria-label="События игрока">
        {events.data.items.map((event) => {
          const server = serverNames.get(event.server_id);
          return (
            <Row
              key={eventKey(event)}
              time={fmtShortDateTime(event.event_at)}
              tag={eventTag(event.event_type)}
            >
              <b>{kindLabel(event.event_type)}</b>
              {server ? <span className={s.nil}> · {server}</span> : null}
            </Row>
          );
        })}
      </ul>
    );
  }

  return (
    <section aria-label="Активность игрока" className={s.card}>
      <div className={s.chd}>
        <h2 className={s.sr}>Активность</h2>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
          <label htmlFor={filterId} className={s.sr}>
            Активность: тип событий
          </label>
          <span className={`${s.sel} ${s.evfw}`}>
            <select
              id={filterId}
              className={`${s.in} ${s.evf}`}
              value={filter}
              onChange={(event) => setFilter(event.target.value as ActivityFilter)}
            >
              <option value="punish">Наказания</option>
              <option value="all">Все события</option>
              <option value="joins">Входы</option>
              <option value="squads">Сквады</option>
            </select>
            <ChevronIcon />
          </span>
        </div>
        <Link className={s.lk} href={`/events?q=${encodeURIComponent(playerId)}`}>
          Весь лог →
        </Link>
      </div>
      {body()}
    </section>
  );
}
