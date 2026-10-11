'use client';

import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useCallback, useMemo, useState } from 'react';
import {
  FilterDrawer,
  LoadMoreFooter,
  PeriodFields,
  ServerFilter,
} from '@/components/ListControls';
import {
  Badge,
  type BadgeTone,
  Button,
  Card,
  ChevronDownIcon,
  ChevronUpIcon,
  EmptyState,
  FieldRow,
  InlineBanner,
  PageContainer,
  PageHeader,
  SearchField,
  SegmentedControl,
  Select,
  Skeleton,
  StatusDot,
} from '@/components/ui';
import { apiFetch } from '@/lib/api';
import { COMMON_DATE_PRESETS } from '@/lib/date-range';
import { mergeServerOptions, type ServerOption } from '@/lib/list-filters';
import { describeLoadError } from '@/lib/load-error';
import { useCursorList } from '@/lib/use-cursor-list';
import { useLiveSubscription } from '@/lib/use-live-bus';
import { useApiResource, usePolledResource } from '@/lib/use-polled-resource';
import {
  buildCountApiQuery,
  buildListApiQuery,
  buildQueryString,
  formatDateTime,
  formatDuration,
  INITIATOR_QUERY_MAX_LENGTH,
  mapChain,
  PAGE_LIMIT,
  parseFilters,
  RESULT_OPTIONS,
  type ResultTone,
  resultLabel,
  resultTone,
  serverOptionsFromVotes,
  shortServerName,
  VOTE_TYPE_OPTIONS,
  type VoteBallot,
  type VoteDetail,
  type VoteFilters,
  type VoteListItem,
  type VoteListResponse,
  voteTypeLabel,
} from './helpers';

interface ServersResponse {
  items: ServerOption[];
}

const NO_SERVERS: ServerOption[] = [];

const voteId = (vote: VoteListItem) => vote.id;

/**
 * Исход голосования красит бейдж. Цвет здесь только ускоряет просмотр: сам
 * бейдж называет исход словом, поэтому ничего не теряется (дизайн-система, §5).
 */
const RESULT_BADGE_TONE: Record<ResultTone, BadgeTone> = {
  passed: 'good',
  failed: 'crit',
  cancelled: 'warn',
  pending: 'neutral',
};

const ORDER_ITEMS = [
  { value: 'desc', label: 'Сначала новые' },
  { value: 'asc', label: 'Сначала старые' },
];

export function VotesBrowser() {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const filters = useMemo(() => parseFilters(searchParams), [searchParams]);
  const [drawerOpen, setDrawerOpen] = useState(false);

  const fetchPage = useCallback(
    (cursor: string | null) =>
      apiFetch<VoteListResponse>(
        `/api/v1/votes?${buildListApiQuery(filters, { cursor, limit: PAGE_LIMIT })}`,
      ).then((data) => ({ items: data.items, nextCursor: data.next_cursor })),
    [filters],
  );
  const list = useCursorList({ fetchPage, getId: voteId });
  const { items, loading, error, refreshHead } = list;

  // The key is the filters, not the URL: the URL embeds `now`, which a live
  // refresh must be able to advance.
  const count = usePolledResource<{ total: number }>(
    `votes-count:${buildQueryString(filters)}`,
    (signal) => apiFetch(`/api/v1/votes/count?${buildCountApiQuery(filters)}`, { signal }),
  );
  const total = count.data?.total ?? null;
  const refreshCount = count.refresh;
  const fetchedServers =
    useApiResource<ServersResponse>('/api/v1/servers').data?.items ?? NO_SERVERS;

  const navigate = useCallback(
    (partial: Partial<VoteFilters>) => {
      const nextFilters: VoteFilters = { ...filters, ...partial };
      const qs = buildQueryString(nextFilters);
      router.replace(qs ? `${pathname}?${qs}` : pathname);
    },
    [filters, pathname, router],
  );

  const onVoteEnded = useCallback(() => {
    void refreshCount();
    if (filters.order === 'desc') refreshHead();
  }, [filters.order, refreshCount, refreshHead]);
  useLiveSubscription('vote.ended', onVoteEnded);

  const serverOptions = useMemo(
    () => mergeServerOptions(fetchedServers, serverOptionsFromVotes(items)),
    [fetchedServers, items],
  );

  const filtersApplied =
    filters.initiatorQuery.trim() !== '' ||
    filters.voteType !== '' ||
    filters.result !== '' ||
    filters.servers.length > 0 ||
    filters.preset !== 'all';

  return (
    <PageContainer>
      <PageHeader
        title="Голосования"
        meta={<span>всего: {total === null ? '…' : total}</span>}
        actions={
          <Button className="lg:hidden" onClick={() => setDrawerOpen(true)}>
            Фильтры
          </Button>
        }
      />

      {error ? (
        <InlineBanner
          tone="crit"
          title="Не удалось загрузить голосования"
          description={error}
          action={
            <Button size="sm" onClick={list.retry}>
              Повторить
            </Button>
          }
        />
      ) : null}

      <div className="flex gap-6">
        <aside className="hidden w-64 shrink-0 lg:block">
          <Card>
            <FilterPanel filters={filters} servers={serverOptions} onChange={navigate} />
          </Card>
        </aside>

        <div className="min-w-0 flex-1 space-y-3">
          <VoteCards
            items={items}
            loading={loading}
            failed={error !== null}
            filtersApplied={filtersApplied}
          />

          <div ref={list.sentinelRef} />

          <LoadMoreFooter
            hasMore={list.nextCursor !== null}
            loadingMore={list.loadingMore}
            onLoadMore={list.requestMore}
            endLabel={!loading && items.length > 0 ? 'Больше голосований нет' : undefined}
          />
        </div>
      </div>

      <FilterDrawer open={drawerOpen} onClose={() => setDrawerOpen(false)}>
        <FilterPanel filters={filters} servers={serverOptions} onChange={navigate} />
      </FilterDrawer>
    </PageContainer>
  );
}

