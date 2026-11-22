'use client';

import Link from 'next/link';
import { useCallback, useId, useMemo, useState } from 'react';
import { FilterDrawer, LoadMoreFooter } from '@/components/ListControls';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/shadcn/popover';
import { FeedAvatar, FeedCard, FeedDay, groupByDay } from '@/components/templates';
import {
  Badge,
  Button,
  DateField,
  DateTime,
  EmptyState,
  InlineBanner,
  isoToRuDate,
  PageContainer,
  PageHeader,
  SearchField,
  SegmentedControl,
  Select,
  SkeletonTable,
  Toolbar,
  type ToolbarProps,
} from '@/components/ui';
import { CalendarIcon, ChevronDownIcon } from '@/components/ui/icons';
import { apiFetch } from '@/lib/api';
import { describeHttpStatus, describeLoadError } from '@/lib/load-error';
import { useCursorList } from '@/lib/use-cursor-list';
import { useApiResource } from '@/lib/use-polled-resource';

interface FeedNote {
  id: string;
  player_id: string;
  target: { id: string; name: string };
  author: { id: string; name: string; role_color: string | null; role_name: string | null };
  body: string;
  created_at: string;
  updated_at: string | null;
  edited: boolean;
  deleted: boolean;
  deleted_at: string | null;
  deleted_by: { id: string; name: string | null } | null;
}

interface FeedResponse {
  items: FeedNote[];
  next_cursor: string | null;
  can_view_deleted: boolean;
}

interface Author {
  id: string;
  name: string;
  role_color: string | null;
  role_name: string | null;
}

const NO_AUTHORS: Author[] = [];

const noteId = (note: FeedNote) => note.id;
const BODY_TRUNCATE = 160;
/** Rows `GET /api/v1/notes/export` stops at (`EXPORT_MAX` in the API route). */
const EXPORT_MAX_ROWS = 10_000;

function parseDateInput(value: string): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const [year = Number.NaN, month = Number.NaN, day = Number.NaN] = value
    .split('-')
    .map((part) => Number.parseInt(part, 10));
  const date = new Date(year, month - 1, day);
  date.setHours(0, 0, 0, 0);
  return date;
}

function endOfDay(reference: Date): Date {
  const day = new Date(reference);
  day.setHours(23, 59, 59, 999);
  return day;
}

function buildParams(filters: {
  q: string;
  player: string;
  author: string;
  dateFrom: string;
  dateTo: string;
  includeDeleted: boolean;
}): URLSearchParams {
  const params = new URLSearchParams();
  if (filters.q.trim()) params.set('q', filters.q.trim());
  if (filters.player.trim()) params.set('player', filters.player.trim());
  if (filters.author) params.set('author', filters.author);
  const from = parseDateInput(filters.dateFrom);
  if (from) params.set('dateFrom', from.toISOString());
  const to = parseDateInput(filters.dateTo);
  if (to) params.set('dateTo', endOfDay(to).toISOString());
  // The server enforces `can_view_deleted` itself; the client only gates the checkbox, so the
  // echoed value flipping after the first load does not trigger a second identical request.
  if (filters.includeDeleted) params.set('includeDeleted', 'true');
  return params;
}

