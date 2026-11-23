'use client';

import { Fragment, useCallback, useEffect, useRef, useState } from 'react';
import { PlayerIdentityCell } from '@/components/PlayerIdentityCell';
import { ListCard, ResponsiveList } from '@/components/templates';
import {
  Badge,
  type BadgeTone,
  Button,
  Card,
  Checkbox,
  ChevronDownIcon,
  DateTime,
  EmptyState,
  InlineBanner,
  PageContainer,
  PageHeader,
  Pagination,
  SearchField,
  Select,
  Skeleton,
  Table,
  TableBody,
  TableHead,
  TableRow,
  Td,
  Th,
  Toolbar,
  type ToolbarProps,
} from '@/components/ui';
import { apiFetch, describeHttpError } from '@/lib/api';
import { formatDateTimeRu } from '@/lib/format';
import { useApiResource } from '@/lib/use-polled-resource';
import { useUrlFilters } from '@/lib/use-url-filters';
import {
  type BanStatusLike,
  banStatusBadge,
  buildApiQuery,
  buildQueryString,
  type ExternalBansFilters,
  identityLabel,
  parseFilters,
  trustLevelLabel,
} from './helpers';

interface RegistryBan {
  id: string;
  source_id: string;
  source_name: string;
  trust_level: string;
  discord_url: string | null;
  nickname: string | null;
  reason: string | null;
  admin_name: string | null;
  issued_at: string | null;
  expires_at: string | null;
  revoked_at: string | null;
  is_active: boolean;
  is_permanent: boolean;
}

interface RegistryRow {
  steam_id64: string | null;
  eos_id: string | null;
  player_id: string | null;
  panel_nickname: string | null;
  bans: RegistryBan[];
  active_source_count: number;
}

interface RegistryResponse {
  rows: RegistryRow[];
  total: number;
  limit: number;
  offset: number;
}

interface BanSourceOption {
  id: string;
  name: string;
}

function isBanSourceOptionArray(value: unknown): value is BanSourceOption[] {
  return (
    Array.isArray(value) &&
    value.every(
      (item) =>
        typeof item === 'object' &&
        item !== null &&
        typeof (item as Record<string, unknown>).id === 'string' &&
        typeof (item as Record<string, unknown>).name === 'string',
    )
  );
}

/** Доверие к источнику — категория, а не состояние системы: пилюля, а не цвет строки. */
const NO_SOURCES: BanSourceOption[] = [];

const TRUST_TONE: Record<string, BadgeTone> = {
  trusted: 'good',
  normal: 'accent',
  low: 'warn',
};

/** Тон статуса бана. Смысл всё равно несёт подпись из {@link banStatusBadge} (§5). */
function banStatusTone(ban: BanStatusLike): BadgeTone {
  if (!ban.is_active) return 'neutral';
  return ban.is_permanent ? 'crit' : 'warn';
}

/** `useUrlFilters` adjuster: changing what is searched goes back to the first page of the registry. */
function resetOffsetOnFilterChange(
  next: ExternalBansFilters,
  partial: Partial<ExternalBansFilters>,
) {
  const changesQuery =
    partial.q !== undefined ||
    partial.permanentOnly !== undefined ||
    partial.sourceId !== undefined;
  return changesQuery ? { ...next, offset: 0 } : next;
}