function FilterPanel({
  filters,
  servers,
  onChange,
}: {
  filters: VoteFilters;
  servers: ServerOption[];
  onChange: (partial: Partial<VoteFilters>) => void;
}) {
  return (
    <div className="space-y-4">
      <FieldRow label="Инициатор">
        <SearchField
          value={filters.initiatorQuery}
          onCommit={(value) =>
            onChange({ initiatorQuery: value.trim().slice(0, INITIATOR_QUERY_MAX_LENGTH) })
          }
          label="Поиск по инициатору"
          placeholder="Ник инициатора"
          clearLabel="Очистить поиск по инициатору"
        />
      </FieldRow>

      <FieldRow label="Тип">
        <Select
          value={filters.voteType}
          onChange={(event) =>
            onChange({ voteType: event.target.value as VoteFilters['voteType'] })
          }
        >
          <option value="">Все</option>
          {VOTE_TYPE_OPTIONS.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </Select>
      </FieldRow>

      <FieldRow label="Исход">
        <Select
          value={filters.result}
          onChange={(event) => onChange({ result: event.target.value as VoteFilters['result'] })}
        >
          <option value="">Любой</option>
          {RESULT_OPTIONS.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </Select>
      </FieldRow>

      <PeriodFields presets={COMMON_DATE_PRESETS} filters={filters} onChange={onChange} />

      <div className="space-y-1">
        <p className="text-xs font-medium text-ink-2">Сортировка</p>
        <SegmentedControl
          ariaLabel="Сортировка голосований"
          items={ORDER_ITEMS}
          value={filters.order}
          onChange={(value) => onChange({ order: value as VoteFilters['order'] })}
          size="sm"
        />
      </div>

      <ServerFilter
        servers={servers}
        selected={filters.servers}
        onChange={(ids) => onChange({ servers: ids })}
      />
    </div>
  );
}

function VoteCards({
  items,
  loading,
  failed,
  filtersApplied,
}: {
  items: VoteListItem[];
  loading: boolean;
  /** The list request failed: an empty list then means "unknown", not "no votes". */
  failed: boolean;
  filtersApplied: boolean;
}) {
  if (loading && items.length === 0) {
    return (
      <Card padding="sm">
        <Skeleton variant="block" count={5} label="Загрузка голосований" />
      </Card>
    );
  }
  if (!loading && items.length === 0 && failed) return null;
  if (!loading && items.length === 0) {
    return (
      <Card padding="none">
        <EmptyState
          variant={filtersApplied ? 'filtered' : 'initial'}
          title={filtersApplied ? 'Нет совпадений.' : 'Голосований ещё не было'}
          description={
            filtersApplied
              ? 'Ни одно голосование не подходит под включённые фильтры.'
              : 'Панель ещё не записала ни одного голосования на серверах.'
          }
        />
      </Card>
    );
  }
  return (
    <div className="space-y-3">
      {items.map((vote) => (
        <VoteCard key={vote.id} vote={vote} />
      ))}
    </div>
  );
}

function VoteCard({ vote }: { vote: VoteListItem }) {
  const [expanded, setExpanded] = useState(false);
  const [ballots, setBallots] = useState<VoteBallot[] | null>(null);
  const [ballotsLoading, setBallotsLoading] = useState(false);
  const [ballotsError, setBallotsError] = useState<string | null>(null);

  const tone = resultTone(vote.result);
  const chain = mapChain(vote);

  const loadBallots = useCallback(() => {
    setBallotsLoading(true);
    setBallotsError(null);
    apiFetch<VoteDetail>(`/api/v1/votes/${vote.id}`)
      .then((data) => setBallots(data.ballots))
      .catch((err: unknown) => setBallotsError(describeLoadError(err)))
      .finally(() => setBallotsLoading(false));
  }, [vote.id]);

  const toggle = useCallback(() => {
    const next = !expanded;
    setExpanded(next);
    if (next && ballots === null && !ballotsLoading) loadBallots();
  }, [expanded, ballots, ballotsLoading, loadBallots]);

  return (
    <Card padding="none">
      <div className="flex flex-wrap items-start justify-between gap-3 p-3">
        <div className="min-w-0 space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone="neutral" title={vote.server_name ?? undefined}>
              {shortServerName(vote)}
            </Badge>
            <Badge tone="neutral">{voteTypeLabel(vote.vote_type)}</Badge>
            <span className="text-xs text-ink-3">{formatDateTime(vote.started_at)}</span>
          </div>

          <p className="text-[13px] text-ink-2">
            Инициатор:{' '}
            {vote.initiator_player_id ? (
              <Link
                href={`/all-players/${vote.initiator_player_id}`}
                className="text-accent no-underline hover:brightness-110"
              >
                {vote.initiator_nickname ?? vote.initiator_player_id.slice(0, 8)}
              </Link>
            ) : (
              <span className="text-ink-3">—</span>
            )}
          </p>

          {chain.length > 0 ? (
            <div className="flex flex-wrap items-center gap-1.5 text-xs text-ink-2">
              {chain.map((entry, index) => (
                <span key={`${vote.id}-map-${index}`} className="flex items-center gap-1.5">
                  {index > 0 ? (
                    <span aria-hidden="true" className="text-ink-3">
                      →
                    </span>
                  ) : null}
                  <span className="rounded-ctl bg-raised px-1.5 py-0.5">{entry}</span>
                </span>
              ))}
            </div>
          ) : null}
        </div>

        <div className="flex shrink-0 flex-col items-end gap-1.5 text-right">
          <Badge tone={RESULT_BADGE_TONE[tone]}>{resultLabel(vote.result)}</Badge>
          <span className="text-[13px] tabular-nums text-ink">
            {vote.votes_collected}
            <span className="text-ink-3">/{vote.votes_required}</span>
          </span>
          <span className="text-2xs text-ink-3">{formatDuration(vote.duration_seconds)}</span>
        </div>
      </div>

      <button
        type="button"
        onClick={toggle}
        aria-expanded={expanded}
        className="flex h-8 w-full items-center justify-between border-t border-line px-3 text-xs text-ink-2 transition-colors duration-150 hover:bg-raised/40 hover:text-ink"
      >
        <span>Проголосовавшие ({vote.ballot_count})</span>
        {expanded ? (
          <ChevronUpIcon className="size-3.5" />
        ) : (
          <ChevronDownIcon className="size-3.5" />
        )}
      </button>

      {expanded ? (
        <div className="border-t border-line p-3">
          {ballotsLoading ? (
            <Skeleton variant="text" count={2} label="Загрузка поимённых голосов" />
          ) : ballotsError ? (
            <InlineBanner
              tone="crit"
              title="Не удалось загрузить поимённые голоса"
              description={ballotsError}
              action={
                <Button size="sm" onClick={loadBallots}>
                  Повторить
                </Button>
              }
            />
          ) : ballots && ballots.length > 0 ? (
            <ul className="flex flex-wrap gap-2">
              {ballots.map((ballot) => (
                <li key={`${vote.id}-${ballot.player_id}`}>
                  <Link
                    href={`/all-players/${ballot.player_id}`}
                    className="inline-flex h-7 items-center gap-1.5 rounded-ctl border border-line bg-raised px-2 text-xs text-ink no-underline transition-colors duration-150 hover:bg-line-2"
                  >
                    <span className="truncate">{ballot.nickname}</span>
                    <StatusDot
                      state={ballot.choice === 'yes' ? 'good' : 'crit'}
                      label={ballot.choice === 'yes' ? 'за' : 'против'}
                      size="sm"
                    />
                  </Link>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-xs text-ink-3">Поимённых голосов нет.</p>
          )}
        </div>
      ) : null}
    </Card>
  );
}
