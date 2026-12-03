'use client';

import Link from 'next/link';
import { useId, useState } from 'react';
import type { ActionView } from '@/lib/data/moderation';
import { actionAuthor, actionAuthorText } from '@/lib/moderation-actions';
import { usePlayerNames } from '@/lib/use-player-names';
import { useApiResource } from '@/lib/use-polled-resource';
import { kindLabel } from '../../events/helpers';
import s from './profile.module.css';
import { activityDetails, activityTag, fmtShortDateTime, type TagTone } from './profile-format';
import { ChevronIcon } from './profile-icons';

/** Activity filter values; `admin` is offered only for members of the administration. */
export type ActivityFilter = 'punish' | 'all' | 'joins' | 'squads' | 'admin';

const ADMIN_KINDS = {
  all: ['moderation.ban', 'moderation.unban', 'moderation.kick', 'moderation.warn'],
  ban: ['moderation.ban'],
  unban: ['moderation.unban'],
  kick: ['moderation.kick'],
  warn: ['moderation.warn'],
} as const;
type AdminFilter = keyof typeof ADMIN_KINDS;

const EVENT_LIMIT = 50;

interface EventRow {
  event_id: string;
  occurred_at: string;
  kind: string;
  server_name: string | null;
  server_slug: string | null;
}

const TONE_CLASS: Record<TagTone, string> = {
  ban: s.tgBan ?? '',
  banOff: s.tgBanOff ?? '',
  ok: s.tgOk ?? '',
  tk: s.tgTk ?? '',
  off: s.tgOff ?? '',
};

function eventTag(kind: string): { label: string; tone: TagTone } {
  if (kind === 'player.connected') return { label: 'Вход', tone: 'ok' };
  if (kind === 'player.disconnected') return { label: 'Выход', tone: 'off' };
  if (kind.startsWith('squad.')) return { label: 'Сквад', tone: 'off' };
  if (kind === 'moderation.ban') return { label: 'Бан', tone: 'ban' };
  if (kind === 'moderation.unban') return { label: 'Разбан', tone: 'ok' };
  if (kind === 'moderation.kick') return { label: 'Кик', tone: 'off' };
  if (kind === 'moderation.warn') return { label: 'Варн', tone: 'off' };
  return { label: 'Событие', tone: 'off' };
}

function eventsPath(playerId: string, kinds: readonly string[]): string {
  const params = new URLSearchParams({ playerId, limit: String(EVENT_LIMIT) });
  for (const kind of kinds) params.append('kind', kind);
  return `/api/v1/events?${params.toString()}`;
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
 * the header select switches to the event journal (all, joins, squads) and — for a
 * member of the administration — the moderation actions they issued, with a type sub-filter.
 * «Весь лог →» opens the event journal filtered by the player's name.
 */
export function ActivityCard({
  playerId,
  playerName,
  actions,
  actionsError,
  activeBanIds,
  serverNames,
  isStaff,
  canViewEvents,
}: {
  playerId: string;
  playerName: string;
  /** Moderation journal of the player; `undefined` while loading. */
  actions: readonly ActionView[] | undefined;
  actionsError: string | null;
  /** Ids of the dossier's active bans: a ban row is red only while its ban binds. */
  activeBanIds: ReadonlySet<number>;
  /** `server_id` → display name; a missing server prints nothing. */
  serverNames: ReadonlyMap<string, string>;
  isStaff: boolean;
  canViewEvents: boolean;
}) {
  const [filter, setFilter] = useState<ActivityFilter>('punish');
  const [adminFilter, setAdminFilter] = useState<AdminFilter>('all');
  const filterId = useId();
  const authorIds = (actions ?? []).flatMap((a) => {
    const author = actionAuthor(a);
    return author.kind === 'player' ? [author.id] : [];
  });
  const authorNames = usePlayerNames(authorIds);
  const adminId = useId();

  const eventKinds: readonly string[] | null =
    filter === 'all'
      ? []
      : filter === 'joins'
        ? ['player.connected', 'player.disconnected']
        : filter === 'squads'
          ? ['squad.created', 'squad.leader_changed', 'squad.disbanded']
          : filter === 'admin'
            ? ADMIN_KINDS[adminFilter]
            : null;
  const events = useApiResource<{ items: EventRow[] }>(
    eventKinds !== null && canViewEvents ? eventsPath(playerId, eventKinds) : null,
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
        {events.data.items.map((event) => (
          <Row
            key={event.event_id}
            time={fmtShortDateTime(event.occurred_at)}
            tag={eventTag(event.kind)}
          >
            <b>{kindLabel(event.kind)}</b>
            {event.server_name || event.server_slug ? (
              <span className={s.nil}> · {event.server_name ?? event.server_slug}</span>
            ) : null}
          </Row>
        ))}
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
              {isStaff ? <option value="admin">Админ</option> : null}
            </select>
            <ChevronIcon />
          </span>
          {filter === 'admin' ? (
            <>
              <label htmlFor={adminId} className={s.sr}>
                Действия админа: тип
              </label>
              <span className={`${s.sel} ${s.wAdmin}`}>
                <select
                  id={adminId}
                  className={s.in}
                  value={adminFilter}
                  onChange={(event) => setAdminFilter(event.target.value as AdminFilter)}
                >
                  <option value="all">Все действия</option>
                  <option value="ban">Баны</option>
                  <option value="unban">Разбаны</option>
                  <option value="kick">Кики</option>
                  <option value="warn">Предупреждения</option>
                </select>
                <ChevronIcon />
              </span>
            </>
          ) : null}
        </div>
        <Link className={s.lk} href={`/events?q=${encodeURIComponent(playerName)}`}>
          Весь лог →
        </Link>
      </div>
      {body()}
    </section>
  );
}
