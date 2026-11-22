'use client';

import type { ServerListResponse, ServerOption } from '@squad/shared-types';
import Link from 'next/link';
import { use, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { LoadMoreFooter } from '@/components/ListControls';
import { DetailHeader } from '@/components/templates';
import {
  Badge,
  Button,
  ButtonLink,
  Card,
  CardHeader,
  EmptyState,
  InlineBanner,
  PageContainer,
  PageHeader,
  SegmentedControl,
  Select,
  Skeleton,
  Table,
  TableBody,
  TableHead,
  TableRow,
  Td,
  Th,
  Toolbar,
} from '@/components/ui';
import { ApiError, apiFetch } from '@/lib/api';
import { useDetailCrumb } from '@/lib/detail-crumb';
import { formatDateTimeRu, formatMatchDuration } from '@/lib/format';
import { describeLoadError } from '@/lib/load-error';
import { useMe } from '@/lib/me-context';
import { useLatestRequest } from '@/lib/use-latest-request';
import { useApiResource } from '@/lib/use-polled-resource';
import { priorityBadge } from '../helpers';
import { PRIORITY_TONE } from '../priority-tone';
import ClanSettingsPanel, { type ClanSettingsInitial } from './ClanSettingsPanel';
import ClanStatsPanel from './ClanStatsPanel';
import PublicPageCard from './PublicPageCard';
import RosterPanel from './RosterPanel';
import type { RosterResponse } from './roster-model';
import { SessionClock } from './SessionClock';

interface ClanDetail {
  id: string;
  name: string;
  tags: string[];
  description: string | null;
  is_public: boolean;
  max_priority_slots: number;
  priority_count: number;
  priority_expires_at: string | null;
  primary_server_id: string | null;
}

// `clanId` подставляется прямо в путь fetch-запросов панелей; без проверки значение вроде
// `..%2F..%2Fadmin` ушло бы в произвольный same-origin путь API вместе с cookie.
const CLAN_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface OnlineMember {
  player_id: string;
  name: string;
  team: string | null;
  squad: string | null;
  session_started_at: string;
}

interface OnlineServer {
  server_id: string;
  server_name: string;
  server_slug: string;
  members: OnlineMember[];
}

interface OnlineResponse {
  clan_id: string;
  servers: OnlineServer[];
}

interface MatchParticipant {
  player_id: string;
  name: string;
  member_role: string;
}

interface ClanMatch {
  id: string;
  server_id: string;
  server_name: string | null;
  server_slug: string | null;
  layer: string | null;
  map: string | null;
  team1_faction: string | null;
  team2_faction: string | null;
  team1_tickets: number | null;
  team2_tickets: number | null;
  winner: 'team1' | 'team2' | 'draw' | null;
  is_seed: boolean;
  started_at: string;
  ended_at: string | null;
  duration_seconds: number | null;
  clan_participants_count: number;
  participants: MatchParticipant[];
}

interface ClanMatchesResponse {
  clan_id: string;
  items: ClanMatch[];
  next_cursor: string | null;
  limit: number;
}

const ONLINE_POLL_MS = 8000;

const NO_SERVERS: ServerOption[] = [];
const MATCHES_PAGE_LIMIT = 20;
const ROLE_LABELS: Record<string, string> = {
  leader: 'Глава',
  deputy: 'Зам',
  member: 'Участник',
};

/**
 * Победа и поражение подкрашиваются, но не одним цветом: колонка «Победитель» называет исход словом.
 */
const TICKET_TONE = {
  winner: 'font-semibold text-good',
  loser: 'text-crit',
  neutral: 'text-ink-2',
} as const;

function ticketTone(
  team: 'team1' | 'team2',
  winner: ClanMatch['winner'],
): keyof typeof TICKET_TONE {
  if (winner === null || winner === 'draw') return 'neutral';
  return winner === team ? 'winner' : 'loser';
}

function winnerLabel(match: Pick<ClanMatch, 'winner' | 'ended_at'>): string {
  if (match.ended_at === null) return 'В процессе';
  if (match.winner === 'team1') return 'Команда 1';
  if (match.winner === 'team2') return 'Команда 2';
  if (match.winner === 'draw') return 'Ничья';
  return '—';
}

/** Якорь блока настроек: к нему ведёт «Настройки клана» в шапке. */
const SETTINGS_ANCHOR = 'clan-settings';

/** Вкладки клана вместо одной простыни (§2.F): Обзор · Ростер · Статистика · Матчи · Настройки. */
type ClanTab = 'overview' | 'roster' | 'stats' | 'matches' | 'settings';

export default function ClanDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id: clanId } = use(params);
  const clanIdValid = CLAN_ID_RE.test(clanId);
  const [clan, setClan] = useState<ClanDetail | null>(null);
  // Скрытая вкладка не бьёт в API каждые ONLINE_POLL_MS. On a transient failure the previous snapshot stays.
  const { data: online = null, error: onlineError } = useApiResource<OnlineResponse>(
    clanIdValid ? `/api/v1/clans/${clanId}/online` : null,
    { intervalMs: ONLINE_POLL_MS, pauseWhenHidden: true },
  );
  const [err, setErr] = useState<string | null>(null);
  const [rosterTotal, setRosterTotal] = useState<number | null>(null);
  // Узел для KPI и графика из ClanStatsPanel во вкладке «Обзор» (ревью П6 W13).
  const [overviewStatsSlot, setOverviewStatsSlot] = useState<HTMLDivElement | null>(null);
  const [matchRows, setMatchRows] = useState<ClanMatch[]>([]);
  const [matchCursor, setMatchCursor] = useState<string | null>(null);
  const [matchServerFilter, setMatchServerFilter] = useState<string>('');
  const [matchesLoading, setMatchesLoading] = useState(false);
  const [matchesLoaded, setMatchesLoaded] = useState(false);
  const [matchesError, setMatchesError] = useState<string | null>(null);
  // Own manage rights inside this clan, reported by the roster panel: a leader or deputy may edit the public-page card without `can_manage_clans`.
  const [viewerManageLevel, setViewerManageLevel] =
    useState<RosterResponse['viewer_manage_level']>(null);
  const [expandedMatchId, setExpandedMatchId] = useState<string | null>(null);
  const [matchServerOptions, setMatchServerOptions] = useState<Array<{ id: string; name: string }>>(
    [],
  );
  // Server names are a display nicety only: a failed read leaves the list empty.
  const { data: serversBody } = useApiResource<ServerListResponse>('/api/v1/servers');
  const allServers = serversBody?.items ?? NO_SERVERS;
  // null until /me answers; RosterPanel waits for it instead of fetching /me itself.
  // A failed read leaves the settings panel hidden.
  const { me, loading: meLoading } = useMe();
  const canManageClans = meLoading ? null : (me?.can_manage_clans ?? false);
  // The filter lists every known server; servers found in matches but no longer listed are appended so their matches stay filterable.
  const serverOptions = useMemo(() => {
    const options = new Map(allServers.map((server) => [server.id, server.display_name]));
    for (const match of matchServerOptions) {
      if (!options.has(match.id)) options.set(match.id, match.name);
    }
    return Array.from(options, ([id, name]) => ({ id, name }));
  }, [allServers, matchServerOptions]);
  // Latest loadMatches() request; a stale response is dropped so a slow "Показать ещё" cannot overwrite a fresher filter change.
  const matchesRequestIdRef = useRef(0);

  const startClanRequest = useLatestRequest();
  const loadClan = useCallback(async () => {
    // Started before the guard so a request in flight for the previous id is aborted too.
    const request = startClanRequest();
    if (!clanIdValid) {
      setErr('Клан не найден.');
      return;
    }
    try {
      const loaded = await apiFetch<ClanDetail>(`/api/v1/clans/${clanId}?include=none`, request);
      if (request.signal.aborted) return;
      setClan(loaded);
      setErr(null);
    } catch (e) {
      if (request.signal.aborted) return;
      if (e instanceof ApiError && e.status === 404) {
        setErr('Клан не найден.');
        return;
      }
      setErr(
        e instanceof ApiError ? `Не удалось загрузить клан (${e.status})` : (e as Error).message,
      );
    }
  }, [clanId, clanIdValid, startClanRequest]);

  const loadMatches = useCallback(
    async (cursor: string | null, serverId: string, replace: boolean) => {
      if (!clanIdValid) return;
      const requestId = ++matchesRequestIdRef.current;
      setMatchesLoading(true);
      setMatchesError(null);
      if (replace) {
        // A new query: previous rows and cursor belong to the old filter; appending its next page would mix both.
        setMatchRows([]);
        setMatchCursor(null);
        setMatchesLoaded(false);
      }
      try {
        const query = new URLSearchParams({ limit: String(MATCHES_PAGE_LIMIT) });
        if (cursor) query.set('cursor', cursor);
        if (serverId) query.set('server_id', serverId);
        const body = await apiFetch<ClanMatchesResponse>(
          `/api/v1/clans/${clanId}/matches?${query.toString()}`,
        );
        if (matchesRequestIdRef.current !== requestId) return;
        setMatchRows((prev) => (replace ? body.items : [...prev, ...body.items]));
        setMatchCursor(body.next_cursor);
        setMatchesLoaded(true);
        setMatchServerOptions((prev) => {
          const seen = new Map(prev.map((option) => [option.id, option]));
          for (const match of body.items) {
            if (!seen.has(match.server_id)) {
              seen.set(match.server_id, {
                id: match.server_id,
                name: match.server_name ?? match.server_slug ?? match.server_id,
              });
            }
          }
          return Array.from(seen.values());
        });
      } catch (e) {
        if (matchesRequestIdRef.current === requestId) setMatchesError(describeLoadError(e));
      } finally {
        if (matchesRequestIdRef.current === requestId) setMatchesLoading(false);
      }
    },
    [clanId, clanIdValid],
  );

  useEffect(() => {
    void loadClan();
  }, [loadClan]);

  useEffect(() => {
    void loadMatches(null, matchServerFilter, true);
  }, [loadMatches, matchServerFilter]);

  const onlineCount = online?.servers.reduce((sum, group) => sum + group.members.length, 0) ?? 0;

  // Стабильная ссылка: новая — только после перезагрузки клана.
  const settingsInitial = useMemo<ClanSettingsInitial | null>(
    () =>
      clan
        ? {
            name: clan.name,
            description: clan.description,
            tags: clan.tags,
            max_priority_slots: clan.max_priority_slots,
            primary_server_id: clan.primary_server_id,
            is_public: clan.is_public,
            priority_expires_at: clan.priority_expires_at,
          }
        : null,
    [clan],
  );
  const [tab, setTab] = useState<ClanTab>('overview');
  // Имя клана — последней крошкой в шапке: «Сообщество / Кланы / ВДВ Север» (review-pkg4 W9).
  useDetailCrumb(`/clans/${clanId}`, clan?.name);
  const expiryBadge = useMemo(
    () => (clan ? priorityBadge(clan.priority_expires_at) : null),
    [clan],
  );

  // Вкладка «Настройки» есть у того, кому есть что настраивать: форма клана или публичная страница.
  const hasSettingsTab = Boolean(
    (settingsInitial && canManageClans) ||
      (clan && canManageClans === false && viewerManageLevel !== null),
  );

  if (!clanIdValid) {
    return (
      <PageContainer width="wide">
        <PageHeader title="Клан" backHref="/clans" backLabel="Все кланы" />
        <Card padding="none">
          <EmptyState title="Клан не найден" description="Некорректный идентификатор клана." />
        </Card>
      </PageContainer>
    );
  }

  return (
    <PageContainer width="wide">
      <DetailHeader
        title={clan?.name ?? 'Клан'}
        backHref="/clans"
        backLabel="Все кланы"
        actions={
          settingsInitial && canManageClans ? (
            <ButtonLink
              href={`#${SETTINGS_ANCHOR}`}
              variant="secondary"
              onClick={() => setTab('settings')}
            >
              Настройки клана
            </ButtonLink>
          ) : undefined
        }
        badges={
          clan ? (
            <>
              {clan.tags.map((tag) => (
                <Badge key={tag} size="sm">
                  {tag}
                </Badge>
              ))}
              <Badge size="sm">
                Приоритет: {clan.priority_count} из {clan.max_priority_slots}
              </Badge>
              {expiryBadge ? (
                <Badge size="sm" tone={PRIORITY_TONE[expiryBadge.tone]}>
                  {expiryBadge.label}
                </Badge>
              ) : null}
              {!clan.is_public ? <Badge size="sm">Скрытый</Badge> : null}
            </>
          ) : undefined
        }
      />

      {err ? (
        <InlineBanner
          tone="crit"
          title="Не удалось загрузить клан"
          description={err}
          action={
            <Button size="sm" onClick={() => void loadClan()}>
              Повторить
            </Button>
          }
        />
      ) : null}

      {/* Неактивные вкладки скрыты, но смонтированы: запросы те же, что и без вкладок. */}
      <div className="min-w-0 max-w-full overflow-x-auto">
        <SegmentedControl
          ariaLabel="Разделы клана"
          value={tab}
          onChange={(value) => setTab(value as ClanTab)}
          items={[
            { value: 'overview', label: 'Обзор' },
            {
              value: 'roster',
              label: rosterTotal === null ? 'Ростер' : `Ростер (${rosterTotal})`,
            },
            { value: 'stats', label: 'Статистика' },
            { value: 'matches', label: 'Матчи' },
            ...(hasSettingsTab ? [{ value: 'settings', label: 'Настройки' }] : []),
          ]}
        />
      </div>

      <div hidden={tab !== 'overview'}>
        <section className="space-y-3">
          <div className="flex items-center justify-between gap-3">
            <h2 className="text-[17px] font-semibold text-ink">Онлайн</h2>
            <span className="text-xs tabular-nums text-ink-3">
              Участников онлайн: {onlineCount}
            </span>
          </div>

          {onlineError && online === null ? (
            <InlineBanner
              tone="crit"
              title="Не удалось загрузить список онлайна"
              description={describeLoadError(onlineError)}
            />
          ) : online === null ? (
            <Card padding="none">
              <div className="p-3">
                <Skeleton variant="row" count={3} label="Загружаем список онлайна" />
              </div>
            </Card>
          ) : online.servers.length === 0 ? (
            <Card padding="none">
              <EmptyState
                title="Никого нет в игре"
                description="Ни один участник клана сейчас не находится на серверах."
              />
            </Card>
          ) : (
            <div className="space-y-4">
              {online.servers.map((group) => (
                <Card key={group.server_id} padding="none">
                  <CardHeader
                    headingLevel={3}
                    title={group.server_name}
                    count={`${group.members.length} онлайн`}
                  />
                  <Table ariaLabel={`Участники клана на сервере ${group.server_name}`}>
                    <TableHead sticky={false}>
                      <TableRow>
                        <Th>Участник</Th>
                        <Th align="right">В сессии</Th>
                      </TableRow>
                    </TableHead>
                    <TableBody>
                      {group.members.map((member) => (
                        <TableRow key={member.player_id} interactive>
                          <Td>
                            <Link
                              href={`/all-players/${member.player_id}`}
                              className="inline-flex items-center text-accent no-underline hover:brightness-110 pointer-coarse:min-h-10"
                            >
                              {member.name}
                            </Link>
                          </Td>
                          <Td numeric className="font-mono text-good">
                            <SessionClock startedAt={member.session_started_at} />
                          </Td>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </Card>
              ))}
            </div>
          )}
        </section>
        <div ref={setOverviewStatsSlot} className="mt-4 empty:hidden" />
      </div>

      <div hidden={tab !== 'stats'}>
        <ClanStatsPanel clanId={clanId} overviewSlot={overviewStatsSlot} />
      </div>

      <div hidden={tab !== 'roster'}>
        <RosterPanel
          clanId={clanId}
          canManageClans={canManageClans}
          onViewerManageLevel={setViewerManageLevel}
          onTotal={setRosterTotal}
        />
      </div>

      <div hidden={tab !== 'matches'}>
        <section className="space-y-3">
          <h2 className="text-[17px] font-semibold text-ink">История матчей</h2>

          {serverOptions.length > 1 ? (
            <Toolbar
              filters={
                <Select
                  aria-label="Сервер матча"
                  value={matchServerFilter}
                  onChange={(event) => {
                    setExpandedMatchId(null);
                    setMatchServerFilter(event.target.value);
                  }}
                >
                  <option value="">Все серверы</option>
                  {serverOptions.map((option) => (
                    <option key={option.id} value={option.id}>
                      {option.name}
                    </option>
                  ))}
                </Select>
              }
            />
          ) : null}

          {matchesError ? (
            <InlineBanner
              tone="crit"
              title="Не удалось загрузить историю матчей"
              description={matchesError}
              action={
                <Button
                  size="sm"
                  onClick={() =>
                    void (matchRows.length > 0
                      ? loadMatches(matchCursor, matchServerFilter, false)
                      : loadMatches(null, matchServerFilter, true))
                  }
                >
                  Повторить
                </Button>
              }
            />
          ) : null}

          {/* A failed first load has no rows to show: the banner above says so. */}
          {matchesError && !matchesLoaded ? null : (
            <Card padding="none">
              {!matchesLoaded ? (
                <div className="p-3">
                  <Skeleton variant="row" count={5} label="Загружаем историю матчей" />
                </div>
              ) : matchRows.length === 0 ? (
                <EmptyState
                  variant={matchServerFilter ? 'filtered' : 'initial'}
                  title={matchServerFilter ? 'Ничего не нашлось' : 'У клана пока нет матчей'}
                  description={
                    matchServerFilter
                      ? 'На выбранном сервере участники клана ещё не играли.'
                      : 'Как только участники клана сыграют матч, он появится здесь.'
                  }
                  action={
                    matchServerFilter ? (
                      <Button onClick={() => setMatchServerFilter('')}>Сбросить фильтр</Button>
                    ) : null
                  }
                />
              ) : (
                <>
                  <Table ariaLabel="История матчей клана">
                    <TableHead>
                      <TableRow>
                        <Th>Начало</Th>
                        <Th>Карта</Th>
                        <Th>Сервер</Th>
                        <Th>Счёт</Th>
                        <Th>Победитель</Th>
                        <Th>Участники клана</Th>
                        <Th align="right">Длительность</Th>
                      </TableRow>
                    </TableHead>
                    <TableBody>
                      {matchRows.map((match) => (
                        <MatchHistoryRow
                          key={match.id}
                          match={match}
                          isExpanded={expandedMatchId === match.id}
                          onToggle={() =>
                            setExpandedMatchId((current) =>
                              current === match.id ? null : match.id,
                            )
                          }
                        />
                      ))}
                    </TableBody>
                  </Table>

                  <LoadMoreFooter
                    bordered
                    hasMore={matchCursor !== null}
                    loadingMore={matchesLoading}
                    onLoadMore={() => void loadMatches(matchCursor, matchServerFilter, false)}
                  />
                </>
              )}
            </Card>
          )}
        </section>
      </div>

      {/* Вкладка «Настройки»: форма, срок приоритета, публичность и «Опасная зона» последней (§2.F, W10). */}
      <div hidden={tab !== 'settings'}>
        {clan && canManageClans === false && viewerManageLevel !== null ? (
          <PublicPageCard
            clanId={clanId}
            initialPublic={clan.is_public}
            onSaved={() => void loadClan()}
          />
        ) : null}

        {settingsInitial && canManageClans ? (
          <div id={SETTINGS_ANCHOR} className="scroll-mt-[calc(var(--chrome-h,3rem)+1rem)]">
            <ClanSettingsPanel
              clanId={clanId}
              initial={settingsInitial}
              servers={allServers}
              onSaved={() => void loadClan()}
            />
          </div>
        ) : null}
      </div>
    </PageContainer>
  );
}

function MatchHistoryRow({
  match,
  isExpanded,
  onToggle,
}: {
  match: ClanMatch;
  isExpanded: boolean;
  onToggle: () => void;
}) {
  const mapLabel = match.map ?? match.layer ?? '—';
  return (
    <>
      <TableRow interactive>
        <Td className="whitespace-nowrap text-ink-2">{formatDateTimeRu(match.started_at)}</Td>
        <Td>
          <div className="flex items-center gap-2">
            <Link
              href={`/matches/${match.id}`}
              className="inline-flex items-center text-accent no-underline hover:brightness-110 pointer-coarse:min-h-10"
            >
              {mapLabel}
            </Link>
            {match.is_seed ? (
              <Badge size="sm" tone="warn">
                Сидинг
              </Badge>
            ) : null}
          </div>
        </Td>
        <Td className="text-ink-2">{match.server_name ?? match.server_slug ?? '—'}</Td>
        <Td numeric className="font-mono">
          <span className={TICKET_TONE[ticketTone('team1', match.winner)]}>
            {match.team1_tickets ?? '—'}
          </span>
          <span className="text-ink-3"> : </span>
          <span className={TICKET_TONE[ticketTone('team2', match.winner)]}>
            {match.team2_tickets ?? '—'}
          </span>
        </Td>
        <Td className={match.winner && match.winner !== 'draw' ? 'text-good' : 'text-ink-2'}>
          {winnerLabel(match)}
        </Td>
        <Td>
          <Button
            variant="plain"
            size="sm"
            aria-expanded={isExpanded}
            onClick={onToggle}
            title={`Участники клана в матче на карте ${mapLabel}`}
          >
            {match.participants
              .slice(0, 4)
              .map((participant) => participant.name)
              .join(', ')}
            {match.clan_participants_count > 4 ? ` +${match.clan_participants_count - 4}` : ''}
          </Button>
        </Td>
        <Td numeric className="whitespace-nowrap text-ink-2">
          {formatMatchDuration(match.duration_seconds)}
        </Td>
      </TableRow>
      {isExpanded ? (
        <TableRow>
          {/* Раскрытая строка занимает всю ширину: `Td` не принимает `colSpan`,
              а семь пустых ячеек скринридер прочитал бы как семь пустых ячеек. */}
          <td colSpan={7} className="bg-raised/40 px-3 py-3">
            <p className="text-xs text-ink-3">
              Участники клана в матче ({match.clan_participants_count})
            </p>
            <div className="mt-2 flex flex-wrap gap-2">
              {match.participants.map((participant) => (
                <Link
                  key={participant.player_id}
                  href={`/all-players/${participant.player_id}`}
                  className="inline-flex items-center gap-1 rounded-sm border border-line bg-raised px-2 py-0.5 text-xs text-accent no-underline hover:bg-line-2 pointer-coarse:min-h-10"
                >
                  {participant.name}
                  <span className="text-ink-3">
                    {ROLE_LABELS[participant.member_role] ?? participant.member_role}
                  </span>
                </Link>
              ))}
            </div>
          </td>
        </TableRow>
      ) : null}
    </>
  );
}
