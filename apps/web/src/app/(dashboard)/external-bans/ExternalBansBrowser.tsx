'use client';

import Link from 'next/link';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { LoadMoreFooter } from '@/components/ListControls';
import { LoadFailureState } from '@/components/LoadFailureState';
import {
  Badge,
  type BadgeTone,
  Button,
  Card,
  DateTime,
  EmptyState,
  InlineBanner,
  SearchField,
  Select,
  SkeletonTable,
  Table,
  TableBody,
  TableHead,
  TableRow,
  Td,
  Th,
  Toolbar,
  type ToolbarProps,
} from '@/components/ui';
import { classifyLoadFailure } from '@/lib/data/access';
import {
  type BanSourceView,
  type ExternalBanStatus,
  type ExternalBanView,
  externalBanStatus,
  listBanSources,
  listExternalBans,
} from '@/lib/data/external-bans';
import { playerNames } from '@/lib/data/players';
import { useHolds } from '@/lib/me-context';
import { useCursorList } from '@/lib/use-cursor-list';
import { usePlayerId } from '@/lib/use-player-id';
import { usePolledResource } from '@/lib/use-polled-resource';
import { useUrlFilters } from '@/lib/use-url-filters';
import {
  buildQueryString,
  defaultFilters,
  externalBansQuery,
  hasActiveFilters,
  PAGE_LIMIT,
  parseFilters,
  STATUS_OPTIONS,
  type StatusFilter,
} from './helpers';
import { LocalBanModal } from './LocalBanModal';

const NO_SOURCES: readonly BanSourceView[] = [];
const NO_NAMES: ReadonlyMap<number, string | null> = new Map();

const STATUS_BADGE: Record<ExternalBanStatus, { tone: BadgeTone; label: string }> = {
  active: { tone: 'crit', label: 'Действует' },
  revoked: { tone: 'neutral', label: 'Снят источником' },
  expired: { tone: 'neutral', label: 'Истёк' },
};

const banKey = (ban: ExternalBanView) => ban.id;

/** Nicknames of the known players in the loaded rows (`GET /players/{id}`, cached). */
function useBanPlayerNames(items: readonly ExternalBanView[]): ReadonlyMap<number, string | null> {
  const [names, setNames] = useState<ReadonlyMap<number, string | null>>(NO_NAMES);
  const missingKey = useMemo(() => {
    const missing = new Set<number>();
    for (const ban of items)
      if (ban.player_id !== null && !names.has(ban.player_id)) missing.add(ban.player_id);
    return [...missing].sort((a, b) => a - b).join(',');
  }, [items, names]);
  useEffect(() => {
    if (!missingKey) return;
    let alive = true;
    const wanted = missingKey.split(',').map(Number);
    void playerNames(wanted).then((found) => {
      if (!alive) return;
      setNames((prev) => {
        const next = new Map(prev);
        for (const id of wanted) next.set(id, found.get(id) ?? null);
        return next;
      });
    });
    return () => {
      alive = false;
    };
  }, [missingKey]);
  return names;
}