export function ExternalBansBrowser() {
  const { filters, navigate } = useUrlFilters(
    parseFilters,
    buildQueryString,
    resetOffsetOnFilterChange,
  );

  const [rows, setRows] = useState<RegistryRow[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [expandedKey, setExpandedKey] = useState<string | null>(null);
  const loadRequestId = useRef(0);

  const sourcesResource = useApiResource<unknown>('/api/v1/ban-sources/options');
  const sources = isBanSourceOptionArray(sourcesResource.data) ? sourcesResource.data : NO_SOURCES;

  const load = useCallback(async () => {
    const requestId = ++loadRequestId.current;
    setLoading(true);
    setError(null);
    try {
      const data = await apiFetch<RegistryResponse>(
        `/api/v1/external-bans?${buildApiQuery(filters)}`,
      );
      if (requestId !== loadRequestId.current) return;
      setRows(data.rows);
      setTotal(data.total);
    } catch (e) {
      if (requestId === loadRequestId.current) setError(describeHttpError(e));
    } finally {
      if (requestId === loadRequestId.current) setLoading(false);
    }
  }, [filters]);

  useEffect(() => {
    void load();
  }, [load]);

  const filtersApplied = filters.q !== '' || filters.permanentOnly || filters.sourceId !== '';
  const page = Math.floor(filters.offset / filters.limit) + 1;
  const pageCount = Math.max(1, Math.ceil(total / filters.limit));

  function resetFilters() {
    navigate({ q: '', permanentOnly: false, sourceId: '' });
  }

  const resetProps: ToolbarProps = filtersApplied
    ? { onReset: resetFilters, resetLabel: 'Сбросить фильтр' }
    : {};

  return (
    <PageContainer width="wide">
      <PageHeader
        title="Внешние баны"
        subtitle="Агрегированный реестр банов из подключённых внешних источников."
      />

      {error ? (
        <InlineBanner
          tone="crit"
          title="Не удалось загрузить реестр"
          description={error}
          action={
            <Button size="sm" onClick={() => void load()}>
              Повторить
            </Button>
          }
        />
      ) : null}

      <Toolbar
        search={
          <SearchField
            value={filters.q}
            onCommit={(next) => navigate({ q: next.trim() })}
            label="Поиск по реестру"
            placeholder="Ник, SteamID64, EOS ID или причина"
            clearLabel="Очистить поиск"
          />
        }
        filters={
          <>
            <Checkbox
              label="Только перманентные"
              checked={filters.permanentOnly}
              onChange={(e) => navigate({ permanentOnly: e.target.checked })}
            />
            <Select
              aria-label="Источник бана"
              value={filters.sourceId}
              onChange={(e) => navigate({ sourceId: e.target.value })}
            >
              <option value="">Все источники</option>
              {sources.map((source) => (
                <option key={source.id} value={source.id}>
                  {source.name}
                </option>
              ))}
            </Select>
          </>
        }
        {...resetProps}
        summary={
          rows.length > 0
            ? `${filters.offset + 1}–${filters.offset + rows.length} из ${total}`
            : undefined
        }
      />

      {loading ? (
        <Skeleton variant="card" count={3} label="Загрузка реестра внешних банов" />
      ) : rows.length === 0 ? (
        <Card padding="none">
          <EmptyState
            variant={filtersApplied ? 'filtered' : 'initial'}
            title={filtersApplied ? 'Ничего не нашлось' : 'Реестр пуст'}
            description={
              filtersApplied
                ? 'Ни один игрок не подходит под запрос и выбранные фильтры.'
                : 'Подключённые источники ещё не прислали ни одного бана.'
            }
            action={filtersApplied ? <Button onClick={resetFilters}>Сбросить фильтр</Button> : null}
          />
        </Card>
      ) : (
        <Card padding="none">
          {/* §2.C: реестр — таблица шаблона 1.3, раскрытие строки показывает баны. */}
          <ResponsiveList
            label="Реестр внешних банов"
            framed={false}
            items={rows}
            getKey={rowKey}
            table={
              <Table ariaLabel="Реестр внешних банов">
                <TableHead>
                  <tr>
                    <Th>Игрок</Th>
                    <Th>Источники</Th>
                    <Th>Активен</Th>
                    <Th>Срок</Th>
                    <Th align="right" width="3rem">
                      <span className="sr-only">Баны</span>
                    </Th>
                  </tr>
                </TableHead>
                <TableBody>
                  {rows.map((row) => {
                    const key = rowKey(row);
                    const expanded = expandedKey === key;
                    return (
                      <Fragment key={key}>
                        <TableRow>
                          <Td>
                            <PlayerIdentityCell
                              name={identityLabel(row)}
                              href={row.player_id ? `/all-players/${row.player_id}` : undefined}
                              nameClassName="font-medium text-accent no-underline hover:brightness-110"
                              playerId={row.steam_id64 ?? row.eos_id}
                            />
                          </Td>
                          <Td>
                            <SourceBadges row={row} />
                          </Td>
                          <Td>
                            <ActiveBadge row={row} />
                          </Td>
                          <Td className="whitespace-nowrap text-xs text-ink-2">{banTerm(row)}</Td>
                          <Td align="right">
                            <ExpandToggle
                              row={row}
                              expanded={expanded}
                              onToggle={() => setExpandedKey(expanded ? null : key)}
                            />
                          </Td>
                        </TableRow>
                        {expanded ? (
                          <tr>
                            <td colSpan={5} className="px-3 pb-3">
                              <BanList bans={row.bans} />
                            </td>
                          </tr>
                        ) : null}
                      </Fragment>
                    );
                  })}
                </TableBody>
              </Table>
            }
            renderCard={(row) => {
              const key = rowKey(row);
              const expanded = expandedKey === key;
              return (
                <div>
                  <ListCard
                    title={identityLabel(row)}
                    href={row.player_id ? `/all-players/${row.player_id}` : undefined}
                    status={<ActiveBadge row={row} />}
                    subtitle={<SourceBadges row={row} />}
                    meta={banTerm(row)}
                    actions={
                      <ExpandToggle
                        row={row}
                        expanded={expanded}
                        onToggle={() => setExpandedKey(expanded ? null : key)}
                      />
                    }
                  />
                  {expanded ? (
                    <div className="px-3 pb-3">
                      <BanList bans={row.bans} />
                    </div>
                  ) : null}
                </div>
              );
            }}
          />
        </Card>
      )}

      {!loading && rows.length > 0 && (pageCount > 1 || page > 1) ? (
        <div className="flex justify-end">
          <Pagination
            page={page}
            pageCount={pageCount}
            onChange={(next) => navigate({ offset: (next - 1) * filters.limit })}
            allowJump
            labels={{
              previous: 'Назад',
              next: 'Вперёд',
              page: (current, of) => `Стр. ${current} из ${of}`,
            }}
          />
        </div>
      ) : null}
    </PageContainer>
  );
}

const rowKey = (row: RegistryRow) => `${row.steam_id64 ?? ''}:${row.eos_id ?? ''}`;

/** Источники банов игрока — по одному бейджу на источник. */
function SourceBadges({ row }: { row: RegistryRow }) {
  const names = [...new Set(row.bans.map((ban) => ban.source_name))];
  return (
    <span className="flex flex-wrap gap-1">
      {names.map((name) => (
        <Badge key={name} size="sm">
          {name}
        </Badge>
      ))}
    </span>
  );
}

function ActiveBadge({ row }: { row: RegistryRow }) {
  return row.active_source_count > 0 ? (
    <Badge tone="crit">Активен в {row.active_source_count}</Badge>
  ) : (
    <span className="text-xs text-ink-3">не активен</span>
  );
}

/** Срок по действующим банам: «навсегда», если хоть один перманентный, иначе самый поздний конец. */
function banTerm(row: RegistryRow): string {
  const active = row.bans.filter((ban) => ban.is_active);
  if (active.length === 0) return '—';
  if (active.some((ban) => ban.is_permanent || !ban.expires_at)) return 'навсегда';
  const last = active
    .map((ban) => ban.expires_at as string)
    .sort()
    .at(-1);
  return last ? `до ${formatDateTimeRu(last)}` : '—';
}

/** Раскрытие строки (Collapsible): имя кнопки называет число банов. */
function ExpandToggle({
  row,
  expanded,
  onToggle,
}: {
  row: RegistryRow;
  expanded: boolean;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      aria-expanded={expanded}
      aria-label={expanded ? 'Скрыть' : `Показать (${row.bans.length})`}
      title={expanded ? 'Скрыть баны' : `Баны: ${row.bans.length}`}
      onClick={onToggle}
      className="relative z-10 inline-flex h-7 items-center gap-1 rounded-ctl px-1.5 text-xs text-ink-3 transition-colors duration-150 hover:bg-raised hover:text-ink pointer-coarse:h-10 pointer-coarse:min-w-10 pointer-coarse:justify-center"
    >
      <span className="font-mono tabular-nums">{row.bans.length}</span>
      <ChevronDownIcon
        aria-hidden
        className={`size-3.5 transition-transform ${expanded ? 'rotate-180' : ''}`}
      />
    </button>
  );
}

function BanList({ bans }: { bans: RegistryBan[] }) {
  return (
    <ul
      aria-label="Баны игрока"
      className="divide-y divide-line rounded-ctl border border-line bg-raised/30"
    >
      {bans.map((ban) => {
        const status = banStatusBadge(ban);
        return (
          <li key={ban.id} className="p-2 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                <span className="text-ink-2">{ban.source_name}</span>
                <Badge size="sm" tone={TRUST_TONE[ban.trust_level] ?? 'neutral'}>
                  {trustLevelLabel(ban.trust_level)}
                </Badge>
                <Badge size="sm" tone={banStatusTone(ban)}>
                  {status.label}
                </Badge>
              </div>
              <span className="text-ink-3">
                <DateTime value={ban.issued_at} />
                {ban.expires_at ? ` → ${formatDateTimeRu(ban.expires_at)}` : ''}
              </span>
            </div>
            {ban.reason ? <p className="mt-1 text-ink-2">{ban.reason}</p> : null}
            {ban.admin_name ? <p className="mt-0.5 text-ink-3">Админ: {ban.admin_name}</p> : null}
          </li>
        );
      })}
    </ul>
  );
}
