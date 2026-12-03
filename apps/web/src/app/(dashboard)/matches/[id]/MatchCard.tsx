'use client';

import Link from 'next/link';
import { useCallback, useMemo, useState } from 'react';
import { LoadMoreFooter } from '@/components/ListControls';
import { LoadFailureState } from '@/components/LoadFailureState';
import { DetailHeader } from '@/components/templates';
import {
  Badge,
  Button,
  Card,
  CardBody,
  CardHeader,
  Checkbox,
  DateTime,
  EmptyState,
  PageContainer,
  Select,
  Skeleton,
  Table,
  TableBody,
  TableHead,
  TableRow,
  Td,
  Th,
} from '@/components/ui';
import { ApiError } from '@/lib/api';
import { classifyLoadFailure } from '@/lib/data/access';
import {
  getMatch,
  listLayers,
  listMatchCombat,
  listMatchPlayers,
  MATCH_FEED_TYPES,
  type MatchCombatEvent,
  type MatchDetail,
  type MatchFeedType,
  type MatchPlayer,
} from '@/lib/data/matches';
import { listServerRefs } from '@/lib/data/servers';
import { useDetailCrumb } from '@/lib/detail-crumb';
import { useCursorList } from '@/lib/use-cursor-list';
import { usePolledResource } from '@/lib/use-polled-resource';
import {
  durationSeconds,
  endReasonLabel,
  formatDuration,
  formatTickets,
  isRunning,
  winnerLabel,
  winnerTeam,
} from '../helpers';
import { FEED_TYPE_LABELS, feedOffset, feedTypeLabel, ratingDelta } from './feed-labels';
import { usePlayerLabels } from './use-player-labels';

const FEED_PAGE = 50;
const feedKey = (event: MatchCombatEvent) => `${event.source}:${event.event_id}`;

function isNotFound(error: unknown): boolean {
  return error instanceof ApiError && (error.status === 404 || error.status === 400);
}

/** One match: result, teams, the roster with combat totals, and the combat feed. */
export function MatchCard({ matchId, backHref }: { matchId: string; backHref: string }) {
  const match = usePolledResource<MatchDetail>(`match:${matchId}`, (signal) =>
    getMatch(matchId, { signal }),
  );
  const players = usePolledResource<MatchPlayer[]>(`match-players:${matchId}`, (signal) =>
    listMatchPlayers(matchId, { signal }),
  );
  const servers = usePolledResource('match:servers', () => listServerRefs()).data;
  const layers = usePolledResource('match:layers', () => listLayers()).data;

  const data = match.data;
  const layerName = data ? (layers?.find((l) => l.code === data.layer)?.name ?? data.layer) : null;
  useDetailCrumb(`/matches/${matchId}`, layerName);

  if (match.loading) {
    return (
      <PageContainer>
        <Skeleton variant="text" width="12rem" label="Загрузка матча" />
        <Card padding="sm">
          <Skeleton variant="row" count={6} />
        </Card>
      </PageContainer>
    );
  }
  if (!data) {
    return (
      <PageContainer>
        {match.error && isNotFound(match.error) ? (
          <EmptyState
            title="Матч не найден"
            description="Такого матча нет или ссылка устарела."
            action={<a href={backHref}>К списку матчей</a>}
          />
        ) : (
          <LoadFailureState
            failure={classifyLoadFailure(match.error)}
            subject="матч"
            onRetry={() => void match.refresh()}
          />
        )}
      </PageContainer>
    );
  }

  const running = isRunning(data);
  const duration = formatDuration(durationSeconds(data));
  const tickets = formatTickets(data.tickets);
  const serverName = servers?.find((s) => s.id === data.server_id)?.name;
  const winner = winnerTeam(data);

  return (
    <PageContainer>
      <DetailHeader
        title={layerName ?? data.layer}
        backHref={backHref}
        backLabel="К списку матчей"
        badges={
          running ? (
            <Badge tone="accent">Идёт сейчас</Badge>
          ) : data.ended_normally === false ? (
            <Badge tone="warn">{endReasonLabel(data.end_reason)}</Badge>
          ) : null
        }
        description={[serverName, data.game_mode].filter(Boolean).join(' · ') || undefined}
      />

      <Card>
        <CardHeader title="Итог" />
        <CardBody>
          <dl className="grid grid-cols-2 gap-4 text-sm md:grid-cols-4">
            <Fact label="Начало">
              <DateTime value={data.started_at} />
            </Fact>
            <Fact label="Конец">{running ? 'Идёт' : <DateTime value={data.ended_at} />}</Fact>
            <Fact label="Длительность">{running ? '—' : duration}</Fact>
            <Fact label="Победитель">{winnerLabel(data)}</Fact>
            <Fact label="Билеты (команда 1 : команда 2)">{tickets ?? '—'}</Fact>
            <Fact label="Причина конца">{running ? '—' : endReasonLabel(data.end_reason)}</Fact>
            {data.rns ? (
              <Fact label="Итог RNSquadJS">
                Победа команды {data.rns.winner_team}
                {formatTickets(data.rns.tickets)
                  ? `, билеты ${formatTickets(data.rns.tickets)}`
                  : ''}
              </Fact>
            ) : null}
          </dl>
        </CardBody>
      </Card>

      <Roster
        detail={data}
        winner={winner}
        players={players.data}
        loading={players.loading}
        failure={players.error ? classifyLoadFailure(players.error) : null}
        onRetry={() => void players.refresh()}
      />

      <CombatFeed matchId={matchId} startedAt={data.started_at} />
    </PageContainer>
  );
}

