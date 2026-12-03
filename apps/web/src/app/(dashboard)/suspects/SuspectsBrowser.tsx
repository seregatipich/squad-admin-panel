'use client';

import { useCallback, useId, useState } from 'react';
import { LoadMoreFooter } from '@/components/ListControls';
import { PlayerIdentityCell } from '@/components/PlayerIdentityCell';
import { PlayerMarkBadge } from '@/components/PlayerMarkBadge';
import { ListCard, ResponsiveList } from '@/components/templates';
import {
  Button,
  Card,
  EmptyState,
  InlineBanner,
  PageContainer,
  PageHeader,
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
import { formatDateOrDash } from '@/lib/format';
import { playerHref } from '@/lib/ids';
import {
  itemsOf,
  MARK_TYPES_PATH,
  type MarkItems,
  type MarkTypeView,
  markTitle,
  markTitles,
} from '@/lib/marks';
import { useCursorList } from '@/lib/use-cursor-list';
import { useApiResource } from '@/lib/use-polled-resource';

/** `Suspect` — `features/moderation/types.rs`: a player with active marks. */
interface Suspect {
  player_id: number;
  /** Last nickname (`[erased]` for erased players); `null` when never seen with one. */
  name: string | null;
  /** Codes of the active mark types. */
  marks: string[];
  last_marked_at: string;
}

interface SuspectsResponse {
  items: Suspect[];
  next_cursor: string | null;
}

const suspectId = (suspect: Suspect) => String(suspect.player_id);

/** `GET /suspects` accepts only `cursor`, `limit` and one `mark_type` (`SuspectsQuery`, deny_unknown_fields). */
export function suspectsPath(markType: string, cursor: string | null): string {
  const params = new URLSearchParams();
  if (markType) params.set('mark_type', markType);
  if (cursor) params.set('cursor', cursor);
  const query = params.toString();
  return query ? `/api/v1/suspects?${query}` : '/api/v1/suspects';
}

const playerLabel = (suspect: Suspect) => suspect.name ?? `#${suspect.player_id}`;

export function SuspectsBrowser() {
  const typesRead = useApiResource<MarkItems<MarkTypeView>>(MARK_TYPES_PATH);
  const markTypes = itemsOf(typesRead.data);
  const titles = markTitles(markTypes);
  const [markType, setMarkType] = useState('');
  const typeId = useId();

  const fetchPage = useCallback(
    (cursor: string | null) =>
      apiFetch<SuspectsResponse>(suspectsPath(markType, cursor)).then((body) => ({
        items: body.items,
        nextCursor: body.next_cursor,
      })),
    [markType],
  );
  const list = useCursorList({ fetchPage, getId: suspectId });
  const { items: rows, loading, error } = list;
  const filtersApplied = markType !== '';

  const badges = (suspect: Suspect) =>
    suspect.marks.map((code) => (
      <PlayerMarkBadge key={code} code={code} title={markTitle(titles, code)} />
    ));

  return (
    <PageContainer width="wide">
      <PageHeader
        title="Под наблюдением"
        subtitle="Игроки с активными метками — читерство, гриферство и т.п."
      />

      {error ? (
        <InlineBanner
          tone="crit"
          title="Не удалось загрузить список"
          description={error}
          action={
            <Button size="sm" onClick={list.loadFirstPage}>
              Повторить
            </Button>
          }
        />
      ) : null}

      <div className="space-y-3">
        <Toolbar
          filters={
            <>
              <label htmlFor={typeId} className="sr-only">
                Тип метки
              </label>
              <Select id={typeId} value={markType} onChange={(e) => setMarkType(e.target.value)}>
                <option value="">Все типы меток</option>
                {markTypes.map((type) => (
                  <option key={type.code} value={type.code}>
                    {type.title}
                  </option>
                ))}
              </Select>
            </>
          }
        />
      </div>

      <Card padding="none">
        {loading ? (
          <div className="p-3">
            <SkeletonTable rows={6} cols={4} label="Загрузка списка" />
          </div>
        ) : rows.length === 0 && error ? null : rows.length === 0 ? (
          <EmptyState
            variant={filtersApplied ? 'filtered' : 'initial'}
            title="Подозреваемых не найдено."
            description={
              filtersApplied
                ? 'Ни у одного игрока нет активной метки выбранного типа.'
                : 'Ни на одном игроке нет активных меток.'
            }
          />
        ) : (
          <>
            <ResponsiveList
              label="Игроки с активными метками"
              framed={false}
              items={rows}
              getKey={suspectId}
              table={
                <Table ariaLabel="Игроки с активными метками">
                  <TableHead>
                    <tr>
                      <Th>Игрок</Th>
                      <Th>Метки</Th>
                      <Th>Последняя метка</Th>
                    </tr>
                  </TableHead>
                  <TableBody>
                    {rows.map((suspect) => (
                      <TableRow key={suspect.player_id}>
                        <Td className="whitespace-nowrap">
                          <PlayerIdentityCell
                            name={playerLabel(suspect)}
                            href={playerHref(suspect.player_id)}
                            playerId={null}
                          />
                        </Td>
                        <Td>
                          <span className="flex flex-wrap gap-1">{badges(suspect)}</span>
                        </Td>
                        <Td className="whitespace-nowrap text-ink-3">
                          {formatDateOrDash(suspect.last_marked_at)}
                        </Td>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              }
              renderCard={(suspect) => (
                <ListCard
                  title={playerLabel(suspect)}
                  href={playerHref(suspect.player_id)}
                  meta={
                    <>
                      <span>{formatDateOrDash(suspect.last_marked_at)}</span>
                      {badges(suspect)}
                    </>
                  }
                />
              )}
            />
            <LoadMoreFooter
              bordered
              hasMore={list.nextCursor !== null}
              loadingMore={list.loadingMore}
              onLoadMore={list.requestMore}
            />
          </>
        )}
      </Card>
    </PageContainer>
  );
}
