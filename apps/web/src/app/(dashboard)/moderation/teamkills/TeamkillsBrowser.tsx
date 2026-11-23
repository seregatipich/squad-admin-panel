'use client';

import type { ServerListResponse } from '@squad/shared-types';
import { useCallback, useEffect, useState } from 'react';
import { PlayerIdentityCell, PlayerIdLine } from '@/components/PlayerIdentityCell';
import { ListCard, ResponsiveList, RowActions } from '@/components/templates';
import {
  Badge,
  Button,
  ButtonLink,
  Card,
  DateTime,
  EmptyState,
  InlineBanner,
  PageContainer,
  PageHeader,
  Select,
  SkeletonTable,
  SortableTh,
  Table,
  TableBody,
  TableCaption,
  TableHead,
  TableRow,
  Td,
  Th,
  Toolbar,
} from '@/components/ui';
import { apiFetch } from '@/lib/api';
import type { ServerOption } from '@/lib/list-filters';
import { describeLoadError } from '@/lib/load-error';
import { useApiResource } from '@/lib/use-polled-resource';
import { useUrlFilters } from '@/lib/use-url-filters';
import {
  buildCombatLogTeamkillHref,
  buildTeamkillQueryString,
  buildTeamkillSummaryApiQuery,
  formatModerationSummary,
  formatTeamkillCount,
  parseTeamkillFilters,
  TEAMKILL_SUMMARY_LIMIT,
  type TeamkillFilters,
  type TeamkillSort,
  type TeamkillSummaryResponse,
  type TeamkillSummaryRow,
  teamkillSortLabel,
} from './helpers';

const NO_SERVERS: ServerOption[] = [];

const SORT_DIRECTION_TEXT = { asc: 'по возрастанию', desc: 'по убыванию' } as const;

export function TeamkillsBrowser() {
  const { filters, navigate } = useUrlFilters(parseTeamkillFilters, buildTeamkillQueryString);

  const serversResource = useApiResource<ServerListResponse>('/api/v1/servers');
  const servers = serversResource.data?.items ?? NO_SERVERS;
  const [data, setData] = useState<TeamkillSummaryResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Отдельная функция, а не тело эффекта: тот же запрос повторяет кнопка
  // «Повторить» в полосе ошибки, и фильтры при этом не меняются.
  const load = useCallback(
    async (signal?: AbortSignal) => {
      setLoading(true);
      setError(null);
      // The previous filter's rows must not pass for the answer to this one.
      setData(null);
      try {
        setData(
          await apiFetch<TeamkillSummaryResponse>(
            `/api/v1/moderation/teamkills?${buildTeamkillSummaryApiQuery(filters)}`,
            { signal },
          ),
        );
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        setData(null);
        setError(describeLoadError(err));
      } finally {
        if (!signal?.aborted) setLoading(false);
      }
    },
    [filters],
  );

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  const rows = data?.rows ?? [];
  const filtered = filters.serverId !== 'all';

  return (
    <PageContainer>
      <PageHeader
        title="Тимкиллы"
        meta={
          <span>
            Обновлено: <DateTime value={data?.generated_at ?? null} />
          </span>
        }
        actions={
          <ButtonLink href="/combat-log?facet=teamkills" size="md">
            Боевой лог
          </ButtonLink>
        }
      />

      <Toolbar
        filters={
          <Select
            aria-label="Сервер"
            value={filters.serverId}
            onChange={(event) => navigate({ serverId: event.target.value })}
          >
            <option value="all">Все серверы</option>
            {servers.map((server) => (
              <option key={server.id} value={server.id}>
                {server.display_name ?? server.slug ?? server.id.slice(0, 8)}
              </option>
            ))}
          </Select>
        }
        summary={
          rows.length > 0
            ? rows.length >= TEAMKILL_SUMMARY_LIMIT
              ? `Показаны первые ${formatTeamkillCount(rows.length)} — возможно, есть ещё`
              : `Показано: ${formatTeamkillCount(rows.length)}`
            : undefined
        }
      />

      {error ? (
        <InlineBanner
          tone="crit"
          title="Не удалось загрузить тимкиллы"
          description={error}
          action={
            <Button size="sm" onClick={() => void load()}>
              Повторить
            </Button>
          }
        />
      ) : null}

      <TeamkillTable
        rows={rows}
        loading={loading}
        filtered={filtered}
        filters={filters}
        onResetFilters={() => navigate({ serverId: 'all' })}
        onSort={(sort) => {
          const order = filters.sort === sort && filters.order === 'desc' ? 'asc' : 'desc';
          navigate({ sort, order });
        }}
      />
    </PageContainer>
  );
}

