'use client';

// Sources and their wire codes come from the shared table, never a local copy:
// a hand-copied list once lacked config-sync, whose entries then vanished as
// soon as any source box was unchecked (#781).
import { LOG_SOURCES, type LogSource, sourceCode } from '@squad/shared-config/log-stream';
import { Fragment, useCallback, useEffect, useRef, useState } from 'react';
import {
  Badge,
  type BadgeTone,
  Button,
  Card,
  Checkbox,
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
} from '@/components/ui';
import { apiFetch } from '@/lib/api';

const LEVELS = ['debug', 'info', 'warn', 'error'] as const;
type Level = (typeof LEVELS)[number];

const DEFAULT_LEVEL: Level = 'info';

/** Тон пилюли только дублирует уровень, написанный в ней же словом. */
const LEVEL_TONE: Record<Level, BadgeTone> = {
  error: 'crit',
  warn: 'warn',
  info: 'good',
  debug: 'neutral',
};

/*
 * Ссылка на выгрузку остаётся обычным `<a download>`, а не `ButtonLink`:
 * `next/link` перехватывает клик и уводит в клиентскую навигацию, из-за чего
 * файл не скачивается. Классы повторяют вторичную кнопку размера `sm` (§6).
 */
const DOWNLOAD_LINK_CLASS =
  'inline-flex h-7 items-center justify-center gap-1.5 whitespace-nowrap rounded-ctl border border-line bg-raised px-2.5 text-2xs font-medium text-ink no-underline transition-colors duration-150 hover:bg-line-2';

interface Entry {
  id: string;
  ts: number;
  source: string;
  level: Level;
  serverId?: string;
  msg: string;
  ctx?: Record<string, unknown>;
}

/** `GET /api/v1/logs` response; the scanned ids are cursors past filtered-out entries. */
interface LogsResponse {
  entries: Entry[];
  newest_scanned_id?: string | null;
  oldest_scanned_id?: string | null;
}

/** Wall-clock time with milliseconds in the operator's zone, like the rest of the panel. */
function formatLogTime(ts: number): string {
  return new Date(ts).toLocaleTimeString('ru-RU', {
    hour12: false,
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    fractionalSecondDigits: 3,
  });
}

interface ServersResponse {
  items: Array<{ id: string; display_name: string }>;
}

/**
 * Live panel log table.
 *
 * `canExport` mirrors the `host:metrics` permission that `GET /api/v1/logs/export` requires;
 * without it the download link is not rendered.
 */
