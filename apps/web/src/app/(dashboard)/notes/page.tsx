'use client';

import Link from 'next/link';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { LoadMoreFooter } from '@/components/ListControls';
import { LoadFailureState } from '@/components/LoadFailureState';
import { FeedAvatar, FeedCard, FeedDay, groupByDay } from '@/components/templates';
import {
  Button,
  DateTime,
  EmptyState,
  InlineBanner,
  PageContainer,
  PageHeader,
  SearchField,
  SkeletonTable,
  Toolbar,
  type ToolbarProps,
} from '@/components/ui';
import { classifyLoadFailure } from '@/lib/data/access';
import type { PlayerSummary } from '@/lib/data/dto';
import { exportNotes, listAllNotes, type NoteView } from '@/lib/data/moderation';
import { playerLabel, playerNames } from '@/lib/data/players';
import { toCursorPage } from '@/lib/data/transport';
import { type PlayerId, playerHref } from '@/lib/ids';
import { describeLoadError } from '@/lib/load-error';
import { useCursorList } from '@/lib/use-cursor-list';
import { usePlayerId } from '@/lib/use-player-id';

const BODY_TRUNCATE = 160;
const PAGE_LIMIT = 50;
const noteKey = (note: NoteView) => String(note.id);

/** Name of a note's author: a player, or the service account that wrote it. */
function authorName(note: NoteView, names: ReadonlyMap<PlayerId, string | null>): string {
  if (note.created_by_player_id !== null) {
    return names.get(note.created_by_player_id) ?? `#${note.created_by_player_id}`;
  }
  return note.created_by_service_account_id !== null ? 'Служебный аккаунт' : 'Неизвестно';
}

/**
 * Лента заметок на `GET /notes`. Бэкенд принимает только `player_id`, `cursor` и `limit`:
 * поиска по тексту, фильтров по автору и датам и удалённых заметок нет.
 */