/** External bans: cursor-paged `GET /external-bans` with the source, status and player filters. */
export function ExternalBansBrowser() {
  const { filters, navigate } = useUrlFilters(parseFilters, buildQueryString);
  const sources =
    usePolledResource('external-bans:sources', () => listBanSources()).data ?? NO_SOURCES;
  const sourceNames = useMemo(() => new Map(sources.map((s) => [s.id, s.name])), [sources]);

  const player = usePlayerId(filters.playerQuery);
  const playerId = player.kind === 'ref' ? Number(player.ref) : undefined;
  // Until the player is one id the list is not requested: it would show every ban.
  const listBlocked = player.kind !== 'none' && player.kind !== 'ref';
  const [failure, setFailure] = useState<unknown>(null);
  const canBan = useHolds('bans:write');
  const [banning, setBanning] = useState<(ExternalBanView & { player_id: number }) | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const fetchPage = useCallback(
    async (cursor: string | null) => {
      if (listBlocked) return { items: [] as ExternalBanView[], nextCursor: null };
      const page = await listExternalBans(
        externalBansQuery(filters, { cursor, limit: PAGE_LIMIT, playerId }),
      );
      return { items: [...page.items], nextCursor: page.next_cursor };
    },
    [filters, playerId, listBlocked],
  );
  const list = useCursorList<ExternalBanView>({
    fetchPage,
    getId: banKey,
    onFirstPageError: (error) => {
      setFailure(error);
      return true;
    },
    onRestart: () => setFailure(null),
  });
  const { items, loading, error, nextCursor, loadingMore } = list;
  const names = useBanPlayerNames(items);
  const loadFailure =
    player.kind === 'failed'
      ? classifyLoadFailure(player.error)
      : failure === null
        ? null
        : classifyLoadFailure(failure);

  const filtersApplied = hasActiveFilters(filters);
  const resetProps: ToolbarProps = filtersApplied
    ? { onReset: () => navigate(defaultFilters()), resetLabel: 'Сбросить фильтр' }
    : {};

  return (
    <div className="space-y-4">
      {player.kind === 'ambiguous' ? (
        <InlineBanner
          tone="warn"
          title="Найдено несколько игроков"
          description={`По запросу «${player.input}» подходят: ${player.candidates
            .map((candidate) => candidate.last_name ?? `#${candidate.id}`)
            .join(', ')}. Уточните ник или введите SteamID64.`}
        />
      ) : null}
      {error && !loadFailure ? (
        <InlineBanner
          tone="crit"
          title="Не удалось загрузить внешние баны"
          description={error}
          action={
            <Button size="sm" onClick={list.retry}>
              Повторить
            </Button>
          }
        />
      ) : null}

      {notice ? <InlineBanner tone="good" title={notice} /> : null}

      <Toolbar
        search={
          <SearchField
            value={filters.playerQuery}
            onCommit={(next) => navigate({ playerQuery: next.trim() })}
            label="Игрок (ник, SteamID64 или EOS ID)"
            placeholder="Ник, SteamID64 или EOS ID"
            clearLabel="Очистить поиск"
          />
        }
        filters={
          <div className="flex flex-wrap items-center gap-2">
            <Select
              aria-label="Источник"
              size="sm"
              value={filters.source}
              onChange={(event) => navigate({ source: event.target.value })}
            >
              <option value="">Все источники</option>
              {sources.map((source) => (
                <option key={source.id} value={String(source.id)}>
                  {source.name}
                </option>
              ))}
            </Select>
            <Select
              aria-label="Состояние"
              size="sm"
              value={filters.status}
              onChange={(event) => navigate({ status: event.target.value as StatusFilter })}
            >
              {STATUS_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </Select>
          </div>
        }
        {...resetProps}
        summary={
          items.length > 0 ? `Загружено: ${items.length}${nextCursor ? '+' : ''}` : undefined
        }
      />

      {loadFailure ? (
        <LoadFailureState failure={loadFailure} subject="внешние баны" onRetry={list.retry} />
      ) : player.kind === 'unknown' ? (
        <EmptyState
          variant="filtered"
          title="Игрок не найден"
          description={`Ни один игрок не подходит под «${player.input}» — ни по нику (включая прошлые), ни по SteamID64 или EOS ID.`}
          action={<Button onClick={() => navigate({ playerQuery: '' })}>Убрать игрока</Button>}
        />
      ) : player.kind === 'ambiguous' ? null : (
        <Card padding="none">
          {(loading || player.kind === 'resolving') && items.length === 0 ? (
            <div className="p-3">
              <SkeletonTable rows={8} cols={6} label="Загружаем внешние баны" />
            </div>
          ) : items.length === 0 ? (
            error ? null : (
              <EmptyState
                variant={filtersApplied ? 'filtered' : 'initial'}
                title={filtersApplied ? 'Ничего не нашлось' : 'Внешних банов пока нет'}
                description={
                  filtersApplied
                    ? 'Ни один бан не подходит под выбранные фильтры.'
                    : 'Баны появятся после первой синхронизации подключённых списков.'
                }
                action={
                  filtersApplied ? (
                    <Button onClick={() => navigate(defaultFilters())}>Сбросить фильтр</Button>
                  ) : null
                }
              />
            )
          ) : (
            <Table ariaLabel="Внешние баны">
              <TableHead>
                <TableRow>
                  <Th>Игрок</Th>
                  <Th>Источник</Th>
                  <Th>Причина</Th>
                  <Th>Выдан</Th>
                  <Th>Истекает</Th>
                  <Th>Состояние</Th>
                  {canBan ? <Th align="right">Действия</Th> : null}
                </TableRow>
              </TableHead>
              <TableBody>
                {items.map((ban) => {
                  const status = STATUS_BADGE[externalBanStatus(ban)];
                  const identity = ban.steam_id ?? ban.eos_id ?? ban.external_id;
                  return (
                    <TableRow key={ban.id}>
                      <Td>
                        {ban.player_id !== null ? (
                          <Link
                            href={`/all-players/${ban.player_id}`}
                            className="text-ink underline-offset-2 hover:underline"
                          >
                            {names.get(ban.player_id) ?? `#${ban.player_id}`}
                          </Link>
                        ) : (
                          <span
                            className="font-mono text-xs text-ink-2"
                            title="Игрок ещё не встречался в панели"
                          >
                            {identity}
                          </span>
                        )}
                      </Td>
                      <Td className="text-ink-2">
                        {sourceNames.get(ban.source_id) ?? `#${ban.source_id}`}
                      </Td>
                      <Td className="max-w-md text-ink-2">{ban.reason ?? '—'}</Td>
                      <Td className="whitespace-nowrap">
                        <DateTime value={ban.source_created_at ?? ban.created_at} />
                      </Td>
                      <Td className="whitespace-nowrap">
                        {ban.expires_at ? <DateTime value={ban.expires_at} /> : 'Навсегда'}
                      </Td>
                      <Td className="whitespace-nowrap">
                        <Badge size="sm" tone={status.tone}>
                          {status.label}
                        </Badge>
                      </Td>
                      {canBan ? (
                        <Td align="right">
                          {ban.active && ban.player_id !== null ? (
                            <Button
                              size="sm"
                              variant="destructive"
                              onClick={() =>
                                setBanning({ ...ban, player_id: ban.player_id as number })
                              }
                            >
                              Локальный бан
                            </Button>
                          ) : null}
                        </Td>
                      ) : null}
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          )}
          <LoadMoreFooter
            bordered
            hasMore={nextCursor !== null}
            loadingMore={loadingMore}
            onLoadMore={list.requestMore}
            endLabel={!loading && items.length > 0 ? 'Больше банов нет' : undefined}
          />
        </Card>
      )}
      {banning ? (
        <LocalBanModal
          ban={banning}
          playerName={names.get(banning.player_id) ?? `#${banning.player_id}`}
          onClose={() => setBanning(null)}
          onDone={() => {
            setBanning(null);
            setNotice('Локальный бан выдан.');
          }}
        />
      ) : null}
    </div>
  );
}