export default function NotesFeedPage() {
  const [canViewDeleted, setCanViewDeleted] = useState(false);
  const authorsResource = useApiResource<{ items: Author[] }>('/api/v1/notes/authors');
  const authors = authorsResource.data?.items ?? NO_AUTHORS;
  const [exporting, setExporting] = useState(false);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());

  const [q, setQ] = useState('');
  const [player, setPlayer] = useState('');
  const [author, setAuthor] = useState('');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [includeDeleted, setIncludeDeleted] = useState(false);

  const [drawerOpen, setDrawerOpen] = useState(false);

  const filters = useMemo(
    () => ({ q, player, author, dateFrom, dateTo, includeDeleted }),
    [q, player, author, dateFrom, dateTo, includeDeleted],
  );
  const fetchPage = useCallback(
    (cursor: string | null) => {
      const params = buildParams(filters);
      if (cursor) params.set('cursor', cursor);
      return apiFetch<FeedResponse>(`/api/v1/notes?${params.toString()}`).then((body) => ({
        items: body.items,
        nextCursor: body.next_cursor,
        canViewDeleted: body.can_view_deleted,
      }));
    },
    [filters],
  );
  const list = useCursorList({
    fetchPage,
    getId: noteId,
    onFirstPage: (page) => setCanViewDeleted(page.canViewDeleted),
  });
  const { items: rows, loading, error, setError } = list;
  // День — разделителем «СЕГОДНЯ · 22 НОЯБРЯ», у записи только время (§1.2, как в чате и аудите).
  const days = useMemo(() => groupByDay(rows, (note) => note.created_at), [rows]);

  async function exportCsv() {
    setExporting(true);
    setError(null);
    try {
      const params = buildParams(filters);
      const res = await fetch(`/api/v1/notes/export?${params.toString()}`, {
        credentials: 'include',
        cache: 'no-store',
      });
      if (!res.ok) {
        setError(describeHttpStatus(res.status));
        return;
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = `notes-${new Date().toISOString().slice(0, 10)}.csv`;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      URL.revokeObjectURL(url);
    } catch (e) {
      setError(describeLoadError(e));
    } finally {
      setExporting(false);
    }
  }

  function toggleExpand(id: string) {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  const filtersApplied =
    q.trim() !== '' ||
    player.trim() !== '' ||
    author !== '' ||
    dateFrom !== '' ||
    dateTo !== '' ||
    includeDeleted;

  function resetFilters() {
    setQ('');
    setPlayer('');
    setAuthor('');
    setDateFrom('');
    setDateTo('');
    setIncludeDeleted(false);
  }

  function applyFilters(partial: Partial<NotesFilters>) {
    if (partial.player !== undefined) setPlayer(partial.player);
    if (partial.author !== undefined) setAuthor(partial.author);
    if (partial.dateFrom !== undefined) setDateFrom(partial.dateFrom);
    if (partial.dateTo !== undefined) setDateTo(partial.dateTo);
    if (partial.includeDeleted !== undefined) setIncludeDeleted(partial.includeDeleted);
  }

  const activeFilterCount = [
    player.trim() !== '',
    author !== '',
    dateFrom !== '' || dateTo !== '',
    includeDeleted,
  ].filter(Boolean).length;

  const resetProps: ToolbarProps = filtersApplied
    ? { onReset: resetFilters, resetLabel: 'Сбросить фильтр' }
    : {};

  return (
    <PageContainer width="wide">
      <PageHeader
        title="Заметки"
        subtitle="Заметки персонала об игроках: накопленное знание об игроках и подотчётность стаффа."
        actions={
          <Button
            onClick={() => void exportCsv()}
            loading={exporting}
            title={`Экспорт CSV: не более ${EXPORT_MAX_ROWS.toLocaleString('ru-RU')} заметок`}
          >
            Экспорт CSV
          </Button>
        }
      />

      {error ? (
        <InlineBanner
          tone="crit"
          title="Не удалось загрузить заметки"
          description={error}
          action={
            <Button size="sm" onClick={list.loadFirstPage}>
              Повторить
            </Button>
          }
        />
      ) : null}

      <Toolbar
        search={
          <SearchField
            value={q}
            onCommit={setQ}
            label="Поиск по тексту"
            placeholder="Фрагмент заметки"
            clearLabel="Очистить поиск"
          />
        }
        filters={
          <>
            <span className="contents max-sm:hidden">
              <NotesFilterFields
                player={player}
                author={author}
                authors={authors}
                dateFrom={dateFrom}
                dateTo={dateTo}
                includeDeleted={includeDeleted}
                canViewDeleted={canViewDeleted}
                onChange={applyFilters}
              />
            </span>
            <Button className="sm:hidden" onClick={() => setDrawerOpen(true)}>
              {activeFilterCount > 0 ? `Фильтры (${activeFilterCount})` : 'Фильтры'}
            </Button>
          </>
        }
        {...resetProps}
        summary={rows.length > 0 ? `Показано ${rows.length}` : undefined}
      />

      {loading ? (
        <div className="rounded-card border border-line bg-surface p-3">
          <SkeletonTable rows={6} cols={3} label="Загрузка заметок" />
        </div>
      ) : rows.length === 0 ? (
        error ? null : (
          <EmptyState
            variant={filtersApplied ? 'filtered' : 'initial'}
            title={filtersApplied ? 'Ничего не нашлось' : 'Заметок пока нет'}
            description={
              filtersApplied
                ? 'Ни одна заметка не подходит под запрос и выбранные фильтры.'
                : 'Админы ещё не оставили ни одной заметки об игроках.'
            }
            action={filtersApplied ? <Button onClick={resetFilters}>Сбросить фильтр</Button> : null}
          />
        )
      ) : (
        <div className="max-w-4xl">
          <FeedCard
            label="Лента заметок админов"
            footer={
              <LoadMoreFooter
                bordered
                hasMore={list.nextCursor !== null}
                loadingMore={list.loadingMore}
                onLoadMore={list.requestMore}
              />
            }
          >
            {days.map((day) => (
              <FeedDay key={day.key} label={day.label}>
                {day.items.map((note) => {
                  const isExpanded = expanded.has(note.id);
                  // Code points, not UTF-16 units: a cut must not split an emoji in two.
                  const bodyChars = Array.from(note.body);
                  const isLong = bodyChars.length > BODY_TRUNCATE;
                  const shown =
                    isExpanded || !isLong
                      ? note.body
                      : `${bodyChars.slice(0, BODY_TRUNCATE).join('')}…`;
                  return (
                    <li
                      key={note.id}
                      className={`flex gap-3 px-3 py-3 sm:px-4 ${note.deleted ? 'opacity-55' : ''}`}
                    >
                      <FeedAvatar name={note.author.name} />
                      <div className="min-w-0 flex-1 space-y-1">
                        <p className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[13px] leading-5">
                          <span className="inline-flex items-center gap-1.5 font-medium text-ink">
                            {note.author.name}
                          </span>
                          <span aria-hidden="true" className="text-ink-4">
                            →
                          </span>
                          <span className="sr-only">об игроке</span>
                          <Link
                            href={`/all-players/${note.player_id}#notes`}
                            className="touch-hit text-accent no-underline hover:brightness-110"
                          >
                            {note.target.name}
                          </Link>
                          <DateTime
                            mode="clock"
                            value={note.created_at}
                            className="font-mono text-2xs text-ink-3 tabular-nums"
                          />
                          {note.edited ? <span className="text-2xs text-ink-4">(изм.)</span> : null}
                          {note.deleted ? (
                            <Badge
                              size="sm"
                              title={
                                note.deleted_by?.name
                                  ? `Удалил: ${note.deleted_by.name}`
                                  : undefined
                              }
                            >
                              {`удалена${note.deleted_by?.name ? `: ${note.deleted_by.name}` : ''}`}
                            </Badge>
                          ) : null}
                        </p>
                        <p
                          className={`whitespace-pre-wrap break-words text-[13px] leading-5 ${
                            note.deleted ? 'text-ink-3 line-through' : 'text-ink'
                          }`}
                        >
                          {shown}
                          {isLong ? (
                            <Button
                              variant="plain"
                              size="sm"
                              aria-expanded={isExpanded}
                              onClick={() => toggleExpand(note.id)}
                            >
                              {isExpanded ? 'свернуть' : 'ещё'}
                            </Button>
                          ) : null}
                        </p>
                      </div>
                    </li>
                  );
                })}
              </FeedDay>
            ))}
          </FeedCard>
        </div>
      )}
      <FilterDrawer open={drawerOpen} onClose={() => setDrawerOpen(false)}>
        {/* Only while open: the inline toolbar copy already owns these labels. */}
        {drawerOpen ? (
          <div className="flex flex-col items-stretch gap-3">
            <NotesFilterFields
              stacked
              player={player}
              author={author}
              authors={authors}
              dateFrom={dateFrom}
              dateTo={dateTo}
              includeDeleted={includeDeleted}
              canViewDeleted={canViewDeleted}
              onChange={applyFilters}
            />
          </div>
        ) : null}
      </FilterDrawer>
    </PageContainer>
  );
}

const PERIOD_TRIGGER =
  'inline-flex h-8 items-center gap-1.5 whitespace-nowrap rounded-ctl border border-line bg-surface px-2.5 text-xs text-ink-2 transition-colors duration-150 hover:border-ink-3 hover:text-ink pointer-coarse:h-10';

/** «15.11.2026 – 22.11.2026», «… – 22.11.2026» или «всё время». */
function periodSummary(from: string, to: string): string {
  if (!from && !to) return 'всё время';
  return `${from ? isoToRuDate(from) || from : '…'} – ${to ? isoToRuDate(to) || to : '…'}`;
}

interface NotesFilters {
  player: string;
  author: string;
  dateFrom: string;
  dateTo: string;
  includeDeleted: boolean;
}

/**
 * Фильтры ленты кроме поиска по тексту: в строке тулбара на desktop и в `FilterDrawer` на телефоне
 * (спека §1.9). Период — русские поля дд.мм.гггг вместо нативной маски браузера (BUG-12).
 */
function NotesFilterFields({
  stacked = false,
  authors,
  canViewDeleted,
  onChange,
  ...filters
}: NotesFilters & {
  stacked?: boolean;
  authors: Author[];
  canViewDeleted: boolean;
  onChange: (partial: Partial<NotesFilters>) => void;
}) {
  const authorId = useId();
  const fromId = useId();
  const toId = useId();
  const label = 'whitespace-nowrap text-xs text-ink-3';
  const group = stacked ? 'flex flex-col gap-1' : 'inline-flex items-center gap-1.5';
  return (
    <>
      <span className={stacked ? 'w-full' : 'w-48'}>
        <SearchField
          value={filters.player}
          onCommit={(player) => onChange({ player })}
          label="Игрок"
          placeholder="Игрок, и по прошлым никам"
          clearLabel="Очистить фильтр по игроку"
        />
      </span>
      <span className={group}>
        <label htmlFor={authorId} className={label}>
          Автор
        </label>
        <Select
          id={authorId}
          value={filters.author}
          onChange={(e) => onChange({ author: e.target.value })}
        >
          <option value="">все</option>
          {authors.map((a) => (
            <option key={a.id} value={a.id}>
              {a.name}
            </option>
          ))}
        </Select>
      </span>
      {stacked ? (
        <>
          <span className={group}>
            <label htmlFor={fromId} className={label}>
              С даты
            </label>
            <span className={stacked ? '' : 'w-28'}>
              <DateField
                id={fromId}
                value={filters.dateFrom}
                onChange={(dateFrom) => onChange({ dateFrom })}
              />
            </span>
          </span>
          <span className={group}>
            <label htmlFor={toId} className={label}>
              По дату
            </label>
            <span className={stacked ? '' : 'w-28'}>
              <DateField
                id={toId}
                value={filters.dateTo}
                onChange={(dateTo) => onChange({ dateTo })}
              />
            </span>
          </span>
        </>
      ) : (
        // Период — один контрол «Период ▾» с двумя полями в поповере (§1.9, §2.C; условие ревью пакета 3).
        <Popover>
          <PopoverTrigger className={PERIOD_TRIGGER}>
            <CalendarIcon aria-hidden className="size-3.5 text-ink-4" />
            {`Период: ${periodSummary(filters.dateFrom, filters.dateTo)}`}
            <ChevronDownIcon aria-hidden className="size-3.5 text-ink-4" />
          </PopoverTrigger>
          <PopoverContent align="start" className="w-64">
            <div className="grid grid-cols-2 gap-2">
              <span className="flex flex-col gap-1">
                <label htmlFor={fromId} className={label}>
                  С даты
                </label>
                <DateField
                  id={fromId}
                  size="sm"
                  value={filters.dateFrom}
                  onChange={(dateFrom) => onChange({ dateFrom })}
                />
              </span>
              <span className="flex flex-col gap-1">
                <label htmlFor={toId} className={label}>
                  По дату
                </label>
                <DateField
                  id={toId}
                  size="sm"
                  value={filters.dateTo}
                  onChange={(dateTo) => onChange({ dateTo })}
                />
              </span>
            </div>
          </PopoverContent>
        </Popover>
      )}
      {canViewDeleted ? (
        <SegmentedControl
          ariaLabel="Показывать удалённые"
          size="sm"
          fill={stacked}
          value={filters.includeDeleted ? 'all' : 'active'}
          onChange={(value) => onChange({ includeDeleted: value === 'all' })}
          items={[
            { value: 'active', label: 'Действующие' },
            { value: 'all', label: '+ удалённые' },
          ]}
        />
      ) : null}
    </>
  );
}