/** Nickname (or `#id`) as a link to the player's profile. */
function PlayerLink({ id, label }: { id: number | null; label: (id: number | null) => string }) {
  if (id === null) return '—';
  return (
    <Link href={`/all-players/${id}`} className="text-ink underline-offset-2 hover:underline">
      {label(id)}
    </Link>
  );
}

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <dt className="text-xs text-ink-3">{label}</dt>
      <dd className="mt-0.5 text-ink">{children}</dd>
    </div>
  );
}

function Roster({
  detail,
  winner,
  players,
  loading,
  failure,
  onRetry,
}: {
  detail: MatchDetail;
  winner: number | null;
  players: MatchPlayer[] | undefined;
  loading: boolean;
  failure: ReturnType<typeof classifyLoadFailure> | null;
  onRetry: () => void;
}) {
  const label = usePlayerLabels(useMemo(() => players?.map((p) => p.player_id) ?? [], [players]));
  const factions = new Map(detail.teams.map((team) => [team.team_id, team.faction]));
  const groups = useMemo(() => {
    const byTeam = new Map<number | null, MatchPlayer[]>();
    for (const player of players ?? []) {
      byTeam.set(player.team_id, [...(byTeam.get(player.team_id) ?? []), player]);
    }
    const points = (p: MatchPlayer) => p.points ?? -1;
    const kills = (p: MatchPlayer) => p.combat?.kills ?? -1;
    for (const rows of byTeam.values()) {
      rows.sort((a, b) => points(b) - points(a) || kills(b) - kills(a));
    }
    return [...byTeam.entries()].sort(([a], [b]) => (a ?? 99) - (b ?? 99));
  }, [players]);

  return (
    <section className="space-y-3">
      <h2 className="text-[17px] font-semibold text-ink">Игроки</h2>
      {failure ? (
        <LoadFailureState failure={failure} subject="игроков матча" onRetry={onRetry} />
      ) : loading ? (
        <Card padding="sm">
          <Skeleton variant="row" count={6} />
        </Card>
      ) : groups.length === 0 ? (
        <EmptyState title="Нет данных об игроках" description="Бой этого матча не записан." />
      ) : (
        groups.map(([team, rows]) => (
          <Card key={team ?? 'none'} padding="none">
            <div className="flex items-center gap-2 border-b border-line px-4 py-2 text-sm font-medium text-ink">
              {team === null ? 'Команда не определена' : `Команда ${team}`}
              {team !== null && factions.get(team) ? (
                <span className="text-ink-3">· {factions.get(team)}</span>
              ) : null}
              {team !== null && team === winner ? (
                <Badge size="sm" tone="good">
                  Победитель
                </Badge>
              ) : null}
            </div>
            <Table ariaLabel={team === null ? 'Игроки без команды' : `Игроки команды ${team}`}>
              <TableHead>
                <TableRow>
                  <Th>Игрок</Th>
                  <Th>Очки</Th>
                  <Th>У/С</Th>
                  <Th>Ранений</Th>
                  <Th>Подъёмов</Th>
                  <Th>Тимкиллы</Th>
                  <Th>Урон</Th>
                  <Th>Рейтинг</Th>
                </TableRow>
              </TableHead>
              <TableBody>
                {rows.map((player) => {
                  const combat = player.combat;
                  const delta = ratingDelta(player.rating_before, player.rating_after);
                  return (
                    <TableRow key={player.player_id}>
                      <Td>
                        <PlayerLink id={player.player_id} label={label} />
                      </Td>
                      <Td>{player.points ?? '—'}</Td>
                      <Td>{combat ? `${combat.kills}/${combat.deaths}` : '—'}</Td>
                      <Td>{combat?.wounds_dealt ?? '—'}</Td>
                      <Td>{combat?.revives_given ?? '—'}</Td>
                      <Td>{combat?.teamkills ?? '—'}</Td>
                      <Td>{combat ? Math.round(combat.damage_dealt) : '—'}</Td>
                      <Td>{delta ? `${player.rating_after?.toFixed(1)} (${delta})` : '—'}</Td>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </Card>
        ))
      )}
    </section>
  );
}

function CombatFeed({ matchId, startedAt }: { matchId: string; startedAt: string | null }) {
  const [type, setType] = useState<MatchFeedType | ''>('');
  const [teamkillsOnly, setTeamkillsOnly] = useState(false);
  const [failure, setFailure] = useState<unknown>(null);

  const fetchPage = useCallback(
    async (cursor: string | null) => {
      const page = await listMatchCombat(matchId, {
        types: type ? [type] : undefined,
        teamkill: teamkillsOnly ? true : undefined,
        cursor,
        limit: FEED_PAGE,
      });
      return { items: [...page.items], nextCursor: page.next_cursor };
    },
    [matchId, type, teamkillsOnly],
  );
  const list = useCursorList<MatchCombatEvent>({
    fetchPage,
    getId: feedKey,
    onFirstPageError: (error) => {
      setFailure(error);
      return true;
    },
    onRestart: () => setFailure(null),
  });
  const { items, loading, nextCursor, loadingMore } = list;
  const label = usePlayerLabels(
    useMemo(() => items.flatMap((event) => [event.attacker_id, event.victim_id]), [items]),
  );

  return (
    <section className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-[17px] font-semibold text-ink">Бой</h2>
        <div className="flex flex-wrap items-center gap-3">
          <Select
            aria-label="Тип события"
            size="sm"
            value={type}
            onChange={(event) => setType(event.target.value as MatchFeedType | '')}
          >
            <option value="">Все события</option>
            {MATCH_FEED_TYPES.map((value) => (
              <option key={value} value={value}>
                {FEED_TYPE_LABELS[value]}
              </option>
            ))}
          </Select>
          <Checkbox
            label="Только тимкиллы"
            checked={teamkillsOnly}
            onChange={() => setTeamkillsOnly((value) => !value)}
          />
        </div>
      </div>
      {failure ? (
        <LoadFailureState
          failure={classifyLoadFailure(failure)}
          subject="журнал боя"
          onRetry={list.retry}
        />
      ) : (
        <Card padding="none">
          {loading && items.length === 0 ? (
            <div className="p-3">
              <Skeleton variant="row" count={6} />
            </div>
          ) : items.length === 0 ? (
            <EmptyState
              variant={type || teamkillsOnly ? 'filtered' : 'initial'}
              title={type || teamkillsOnly ? 'Ничего не нашлось' : 'Журнал боя пуст'}
              description={
                type || teamkillsOnly
                  ? 'Ни одна запись не подходит под выбранные фильтры.'
                  : 'Для этого матча бой не записан.'
              }
              action={
                type || teamkillsOnly ? (
                  <Button
                    onClick={() => {
                      setType('');
                      setTeamkillsOnly(false);
                    }}
                  >
                    Сбросить фильтр
                  </Button>
                ) : null
              }
            />
          ) : (
            <Table ariaLabel="Журнал боя">
              <TableHead>
                <TableRow>
                  <Th>Время</Th>
                  <Th>Событие</Th>
                  <Th>Игрок</Th>
                  <Th>Цель</Th>
                  <Th>Оружие</Th>
                  <Th>Урон</Th>
                </TableRow>
              </TableHead>
              <TableBody>
                {items.map((event) => (
                  <TableRow key={feedKey(event)}>
                    <Td className="whitespace-nowrap font-mono text-xs text-ink-3">
                      {feedOffset(event.at, startedAt)}
                    </Td>
                    <Td className="whitespace-nowrap">
                      {feedTypeLabel(event.type)}
                      {event.teamkill ? (
                        <span className="ml-2">
                          <Badge size="sm" tone="crit">
                            Тимкилл
                          </Badge>
                        </span>
                      ) : null}
                    </Td>
                    <Td>
                      <PlayerLink id={event.attacker_id} label={label} />
                    </Td>
                    <Td className="text-ink-2">
                      {event.victim_id !== null ? (
                        <PlayerLink id={event.victim_id} label={label} />
                      ) : (
                        (event.target ?? '—')
                      )}
                    </Td>
                    <Td className="text-ink-2">{event.weapon ?? '—'}</Td>
                    <Td>{event.damage === null ? '—' : Math.round(event.damage)}</Td>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
          <LoadMoreFooter
            bordered
            hasMore={nextCursor !== null}
            loadingMore={loadingMore}
            onLoadMore={list.requestMore}
            endLabel={!loading && items.length > 0 ? 'Больше записей нет' : undefined}
          />
        </Card>
      )}
    </section>
  );
}
