'use client';

import Link from 'next/link';
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { RoleColorDot } from '@/components/RoleColorDot';
import {
  Button,
  Card,
  Checkbox,
  EmptyState,
  InlineBanner,
  PageContainer,
  PageHeader,
  SearchField,
  Select,
  SkeletonTable,
  Table,
  TableBody,
  TableHead,
  TableRow,
  Td,
  TextInput,
  Th,
  Toolbar,
  type ToolbarProps,
} from '@/components/ui';
import { apiFetch } from '@/lib/api';
import { describeHttpStatus, describeLoadError } from '@/lib/load-error';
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
const BODY_TRUNCATE = 160;
/** Rows `GET /api/v1/notes/export` stops at (`EXPORT_MAX` in the API route). */
const EXPORT_MAX_ROWS = 10_000;

function formatDate(iso: string): string {
  return new Date(iso).toLocaleString('ru-RU');
}

/** Parses a `YYYY-MM-DD` `<input type="date">` value into local midnight, or null if malformed. */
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
  // The server enforces the `can_view_deleted` permission independently, so
  // the client only needs to gate the checkbox itself — not double-check it
  // against a value the server just echoed back (that value flipping after
  // the first load must not, by itself, trigger a second identical request).
  if (filters.includeDeleted) params.set('includeDeleted', 'true');
  return params;
}

