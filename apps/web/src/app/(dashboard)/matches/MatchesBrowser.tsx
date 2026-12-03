'use client';

import { usePathname, useSearchParams } from 'next/navigation';
import { useCallback, useMemo, useState } from 'react';
import { LoadMoreFooter } from '@/components/ListControls';
import { LoadFailureState } from '@/components/LoadFailureState';
import {
  Button,
  Card,
  DateField,
  EmptyState,
  InlineBanner,
  SearchField,
  Select,
  Toolbar,
  type ToolbarProps,
} from '@/components/ui';
import { classifyLoadFailure } from '@/lib/data/access';
import type { ServerRef } from '@/lib/data/dto';
import { listLayers, listMatches, type MatchDto, matchKey } from '@/lib/data/matches';
import { playerLabel } from '@/lib/data/players';
import { listServerRefs } from '@/lib/data/servers';
import { useCursorList } from '@/lib/use-cursor-list';
import { usePlayerId } from '@/lib/use-player-id';
import { usePolledResource } from '@/lib/use-polled-resource';
import { useUrlFilters } from '@/lib/use-url-filters';
import {
  buildQueryString,
  defaultFilters,
  hasActiveFilters,
  MATCH_DATE_PRESETS,
  type MatchDatePreset,
  matchesQuery,
  PAGE_LIMIT,
  parseFilters,
} from './helpers';
import { MatchTable } from './MatchTable';

const NO_SERVERS: readonly ServerRef[] = [];
const NO_LAYERS: readonly { code: string; name: string }[] = [];

/** Matches list: cursor-paged `GET /matches` with the filters the backend has. */
export function MatchesBrowser() {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const { filters, navigate } = useUrlFilters(parseFilters, buildQueryString);
  const backHref = useMemo(() => {
    const query = searchParams.toString();
    return query ? `${pathname}?${query}` : pathname;
  }, [pathname, searchParams]);

  const servers = usePolledResource('matches:servers', () => listServerRefs()).data ?? NO_SERVERS;
  const layers = usePolledResource('matches:layers', () => listLayers()).data ?? NO_LAYERS;
  const serverNames = useMemo(() => new Map(servers.map((s) => [s.id, s.name])), [servers]);
  const layerNames = useMemo(() => new Map(layers.map((l) => [l.code, l.name])), [layers]);

  const player = usePlayerId(filters.playerQuery);
  const playerId = player.kind === 'ref' ? player.ref : undefined;
  // Until the player is one reference the list is not requested: it would show every match.
  const listBlocked = player.kind !== 'none' && player.kind !== 'ref';
  const [failure, setFailure] = useState<unknown>(null);

  const fetchPage = useCallback(
    async (cursor: string | null) => {
      if (listBlocked) return { items: [] as MatchDto[], nextCursor: null };
      const page = await listMatches(
        matchesQuery(filters, { cursor, limit: PAGE_LIMIT, playerId }),
      );
      return { items: [...page.items], nextCursor: page.next_cursor };
    },
    [filters, playerId, listBlocked],
  );
  const list = useCursorList<MatchDto>({
    fetchPage,
    getId: matchKey,
    onFirstPageError: (error) => {
      setFailure(error);
      return true;
    },
    onRestart: () => setFailure(null),
  });
  const { items, loading, error, nextCursor, loadingMore } = list;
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

  const layerOptions = useMemo(() => {
    // A layer from the URL that the list does not know stays selectable.
    const known = layers.some((layer) => layer.code === filters.layer);
    return filters.layer && !known
      ? [...layers, { code: filters.layer, name: filters.layer }]
      : layers;
  }, [layers, filters.layer]);

  return (
    <div className="space-y-4">
      {player.kind === 'ambiguous' ? (
        <InlineBanner
          tone="warn"
          title="Найдено несколько игроков"
          description={`По запросу «${player.input}» подходят: ${player.candidates
            .map(playerLabel)
            .join(', ')}. Уточните ник или введите SteamID64.`}
        />
      ) : null}
      {error && !loadFailure ? (
        <InlineBanner
          tone="crit"
          title="Не удалось загрузить матчи"
          description={error}
          action={
            <Button size="sm" onClick={list.retry}>
              Повторить
            </Button>
          }
        />
      ) : null}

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
              aria-label="Сервер"
              size="sm"
              value={filters.server}
              onChange={(event) => navigate({ server: event.target.value })}
            >
              <option value="">Все серверы</option>
              {servers.map((server) => (
                <option key={server.id} value={server.id}>
                  {server.name}
                </option>
              ))}
            </Select>
            <Select
              aria-label="Карта"
              size="sm"
              value={filters.layer}
              onChange={(event) => navigate({ layer: event.target.value })}
            >
              <option value="">Все карты</option>
              {layerOptions.map((layer) => (
                <option key={layer.code} value={layer.code}>
                  {layer.name}
                </option>
              ))}
            </Select>
            <Select
              aria-label="Период"
              size="sm"
              value={filters.preset}
              onChange={(event) => navigate({ preset: event.target.value as MatchDatePreset })}
            >
              {MATCH_DATE_PRESETS.map((preset) => (
                <option key={preset.value} value={preset.value}>
                  {preset.label}
                </option>
              ))}
            </Select>
            {filters.preset === 'custom' ? (
              <>
                <DateField
                  aria-label="С"
                  size="sm"
                  className="w-32"
                  value={filters.from}
                  onChange={(from) => navigate({ from })}
                />
                <DateField
                  aria-label="По"
                  size="sm"
                  className="w-32"
                  value={filters.to}
                  onChange={(to) => navigate({ to })}
                />
              </>
            ) : null}
          </div>
        }
        {...resetProps}
        summary={
          items.length > 0 ? `Загружено: ${items.length}${nextCursor ? '+' : ''}` : undefined
        }
      />

      {loadFailure ? (
        <LoadFailureState failure={loadFailure} subject="список матчей" onRetry={list.retry} />
      ) : player.kind === 'unknown' ? (
        <EmptyState
          variant="filtered"
          title="Игрок не найден"
          description={`Ни один игрок не подходит под «${player.input}» — ни по нику (включая прошлые), ни по SteamID64 или EOS ID.`}
          action={<Button onClick={() => navigate({ playerQuery: '' })}>Убрать игрока</Button>}
        />
      ) : player.kind === 'ambiguous' ? null : (
        <Card padding="none">
          <MatchTable
            items={items}
            loading={loading || player.kind === 'resolving'}
            failed={error !== null}
            filtersApplied={filtersApplied}
            defaultWindow={filters.preset === '24h'}
            serverNames={serverNames}
            layerNames={layerNames}
            backHref={backHref}
            onResetFilters={() => navigate(defaultFilters())}
          />
          <LoadMoreFooter
            bordered
            hasMore={nextCursor !== null}
            loadingMore={loadingMore}
            onLoadMore={list.requestMore}
            endLabel={!loading && items.length > 0 ? 'Больше матчей нет' : undefined}
          />
        </Card>
      )}
    </div>
  );
}
