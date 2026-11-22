'use client';

import Link from 'next/link';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { GameAssetIcon } from '@/components/GameAssetIcon';
import { DetailHeader } from '@/components/templates';
import {
  Badge,
  type BadgeTone,
  Button,
  Card,
  CardBody,
  CardGrid,
  CardHeader,
  ChevronLeftIcon,
  ChevronRightIcon,
  EmptyState,
  InlineBanner,
  PageContainer,
  PageHeader,
  SegmentedControl,
  Skeleton,
  SortableTh,
  type SortDirection,
  StatusBadge,
  Table,
  TableBody,
  TableHead,
  TableRow,
  Td,
} from '@/components/ui';
import { ApiError, apiFetch } from '@/lib/api';
import { useDetailCrumb } from '@/lib/detail-crumb';
import { formatDateTimeRu } from '@/lib/format';
import { useLiveSubscription } from '@/lib/use-live-bus';
import { useMediaQuery } from '@/lib/use-media-query';
import { KitBadge } from '../../combat-log/KitBadge';
import {
  buildMatchCombatLogHref,
  buildMatchDetailHref,
  formatDuration,
  formatKillDeathStat,
  formatMatchStat,
  formatMatchTimelineOffset,
  isDimmedRosterEntry,
  isOpenMatch,
  liveDurationSeconds,
  type MatchDetail,
  type MatchRosterEntry,
  type MatchRosterSort,
  type MatchRosterSortField,
  type MatchTeamAggregate,
  type MatchTimelineEvent,
  type PillTone,
  safeMatchBackHref,
  sortMatchRosterEntries,
  teamPillTone,
  winnerLabel,
} from '../helpers';
import { describeMatchError, MATCH_NOT_FOUND_MESSAGE, parseMatchDetail } from '../response-parsers';

const TEAM_OUTCOME: Record<PillTone, string> = {
  winner: 'Победа',
  loser: 'Поражение',
  neutral: 'Исход не определён',
};

/** Итог словом; цвет только у победы и поражения, табло само по себе нейтрально (§5). */
const TEAM_OUTCOME_CLASS: Record<PillTone, string> = {
  winner: 'font-medium text-good-ink',
  loser: 'text-ink-3',
  neutral: 'text-ink-3',
};

type MatchTab = 'team1' | 'team2' | 'events';

const SORT_DIRECTION_TEXT: Record<SortDirection, string> = {
  asc: 'по возрастанию',
  desc: 'по убыванию',
};

/** Тип боевого события: оттенки различают соседние категории, смысл несёт подпись бейджа (§5). */
const EVENT_TONE: Record<string, BadgeTone> = {
  revive: 'good',
  wound: 'warn',
};

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Mirrors MATCH_TIMELINE_LIMIT in apps/api/src/routes/matches.ts. */
const MATCH_TIMELINE_LIMIT = 30;