function TeamkillTable({
  rows,
  loading,
  filtered,
  filters,
  onResetFilters,
  onSort,
}: {
  rows: TeamkillSummaryRow[];
  loading: boolean;
  filtered: boolean;
  filters: TeamkillFilters;
  onResetFilters: () => void;
  onSort: (sort: TeamkillSort) => void;
}) {
  if (loading && rows.length === 0) {
    return (
      <Card padding="sm">
        <SkeletonTable rows={8} cols={6} label="Загрузка тимкиллов" />
      </Card>
    );
  }

  if (!loading && rows.length === 0) {
    return (
      <Card padding="none">
        {filtered ? (
          <EmptyState
            variant="filtered"
            title="Ничего не нашлось"
            description="На выбранном сервере тимкиллов за период нет."
            action={
              <Button size="sm" onClick={onResetFilters}>
                Сбросить фильтр
              </Button>
            }
          />
        ) : (
          <EmptyState
            title="Тимкиллов нет"
            description="Как только сервер сообщит об убийстве союзника, нарушитель появится в этом списке."
          />
        )}
      </Card>
    );
  }

  return (
    <Card padding="none">
      <ResponsiveList
        label="Нарушители по тимкиллам"
        framed={false}
        items={rows}
        getKey={(row) => row.player_id}
        table={
          <Table ariaLabel="Нарушители по тимкиллам">
            <TableCaption>
              Нарушители, упорядоченные по колонке «{teamkillSortLabel(filters.sort)}».
            </TableCaption>
            <TableHead>
              <TableRow>
                <Th>Игрок</Th>
                <SortableTh
                  sortKey="tk_7d"
                  activeKey={filters.sort}
                  direction={filters.order}
                  onSort={(key) => onSort(key as TeamkillSort)}
                  label={teamkillSortLabel('tk_7d')}
                  directionText={SORT_DIRECTION_TEXT}
                  align="right"
                />
                <SortableTh
                  sortKey="tk_30d"
                  activeKey={filters.sort}
                  direction={filters.order}
                  onSort={(key) => onSort(key as TeamkillSort)}
                  label={teamkillSortLabel('tk_30d')}
                  directionText={SORT_DIRECTION_TEXT}
                  align="right"
                />
                <SortableTh
                  sortKey="total"
                  activeKey={filters.sort}
                  direction={filters.order}
                  onSort={(key) => onSort(key as TeamkillSort)}
                  label={teamkillSortLabel('total')}
                  directionText={SORT_DIRECTION_TEXT}
                  align="right"
                />
                <Th align="right">Получал TK</Th>
                <Th>Последний TK</Th>
                <Th>Модерация</Th>
                <Th align="right" width="3rem">
                  <span className="sr-only">Действия</span>
                </Th>
              </TableRow>
            </TableHead>
            <TableBody>
              {rows.map((row) => (
                <TableRow key={row.player_id} interactive>
                  <Td>
                    <PlayerIdentityCell
                      name={row.current_name ?? row.player_id.slice(0, 8)}
                      href={`/all-players/${row.player_id}`}
                      nameClassName="font-medium text-accent no-underline hover:brightness-110"
                      playerId={row.steam_id64 ?? row.eos_id ?? row.player_id}
                    />
                  </Td>
                  <Td numeric>{formatTeamkillCount(row.tk_7d)}</Td>
                  <Td numeric>{formatTeamkillCount(row.tk_30d)}</Td>
                  <Td numeric>{formatTeamkillCount(row.tk_total)}</Td>
                  <Td numeric className="text-ink-3">
                    {formatTeamkillCount(row.victim_of_tk_total)}
                  </Td>
                  <Td className="whitespace-nowrap text-xs text-ink-2">
                    <DateTime value={row.last_tk_at} />
                  </Td>
                  <Td className="whitespace-nowrap text-xs">
                    {/* §2.C: модерация — бейджем, а не янтарным текстом. */}
                    {row.moderation_total > 0 ? (
                      <Badge size="sm" tone="warn">
                        {formatModerationSummary(row)}
                      </Badge>
                    ) : (
                      <span className="text-ink-3">{formatModerationSummary(row)}</span>
                    )}
                  </Td>
                  <Td align="right">
                    <TeamkillRowActions row={row} />
                  </Td>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        }
        renderCard={(row) => (
          <ListCard
            title={row.current_name ?? row.player_id.slice(0, 8)}
            href={`/all-players/${row.player_id}`}
            actions={<TeamkillRowActions row={row} />}
            subtitle={<PlayerIdLine value={row.steam_id64 ?? row.eos_id ?? row.player_id} />}
            meta={
              <>
                <span>
                  TK 7д {formatTeamkillCount(row.tk_7d)} · 30д {formatTeamkillCount(row.tk_30d)} ·
                  всего {formatTeamkillCount(row.tk_total)}
                </span>
                <span>
                  <DateTime value={row.last_tk_at} />
                </span>
              </>
            }
          />
        )}
      />
    </Card>
  );
}

/** «⋯» строки (§2.C): переход в боевой лог и профиль вместо колонки «Переходы». */
function TeamkillRowActions({ row }: { row: TeamkillSummaryRow }) {
  const name = row.current_name ?? row.player_id.slice(0, 8);
  return (
    <RowActions
      label={`Действия: ${name}`}
      title={name}
      cancelLabel="Отмена"
      actions={[
        {
          label: 'Открыть в боевом логе',
          href: buildCombatLogTeamkillHref({ role: 'attacker', playerId: row.player_id }),
        },
        { label: 'Профиль игрока', href: `/all-players/${row.player_id}` },
      ]}
    />
  );
}