export default function NotesFeedPage() {
  const [rows, setRows] = useState<FeedNote[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [canViewDeleted, setCanViewDeleted] = useState(false);
  const authorsResource = useApiResource<{ items: Author[] }>('/api/v1/notes/authors');
  const authors = authorsResource.data?.items ?? NO_AUTHORS;
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());

  const [q, setQ] = useState('');
  const [player, setPlayer] = useState('');
  const [author, setAuthor] = useState('');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [includeDeleted, setIncludeDeleted] = useState(false);

  const authorId = useId();
  const fromId = useId();
  const toId = useId();

  const filters = useMemo(
    () => ({ q, player, author, dateFrom, dateTo, includeDeleted }),
    [q, player, author, dateFrom, dateTo, includeDeleted],
  );
  const filtersRef = useRef(filters);
  filtersRef.current = filters;

  // Отменяет предыдущую загрузку ленты при смене фильтров или размонтировании,
  // чтобы устаревший ответ не перезаписал rows поверх более новой выборки.
  const loadAbortRef = useRef<AbortController | null>(null);

  const load = useCallback(async () => {
    loadAbortRef.current?.abort();
    const controller = new AbortController();
    loadAbortRef.current = controller;
    setLoading(true);
    setBusy(false);
    setError(null);
    // The rows and cursor belong to the previous query; keeping the cursor would let
    // "Показать ещё" fetch a page of the old feed under the new filters.
    setRows([]);
    setNextCursor(null);
    try {
      const params = buildParams(filters);
      const body = await apiFetch<FeedResponse>(`/api/v1/notes?${params.toString()}`, {
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      setRows(body.items);
      setNextCursor(body.next_cursor);
      setCanViewDeleted(body.can_view_deleted);
    } catch (e) {
      if (controller.signal.aborted) return;
      setError(describeLoadError(e));
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }, [filters]);

  useEffect(() => {
    void load();
    return () => loadAbortRef.current?.abort();
  }, [load]);

  async function loadMore() {
    if (!nextCursor || busy) return;
    // `load` bumps this ref whenever the filters change; if that happens while
    // this page is in flight, its response belongs to a superseded query and
    // must not be appended on top of the freshly reloaded first page.
    const requestFilters = filters;
    const feedLoad = loadAbortRef.current;
    setBusy(true);
    setError(null);
    try {
      const params = buildParams(requestFilters);
      params.set('cursor', nextCursor);
      const body = await apiFetch<FeedResponse>(`/api/v1/notes?${params.toString()}`);
      if (requestFilters !== filtersRef.current || feedLoad !== loadAbortRef.current) return;
      setRows((prev) => [...prev, ...body.items]);
      setNextCursor(body.next_cursor);
    } catch (e) {
      if (feedLoad === loadAbortRef.current) setError(describeLoadError(e));
    } finally {
      if (feedLoad === loadAbortRef.current) setBusy(false);
    }
  }

  async function exportCsv() {
    setBusy(true);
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
      setBusy(false);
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

  // Слот сброса у `Toolbar` — пара «обработчик + подпись» или ничего.
  const resetProps: ToolbarProps = filtersApplied
    ? { onReset: resetFilters, resetLabel: 'Сбросить фильтр' }
    : {};

  return (
    <PageContainer width="wide">
      <PageHeader
        title="Заметки"
        subtitle="Кросс-игровая лента заметок админов по всем игрокам: накопленное знание о игроках и подотчётность стаффа."
      />

      {error ? (
        <InlineBanner
          tone="crit"
          title="Не удалось загрузить заметки"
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
            value={q}
            onCommit={setQ}
            label="Поиск по тексту"
            placeholder="фрагмент заметки"
            clearLabel="Очистить поиск"
          />
        }
        filters={
          <>
            <span className="w-44">
              <SearchField
                value={player}
                onCommit={setPlayer}
                label="Игрок"
                placeholder="ник (с учётом истории)"
                clearLabel="Очистить фильтр по игроку"
              />
            </span>
            <label htmlFor={authorId} className="text-xs text-ink-3">
              Автор
            </label>
            <Select id={authorId} value={author} onChange={(e) => setAuthor(e.target.value)}>
              <option value="">Все</option>
              {authors.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </Select>
            <label htmlFor={fromId} className="text-xs text-ink-3">
              С даты
            </label>
            <TextInput
              id={fromId}
              type="date"
              value={dateFrom}
              onChange={(e) => setDateFrom(e.target.value)}
              className="w-36"
            />
            <label htmlFor={toId} className="text-xs text-ink-3">
              По дату
            </label>
            <TextInput
              id={toId}
              type="date"
              value={dateTo}
              onChange={(e) => setDateTo(e.target.value)}
              className="w-36"
            />
            {canViewDeleted ? (
              <Checkbox
                label="Показывать удалённые"
                checked={includeDeleted}
                onChange={(e) => setIncludeDeleted(e.target.checked)}
              />
            ) : null}
          </>
        }
        {...resetProps}
        summary={`Экспорт CSV: не более ${EXPORT_MAX_ROWS.toLocaleString('ru-RU')} заметок`}
        actions={
          <Button onClick={() => void exportCsv()} loading={busy}>
            Экспорт CSV
          </Button>
        }
      />

      <Card padding="none">
        {loading ? (
          <div className="p-3">
            <SkeletonTable rows={6} cols={4} label="Загрузка заметок" />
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
              action={
                filtersApplied ? <Button onClick={resetFilters}>Сбросить фильтр</Button> : null
              }
            />
          )
        ) : (
          <Table ariaLabel="Лента заметок админов">
            <TableHead>
              <tr>
                <Th>Дата</Th>
                <Th>Автор</Th>
                <Th>Игрок</Th>
                <Th>Заметка</Th>
              </tr>
            </TableHead>
            <TableBody>
              {rows.map((note) => {
                const isExpanded = expanded.has(note.id);
                // Code points, not UTF-16 units: a cut must not split an emoji in two.
                const bodyChars = Array.from(note.body);
                const isLong = bodyChars.length > BODY_TRUNCATE;
                const shown =
                  isExpanded || !isLong
                    ? note.body
                    : `${bodyChars.slice(0, BODY_TRUNCATE).join('')}…`;
                return (
                  <TableRow key={note.id}>
                    <Td className="whitespace-nowrap align-top text-ink-3">
                      {formatDate(note.created_at)}
                      {note.edited ? <span className="ml-1 text-ink-4">(изм.)</span> : null}
                    </Td>
                    <Td className="whitespace-nowrap align-top">
                      <span className="inline-flex items-center gap-2">
                        <RoleColorDot color={note.author.role_color ?? 'neutral'} size="sm" />
                        <span className="text-ink">{note.author.name}</span>
                      </span>
                    </Td>
                    <Td className="whitespace-nowrap align-top">
                      <Link
                        href={`/all-players/${note.player_id}#notes`}
                        className="text-accent no-underline hover:brightness-110"
                      >
                        {note.target.name}
                      </Link>
                    </Td>
                    <Td className="align-top">
                      <span
                        className={`whitespace-pre-wrap break-words ${
                          note.deleted ? 'text-ink-3 line-through' : 'text-ink'
                        }`}
                      >
                        {shown}
                      </span>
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
                      {note.deleted ? (
                        <span className="mt-1 block text-xs text-crit">
                          удалено{note.deleted_by?.name ? `: ${note.deleted_by.name}` : ''}
                        </span>
                      ) : null}
                    </Td>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        )}
      </Card>

      {nextCursor ? (
        <div className="flex justify-center">
          <Button onClick={() => void loadMore()} loading={busy}>
            Показать ещё
          </Button>
        </div>
      ) : null}
    </PageContainer>
  );
}