export function MatchCard({
  matchId,
  backHref = '/matches',
}: {
  matchId: string;
  backHref?: string;
}) {
  const [match, setMatch] = useState<MatchDetail | null>(null);
  // Крошка «Матчи / <слой>», последняя — сущность (§1.2, §2.A, ревью П5 W16).
  useDetailCrumb(
    `/matches/${matchId}`,
    match ? (match.layer ?? formatDateTimeRu(match.started_at)) : null,
  );
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [now, setNow] = useState<Date>(() => new Date());
  const requestRef = useRef(0);
  const listHref = safeMatchBackHref(backHref);
  const phone = useMediaQuery('(max-width: 767px)', false);
  const [mobileTab, setMobileTab] = useState<MatchTab>('team1');

  /**
   * Fetches the match. A `background` load (a live refresh of an open card)
   * keeps the card on screen while it runs and keeps the last good data if it
   * fails: swapping the card for a skeleton or an error would lose the roster
   * sort and scroll position for a refresh the operator did not ask for.
   */
  const load = useCallback(
    (options?: { background?: boolean }) => {
      const background = options?.background === true;
      // A background load must not cancel a foreground one still in flight, but
      // a foreground load started after it supersedes its answer.
      if (!background) requestRef.current += 1;
      const requestId = requestRef.current;
      const current = () => requestRef.current === requestId;
      if (!background) {
        setLoading(true);
        setError(null);
      }
      // Route params arrive decoded, so a `matchId` with an encoded slash could address an unrelated
      // same-origin API route; refuse non-UUIDs up front (the API rejects them too).
      if (!UUID_RE.test(matchId)) {
        setError('Некорректный идентификатор матча');
        setLoading(false);
        return;
      }
      apiFetch<unknown>(`/api/v1/matches/${encodeURIComponent(matchId)}`)
        .catch((err: unknown) => {
          if (err instanceof ApiError && err.status === 404)
            throw new Error(MATCH_NOT_FOUND_MESSAGE);
          throw err;
        })
        .then(parseMatchDetail)
        .then((data) => {
          if (current()) setMatch(data);
        })
        .catch((err: unknown) => {
          if (current() && !background) setError(describeMatchError(err));
        })
        .finally(() => {
          if (current() && !background) setLoading(false);
        });
    },
    [matchId],
  );

  useEffect(() => {
    load();
    return () => {
      requestRef.current += 1;
    };
  }, [load]);

  useEffect(() => {
    if (!match || !isOpenMatch(match)) return;
    const timer = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(timer);
  }, [match]);

  // A match that ends while its card is open would keep showing "Идёт" until a manual reload.
  // `match.ended` arrives inside `server.events.appended`, which names the server but not the
  // match, so refetch on this match's server only.
  const serverId = match?.server_id;
  const onEventsAppended = useCallback(
    (event: { data: { server_id: string | null; kinds?: string[] } }) => {
      if (!event.data.kinds?.includes('match.ended')) return;
      if (serverId === undefined || event.data.server_id !== serverId) return;
      load({ background: true });
    },
    [load, serverId],
  );
  useLiveSubscription('server.events.appended', onEventsAppended);

  if (loading) {
    return (
      <PageContainer width="wide">
        <Skeleton variant="text" width="16rem" label="Загрузка матча" />
        <Skeleton variant="card" />
        <Skeleton variant="card" count={2} />
      </PageContainer>
    );
  }

  if (error || !match) {
    return (
      <PageContainer width="wide">
        <PageHeader title="Матч" backHref={listHref} backLabel="К списку матчей" />
        <InlineBanner
          tone="crit"
          title="Не удалось открыть матч"
          description={error ?? 'Матч не найден'}
          action={
            <Button size="sm" onClick={() => load()}>
              Повторить
            </Button>
          }
        />
      </PageContainer>
    );
  }

  const open = isOpenMatch(match);
  const interrupted = !open && match.end_reason !== null && match.end_reason !== 'ended';
  const displayedDuration = open
    ? liveDurationSeconds(match.started_at, now)
    : match.duration_seconds;

  return (
    <PageContainer width="wide">
      <DetailHeader
        title={match.layer ?? '—'}
        description={match.game_mode ?? undefined}
        backHref={listHref}
        backLabel="К списку матчей"
        badges={
          <>
            {open ? <StatusBadge state="good" label="Идёт" pulse /> : null}
            {match.is_seed ? (
              <Badge tone="warn" size="sm">
                Сидинг
              </Badge>
            ) : null}
            {interrupted ? (
              <Badge tone="crit" size="sm">
                Прерван
              </Badge>
            ) : null}
          </>
        }
        meta={<span>{match.server_name ?? match.server_slug ?? '—'}</span>}
        actions={
          match.previous_match || match.next_match ? (
            // §2.D: «пред. / след. матч» — иконками в шапке, а не блоком между табло и составом.
            <nav aria-label="Соседние матчи" className="flex items-center gap-1">
              <AdjacentLink direction="previous" match={match.previous_match} backHref={listHref} />
              <AdjacentLink direction="next" match={match.next_match} backHref={listHref} />
            </nav>
          ) : undefined
        }
      />

      <Card>
        <dl className="grid grid-cols-2 gap-4 sm:grid-cols-4">
          <Field
            label="Начало"
            value={formatDateTimeRu(match.started_at)}
            title={match.started_at}
          />
          <Field
            label="Конец"
            value={open ? '—' : formatDateTimeRu(match.ended_at)}
            title={match.ended_at}
          />
          <Field label="Длительность" value={formatDuration(displayedDuration)} />
          <Field label="Победитель" value={winnerLabel(match)} />
        </dl>
      </Card>

      {/* §2.D: табло двух команд одной карточкой — фракция, тикеты крупно, итог. */}
      <Card aria-label="Табло">
        <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-3">
          <TeamResult
            team={1}
            faction={match.team1_faction}
            tickets={match.team1_tickets}
            winner={match.winner}
          />
          <span aria-hidden className="text-[22px] text-ink-4">
            :
          </span>
          <TeamResult
            team={2}
            faction={match.team2_faction}
            tickets={match.team2_tickets}
            winner={match.winner}
          />
        </div>
      </Card>

      {/* На телефоне составы и события — вкладками; панели смонтированы, неактивные скрыты. */}
      {phone ? (
        <SegmentedControl
          ariaLabel="Разделы матча"
          fill
          value={mobileTab}
          onChange={(value) => setMobileTab(value as MatchTab)}
          items={[
            { value: 'team1', label: 'Команда 1' },
            { value: 'team2', label: 'Команда 2' },
            { value: 'events', label: 'События' },
          ]}
        />
      ) : null}

      <CardGrid cols={2}>
        <div hidden={phone && mobileTab !== 'team1'} className="min-w-0">
          <RosterColumn
            title={match.team1_faction ?? 'Команда 1'}
            entries={match.roster.filter((entry) => entry.team === 1)}
            summary={match.teams.team1}
          />
        </div>
        <div hidden={phone && mobileTab !== 'team2'} className="min-w-0">
          <RosterColumn
            title={match.team2_faction ?? 'Команда 2'}
            entries={match.roster.filter((entry) => entry.team === 2)}
            summary={match.teams.team2}
          />
        </div>
      </CardGrid>

      <div hidden={phone && mobileTab !== 'events'}>
        <MatchTimeline
          events={match.combat_events}
          startedAt={match.started_at}
          combatLogHref={buildMatchCombatLogHref(match)}
        />
      </div>
    </PageContainer>
  );
}