export function LogList(props: {
  servers: Array<{ id: string; display_name: string }>;
  canExport: boolean;
}) {
  const [entries, setEntries] = useState<Entry[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [src, setSrc] = useState<Set<string>>(new Set(LOG_SOURCES));
  const [lvl, setLvl] = useState<Level>(DEFAULT_LEVEL);
  const [srv, setSrv] = useState<string>('');
  const [q, setQ] = useState<string>('');
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [paused, setPaused] = useState(false);
  const lastIdRef = useRef<string | null>(null);

  // The src/lvl/srv/q query shared by the list and the export link.
  const filterParams = useCallback(() => {
    const p = new URLSearchParams();
    if (src.size > 0 && src.size < LOG_SOURCES.length) {
      const codes = Array.from(src).map((s) => sourceCode(s as LogSource));
      if (codes.length) p.set('src', codes.join(','));
    }
    p.set('lvl', lvl);
    if (srv) p.set('srv', srv);
    if (q) p.set('q', q);
    return p;
  }, [src, lvl, srv, q]);

  const buildUrl = useCallback(
    (extra: Record<string, string> = {}) => {
      const p = filterParams();
      // Matches the "последние 1000 записей" subtitle promise: the API
      // defaults to 500 (`GET /api/v1/logs` in apps/api/src/routes/logs.ts).
      p.set('limit', '1000');
      for (const [k, v] of Object.entries(extra)) p.set(k, v);
      return `/api/v1/logs?${p.toString()}`;
    },
    [filterParams],
  );

  // biome-ignore lint/correctness/useExhaustiveDependencies: `attempt` re-runs the initial load on «Повторить».
  useEffect(() => {
    setEntries([]);
    setLoaded(false);
    setLoadFailed(false);
    lastIdRef.current = null;
    const controller = new AbortController();
    void (async () => {
      try {
        const body = await apiFetch<LogsResponse>(buildUrl(), { signal: controller.signal });
        setEntries(body.entries);
        setLoaded(true);
        // Tail from the newest entry the server scanned, not the newest match:
        // otherwise a run of non-matching entries is re-read on every poll.
        // An empty stream tails from its very beginning.
        lastIdRef.current = body.newest_scanned_id ?? body.entries[0]?.id ?? '0-0';
      } catch {
        if (!controller.signal.aborted) setLoadFailed(true);
      }
    })();
    return () => controller.abort();
  }, [buildUrl, attempt]);

  // One poll at a time: a slow response must not overlap the next tick, or
  // both resume from the same cursor and prepend the same rows twice. The
  // effect re-runs on a filter change, which aborts the poll still in flight,
  // so a response for the previous filter is never prepended to the new list.
  useEffect(() => {
    if (paused) return;
    const controller = new AbortController();
    let inFlight = false;
    const t = setInterval(async () => {
      if (inFlight || (typeof document !== 'undefined' && document.hidden)) return;
      inFlight = true;
      const after = lastIdRef.current;
      // No cursor yet (the initial load returned zero entries) must not stop
      // polling forever — fall back to the plain query so the first log to
      // appear is still picked up, matching the "в реальном времени" promise.
      try {
        const body = await apiFetch<LogsResponse>(buildUrl(after ? { after } : {}), {
          signal: controller.signal,
        });
        if (controller.signal.aborted) return;
        lastIdRef.current = body.newest_scanned_id ?? body.entries[0]?.id ?? after;
        if (body.entries.length === 0) return;
        setEntries((prev) => (after ? [...body.entries, ...prev] : body.entries).slice(0, 1000));
      } catch {
        // ignore transient errors
      } finally {
        inFlight = false;
      }
    }, 1000);
    return () => {
      clearInterval(t);
      controller.abort();
    };
  }, [buildUrl, paused]);

  const toggleSrc = (s: string, on: boolean) => {
    const next = new Set(src);
    if (on) next.add(s);
    else next.delete(s);
    setSrc(next);
  };

  const toggleExpand = (id: string) => {
    const next = new Set(expanded);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setExpanded(next);
  };

  const filtered =
    q !== '' || srv !== '' || lvl !== DEFAULT_LEVEL || src.size !== LOG_SOURCES.length;

  const resetFilters = () => {
    setSrc(new Set(LOG_SOURCES));
    setLvl(DEFAULT_LEVEL);
    setSrv('');
    setQ('');
  };

  // Слоты собираются один раз и раздаются обоим вариантам панели: сброс в
  // `Toolbar` — пара «обработчик + подпись», и типом запрещено передать одну
  // половину пары, поэтому вариант с ним и без него — это два разных вызова.
  const toolbarSlots = {
    search: (
      <SearchField
        value={q}
        onCommit={setQ}
        placeholder="Поиск по сообщению…"
        label="Поиск по записям"
        clearLabel="Очистить поиск"
      />
    ),
    filters: (
      <>
        <Select
          value={lvl}
          onChange={(e) => setLvl(e.target.value as Level)}
          aria-label="Минимальный уровень"
        >
          {LEVELS.map((l) => (
            <option key={l} value={l}>
              ≥ {l}
            </option>
          ))}
        </Select>
        <Select value={srv} onChange={(e) => setSrv(e.target.value)} aria-label="Сервер">
          <option value="">Все серверы</option>
          {props.servers.map((s) => (
            <option key={s.id} value={s.id}>
              {s.display_name}
            </option>
          ))}
        </Select>
      </>
    ),
    actions: (
      <>
        <Button size="sm" onClick={() => setPaused((p) => !p)} aria-pressed={paused}>
          {paused ? 'Возобновить' : 'Пауза'}
        </Button>
        {props.canExport ? (
          <a
            href={`/api/v1/logs/export?${filterParams().toString()}`}
            download
            className={DOWNLOAD_LINK_CLASS}
          >
            Экспорт
          </a>
        ) : null}
      </>
    ),
  };

  return (
    <div className="space-y-4">
      {filtered ? (
        <Toolbar {...toolbarSlots} onReset={resetFilters} resetLabel="Сбросить фильтры" />
      ) : (
        <Toolbar {...toolbarSlots} />
      )}

      <fieldset>
        <legend className="text-2xs uppercase tracking-[0.06em] text-ink-3">Источники</legend>
        <div className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-1">
          {LOG_SOURCES.map((s) => (
            <Checkbox
              key={s}
              label={s}
              checked={src.has(s)}
              onChange={(e) => toggleSrc(s, e.target.checked)}
            />
          ))}
        </div>
      </fieldset>

      <Card padding="none">
        {loadFailed ? (
          <div className="p-4">
            <InlineBanner
              tone="crit"
              title="Не удалось загрузить записи"
              action={
                <Button size="sm" onClick={() => setAttempt((n) => n + 1)}>
                  Повторить
                </Button>
              }
            />
          </div>
        ) : !loaded && entries.length === 0 ? (
          <div className="p-4">
            <SkeletonTable rows={10} cols={5} label="Записи загружаются" />
          </div>
        ) : entries.length === 0 ? (
          filtered ? (
            <EmptyState
              variant="filtered"
              title="Ничего не нашлось"
              description="Под текущие фильтры не подходит ни одна запись."
              action={
                <Button size="sm" onClick={resetFilters}>
                  Сбросить фильтры
                </Button>
              }
            />
          ) : (
            <EmptyState
              title="Записей нет"
              description="Коннекторы панели ещё ничего не записали."
            />
          )
        ) : (
          <Table dense layout="fixed" maxHeight="68vh" ariaLabel="Логи панели">
            <TableHead>
              <TableRow>
                <Th width="7rem">Время</Th>
                <Th width="5.5rem">Уровень</Th>
                <Th width="7rem">Источник</Th>
                <Th width="8rem">Сервер</Th>
                <Th>Сообщение</Th>
              </TableRow>
            </TableHead>
            <TableBody>
              {entries.map((e) => {
                const open = expanded.has(e.id);
                const detailId = `log-detail-${e.id}`;
                return (
                  <Fragment key={e.id}>
                    <TableRow interactive>
                      <Td className="whitespace-nowrap font-mono text-xs tabular-nums text-ink-3">
                        {formatLogTime(e.ts)}
                      </Td>
                      <Td>
                        <Badge tone={LEVEL_TONE[e.level]} size="sm">
                          {e.level}
                        </Badge>
                      </Td>
                      <Td truncate className="font-mono text-xs text-ink-2">
                        {e.source}
                      </Td>
                      <Td truncate className="font-mono text-xs text-ink-3">
                        {e.serverId ? e.serverId.slice(0, 8) : '—'}
                      </Td>
                      {/* Раскрывается только запись с контекстом: кнопка, которая
                          ничего не открывает, врёт и скринридеру, и указателю.
                          Раскрытие живёт в ячейке, а не в `onClick` на строке —
                          до строки не добраться с клавиатуры. */}
                      {e.ctx ? (
                        <Td className="p-0!">
                          <button
                            type="button"
                            onClick={() => toggleExpand(e.id)}
                            aria-expanded={open}
                            aria-controls={detailId}
                            className="flex h-7 w-full items-center px-3 text-left font-mono transition-colors hover:text-accent"
                          >
                            <span className="truncate">{e.msg}</span>
                          </button>
                        </Td>
                      ) : (
                        <Td truncate className="font-mono">
                          {e.msg}
                        </Td>
                      )}
                    </TableRow>
                    {open && e.ctx ? (
                      <tr id={detailId}>
                        <td colSpan={5} className="bg-raised/40 px-3 py-3">
                          <pre className="whitespace-pre-wrap break-all font-mono text-2xs text-ink-2">
                            {JSON.stringify(e.ctx, null, 2)}
                          </pre>
                        </td>
                      </tr>
                    ) : null}
                  </Fragment>
                );
              })}
            </TableBody>
          </Table>
        )}
      </Card>
    </div>
  );
}

export type { ServersResponse };