export default function NotesFeedPage() {
  const [playerQuery, setPlayerQuery] = useState('');
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<Set<number>>(new Set());
  const [names, setNames] = useState<ReadonlyMap<PlayerId, string | null>>(new Map());

  const player = usePlayerId(playerQuery.trim());
  const [failure, setFailure] = useState<unknown>(null);
  const playerId = player.kind === 'ref' ? player.ref : undefined;
  const blocked = player.kind !== 'none' && player.kind !== 'ref';

  const fetchPage = useCallback(
    async (cursor: string | null) => {
      if (blocked) return { items: [] as NoteView[], nextCursor: null };
      return toCursorPage(await listAllNotes({ cursor, limit: PAGE_LIMIT, playerId }));
    },
    [playerId, blocked],
  );
  const list = useCursorList<NoteView>({
    fetchPage,
    getId: noteKey,
    onFirstPageError: (error) => {
      setFailure(error);
      return true;
    },
    onRestart: () => setFailure(null),
  });
  const { items: rows, loading } = list;

  const days = useMemo(() => groupByDay(rows, (note) => note.created_at), [rows]);
  const idsKey = useMemo(
    () =>
      [...new Set(rows.flatMap((n) => [n.player_id, n.created_by_player_id ?? n.player_id]))]
        .sort((a, b) => a - b)
        .join(','),
    [rows],
  );
  useEffect(() => {
    if (!idsKey) return;
    let cancelled = false;
    void playerNames(idsKey.split(',').map(Number)).then((resolved) => {
      if (!cancelled) setNames(resolved);
    });
    return () => {
      cancelled = true;
    };
  }, [idsKey]);

  async function exportCsv() {
    setExporting(true);
    setExportError(null);
    try {
      const blob = await exportNotes();
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = `notes-${new Date().toISOString().slice(0, 10)}.csv`;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      URL.revokeObjectURL(url);
    } catch (e) {
      setExportError(describeLoadError(e));
    } finally {
      setExporting(false);
    }
  }

  function toggleExpand(id: number) {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  const filtersApplied = playerQuery.trim() !== '';
  const resetProps: ToolbarProps = filtersApplied
    ? { onReset: () => setPlayerQuery(''), resetLabel: 'Сбросить фильтр' }
    : {};
  const loadFailure =
    player.kind === 'failed'
      ? classifyLoadFailure(player.error)
      : failure === null
        ? null
        : classifyLoadFailure(failure);

  return (
    <PageContainer width="wide">
      <PageHeader
        title="Заметки"
        subtitle="Заметки персонала об игроках: накопленное знание об игроках и подотчётность."
        actions={
          <Button
            onClick={() => void exportCsv()}
            loading={exporting}
            title="Экспорт CSV: все заметки"
          >
            Экспорт CSV
          </Button>
        }
      />

      {exportError ? (
        <InlineBanner tone="crit" title="Не удалось выгрузить заметки" description={exportError} />
      ) : null}

      {player.kind === 'ambiguous' ? (
        <AmbiguousPlayer
          input={player.input}
          candidates={player.candidates}
          onPick={(id) => setPlayerQuery(String(id))}
        />
      ) : null}

      <Toolbar
        search={
          <SearchField
            value={playerQuery}
            onCommit={setPlayerQuery}
            label="Игрок (ник, SteamID64 или EOS ID)"
            placeholder="Ник, SteamID64 или EOS ID"
            clearLabel="Очистить фильтр по игроку"
          />
        }
        {...resetProps}
        summary={
          rows.length > 0 ? `Показано ${rows.length}${list.nextCursor ? '+' : ''}` : undefined
        }
      />

      {loadFailure ? (
        <LoadFailureState failure={loadFailure} subject="заметки" onRetry={list.retry} />
      ) : player.kind === 'unknown' ? (
        <EmptyState
          variant="filtered"
          title="Игрок не найден"
          description={`По запросу «${player.input}» нет игроков. Проверьте ник или вставьте SteamID64.`}
        />
      ) : player.kind === 'ambiguous' ? null : loading || player.kind === 'resolving' ? (
        <div className="rounded-card border border-line bg-surface p-3">
          <SkeletonTable rows={6} cols={3} label="Загрузка заметок" />
        </div>
      ) : rows.length === 0 ? (
        <EmptyState
          variant={filtersApplied ? 'filtered' : 'initial'}
          title={filtersApplied ? 'Ничего не нашлось' : 'Заметок пока нет'}
          description={
            filtersApplied
              ? 'У этого игрока нет заметок.'
              : 'Админы ещё не оставили ни одной заметки об игроках.'
          }
          action={
            filtersApplied ? (
              <Button onClick={() => setPlayerQuery('')}>Сбросить фильтр</Button>
            ) : null
          }
        />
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
                  const author = authorName(note, names);
                  const target = names.get(note.player_id) ?? `#${note.player_id}`;
                  return (
                    <li key={note.id} className="flex gap-3 px-3 py-3 sm:px-4">
                      <FeedAvatar name={author} />
                      <div className="min-w-0 flex-1 space-y-1">
                        <p className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[13px] leading-5">
                          {note.created_by_player_id !== null ? (
                            <Link
                              href={playerHref(note.created_by_player_id)}
                              className="font-medium text-ink no-underline hover:text-accent"
                            >
                              {author}
                            </Link>
                          ) : (
                            <span className="font-medium text-ink">{author}</span>
                          )}
                          <span aria-hidden="true" className="text-ink-4">
                            →
                          </span>
                          <span className="sr-only">об игроке</span>
                          <Link
                            href={`${playerHref(note.player_id)}#notes`}
                            className="text-accent no-underline hover:brightness-110"
                          >
                            {target}
                          </Link>
                          <DateTime
                            mode="clock"
                            value={note.created_at}
                            className="font-mono text-2xs text-ink-3 tabular-nums"
                          />
                          {note.updated_at !== note.created_at ? (
                            <span className="text-2xs text-ink-4">(изм.)</span>
                          ) : null}
                        </p>
                        <p className="whitespace-pre-wrap break-words text-[13px] leading-5 text-ink">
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
    </PageContainer>
  );
}

function AmbiguousPlayer({
  input,
  candidates,
  onPick,
}: {
  input: string;
  candidates: readonly PlayerSummary[];
  onPick: (id: number) => void;
}) {
  return (
    <InlineBanner
      tone="info"
      title={`Под «${input}» подходят несколько игроков`}
      description="Выберите, чьи заметки показать. Если нужного нет — уточните ник или вставьте SteamID64."
      action={
        <div className="flex flex-wrap gap-1.5">
          {candidates.map((candidate) => (
            <Button key={candidate.id} size="sm" onClick={() => onPick(candidate.id)}>
              {playerLabel(candidate)}
            </Button>
          ))}
        </div>
      }
    />
  );
}