function Field({ label, value, title }: { label: string; value: string; title?: string | null }) {
  return (
    <div className="flex flex-col gap-1">
      <dt className="text-2xs uppercase tracking-[0.06em] text-ink-3">{label}</dt>
      <dd className="text-[13px] text-ink" title={title ?? undefined}>
        {value}
      </dd>
    </div>
  );
}

function TeamResult({
  team,
  faction,
  tickets,
  winner,
}: {
  team: 1 | 2;
  faction: string | null;
  tickets: number | null;
  winner: MatchDetail['winner'];
}) {
  const tone = teamPillTone(team, winner);
  const right = team === 2;
  return (
    <div className={right ? 'min-w-0 text-right' : 'min-w-0'}>
      <div className="truncate text-xs text-ink-2" title={faction ?? undefined}>
        {faction ?? `Команда ${team}`}
      </div>
      <div
        className={`text-[28px] leading-tight tabular-nums ${
          tone === 'winner' ? 'font-semibold text-ink' : 'font-medium text-ink-2'
        }`}
      >
        {tickets ?? '—'}
      </div>
      <div className={`text-xs ${TEAM_OUTCOME_CLASS[tone]}`}>{TEAM_OUTCOME[tone]}</div>
    </div>
  );
}

function AdjacentLink({
  direction,
  match,
  backHref,
}: {
  direction: 'previous' | 'next';
  match: MatchDetail['previous_match'];
  backHref: string;
}) {
  const label = direction === 'previous' ? 'Предыдущий матч' : 'Следующий матч';
  const icon = direction === 'previous' ? <ChevronLeftIcon /> : <ChevronRightIcon />;
  const box =
    'grid size-8 place-items-center rounded-ctl border border-line pointer-coarse:size-10';
  if (!match) {
    return (
      <span className={`${box} text-ink-4`} role="img" aria-label={`${label}: нет`}>
        {icon}
      </span>
    );
  }
  const name = match.layer ?? formatDateTimeRu(match.started_at);
  return (
    <Link
      href={buildMatchDetailHref(match.id, backHref)}
      aria-label={`${label}: ${name}`}
      title={`${label}: ${name}`}
      className={`${box} text-ink-2 no-underline transition-colors hover:bg-raised hover:text-ink`}
    >
      {icon}
    </Link>
  );
}

function RosterColumn({
  title,
  entries,
  summary,
}: {
  title: string;
  entries: MatchRosterEntry[];
  summary: MatchTeamAggregate;
}) {
  const [sort, setSort] = useState<MatchRosterSort | null>(null);
  const sortedEntries = useMemo(() => sortMatchRosterEntries(entries, sort), [entries, sort]);
  const applySort = (field: string) => {
    setSort((current) => nextRosterSort(current, field as MatchRosterSortField));
  };
  const sortHead = (field: MatchRosterSortField, label: string, align: 'left' | 'right') => (
    <SortableTh
      sortKey={field}
      activeKey={sort?.field ?? null}
      direction={sort?.order ?? 'desc'}
      onSort={applySort}
      label={label}
      directionText={SORT_DIRECTION_TEXT}
      align={align}
    />
  );

  return (
    <Card padding="none">
      <CardHeader title={title} count={entries.length} />
      {entries.length === 0 ? (
        // §2.D: пустой состав — одна строка, без нулевых K/D над ней (двойная пустота).
        <p className="px-4 py-3 text-xs text-ink-3">
          Нет данных о составе — панель не записала, кто играл за эту команду.
        </p>
      ) : (
        <>
          <CardBody padding="sm">
            <dl className="grid grid-cols-3 gap-x-3 gap-y-2 rounded-ctl bg-raised px-3 py-2 sm:grid-cols-5">
              <StatBlock label="K/D" value={formatKillDeathStat(summary.kills, summary.deaths)} />
              <StatBlock label="TK" value={formatMatchStat(summary.teamkills)} />
              <StatBlock label="Ранения" value={formatMatchStat(summary.wounds)} />
              <StatBlock label="Поднятия" value={formatMatchStat(summary.revives)} />
              <StatBlock label="Время" value={formatDuration(summary.play_seconds)} />
            </dl>
          </CardBody>
          <Table ariaLabel={`Состав команды ${title}`} className="min-w-[560px]" dense>
            <TableHead sticky={false}>
              <tr>
                {sortHead('player', 'Игрок', 'left')}
                {sortHead('squad', 'Отряд', 'left')}
                {sortHead('time', 'Время', 'right')}
                {sortHead('kd', 'K/D', 'right')}
                {sortHead('tk', 'TK', 'right')}
                {sortHead('wounds', 'Ранения', 'right')}
                {sortHead('revives', 'Поднятия', 'right')}
              </tr>
            </TableHead>
            <TableBody>
              {sortedEntries.map((entry) => {
                const leftEarly = isDimmedRosterEntry(entry);
                return (
                  <TableRow key={entry.player_id} className={leftEarly ? 'opacity-50' : undefined}>
                    <Td className="max-w-[180px]">
                      <span className="flex min-w-0 items-center gap-1.5">
                        <Link
                          href={`/all-players/${entry.player_id}`}
                          className="truncate text-accent no-underline hover:brightness-110"
                        >
                          {entry.nickname}
                        </Link>
                        {/* Приглушённая строка обязана называть своё состояние
                          словами, а не одной лишь прозрачностью (§5). */}
                        {leftEarly ? (
                          <Badge tone="neutral" size="sm">
                            ушёл раньше
                          </Badge>
                        ) : null}
                      </span>
                    </Td>
                    <Td truncate className="max-w-[150px] text-xs text-ink-3">
                      {entry.squad_name ?? 'Без отряда'}
                    </Td>
                    <Td numeric className="text-xs text-ink-3">
                      {formatDuration(entry.play_seconds)}
                    </Td>
                    <Td numeric className="text-xs">
                      {formatKillDeathStat(entry.kills, entry.deaths)}
                    </Td>
                    <Td numeric className="text-xs">
                      {formatMatchStat(entry.teamkills)}
                    </Td>
                    <Td numeric className="text-xs">
                      {formatMatchStat(entry.wounds)}
                    </Td>
                    <Td numeric className="text-xs">
                      {formatMatchStat(entry.revives)}
                    </Td>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </>
      )}
    </Card>
  );
}

function nextRosterSort(
  current: MatchRosterSort | null,
  field: MatchRosterSortField,
): MatchRosterSort {
  if (current?.field === field) {
    return { field, order: current.order === 'desc' ? 'asc' : 'desc' };
  }
  return { field, order: field === 'player' || field === 'squad' ? 'asc' : 'desc' };
}

function StatBlock({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0">
      <dt className="truncate text-2xs uppercase tracking-[0.06em] text-ink-3">{label}</dt>
      <dd className="mt-0.5 truncate text-xs tabular-nums text-ink">{value}</dd>
    </div>
  );
}

export function MatchTimeline({
  events,
  startedAt,
  combatLogHref,
}: {
  events: MatchTimelineEvent[] | null;
  startedAt: string;
  combatLogHref: string;
}) {
  return (
    <Card padding="none">
      <CardHeader
        title="Боевые события"
        description={
          events && events.length > 0
            ? `Показаны последние ${MATCH_TIMELINE_LIMIT} — полная запись в боевом логе.`
            : undefined
        }
        actions={
          <Link
            href={combatLogHref}
            className="text-xs text-accent no-underline hover:brightness-110"
          >
            Открыть боевой лог
          </Link>
        }
      />
      {events === null ? (
        <EmptyState
          title="Нет доступа к боевым событиям."
          description="Права вашей роли не включают чтение боевого лога."
        />
      ) : events.length === 0 ? (
        // Пустой блок в детали — одной строкой, не выше 56px (§1.4, ревью П5).
        <p className="px-4 py-3 text-xs text-ink-3">
          Боевые события не найдены: за этот матч панель не записала ни одного.
        </p>
      ) : (
        <CardBody padding="sm">
          <ol className="space-y-2">
            {events.map((event) => (
              <li
                key={event.id}
                className={`rounded-ctl border px-3 py-2 ${
                  event.is_teamkill ? 'border-crit/40 bg-crit/10' : 'border-line bg-raised/40'
                }`}
              >
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-xs tabular-nums text-ink-3">
                    {formatMatchTimelineOffset(event.occurred_at, startedAt)}
                  </span>
                  <Badge
                    tone={event.is_teamkill ? 'crit' : (EVENT_TONE[event.event_type] ?? 'neutral')}
                  >
                    {event.is_teamkill ? 'Тимкилл' : timelineEventLabel(event.event_type)}
                  </Badge>
                  <TimelinePlayer player={event.attacker} />
                  <KitBadge kit={event.attacker_kit} />
                  <span aria-hidden="true" className="text-ink-3">
                    →
                  </span>
                  <TimelinePlayer player={event.victim} />
                  <KitBadge kit={event.victim_kit} />
                </div>
                {event.weapon || event.attacker_vehicle || event.victim_vehicle ? (
                  <p className="mt-1 flex items-center gap-1.5 truncate text-xs text-ink-3">
                    {event.weapon ? <GameAssetIcon kind="weapon" asset={event.weapon} /> : null}
                    {[event.weapon, event.attacker_vehicle, event.victim_vehicle]
                      .filter(Boolean)
                      .join(' · ')}
                  </p>
                ) : null}
              </li>
            ))}
          </ol>
        </CardBody>
      )}
    </Card>
  );
}

function TimelinePlayer({ player }: { player: MatchTimelineEvent['attacker'] }) {
  if (!player) return <span className="text-ink-3">—</span>;
  return (
    <Link
      href={`/all-players/${player.player_id}`}
      className="text-accent no-underline hover:brightness-110"
    >
      {player.current_name ?? player.player_id.slice(0, 8)}
    </Link>
  );
}

function timelineEventLabel(eventType: string): string {
  if (eventType === 'death') return 'Убийство';
  if (eventType === 'wound') return 'Ранение';
  if (eventType === 'revive') return 'Поднятие';
  if (eventType === 'vehicle_destroyed') return 'Техника';
  return eventType;
}
