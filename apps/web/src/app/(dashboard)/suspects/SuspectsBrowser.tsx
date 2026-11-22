'use client';

import { useCallback, useId, useMemo, useState } from 'react';
import { LoadMoreFooter } from '@/components/ListControls';
import { MarkTypeIcon } from '@/components/MarkTypeIcon';
import { PlayerIdentityCell, PlayerIdLine } from '@/components/PlayerIdentityCell';
import { RoleBadge } from '@/components/RoleBadge';
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from '@/components/shadcn/dropdown-menu';
import { ListCard, ResponsiveList } from '@/components/templates';
import {
  Badge,
  type BadgeTone,
  Button,
  Card,
  Checkbox,
  ChevronDownIcon,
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
  Th,
  Toolbar,
} from '@/components/ui';
import { apiFetch } from '@/lib/api';
import { formatDateOrDash } from '@/lib/format';
import { type MarkTone, type MarkTypeOption, severityTone } from '@/lib/marks';
import { useCursorList } from '@/lib/use-cursor-list';
import { useApiResource } from '@/lib/use-polled-resource';

const NO_MARK_TYPES: MarkTypeOption[] = [];

interface SuspectMark {
  mark_type_id: number;
  slug: string;
  label_en: string;
  label_ru: string;
  icon: string;
  severity: number;
}

interface SuspectRole {
  id: string;
  name: string;
  color: string;
}

interface Suspect {
  id: string;
  steam_id64: string | null;
  eos_id: string | null;
  canonical_name: string;
  last_seen_at: string;
  role: SuspectRole | null;
  marks: SuspectMark[];
  has_active_ban: boolean;
}

interface SuspectsResponse {
  items: Suspect[];
  next_cursor: string | null;
}

type SortOption = 'last_seen_desc' | 'last_seen_asc';

/** Тяжесть метки — это состояние, и оно читается тоном пилюли (§5). */
const MARK_TONE: Record<MarkTone, BadgeTone> = {
  red: 'crit',
  amber: 'warn',
  neutral: 'neutral',
};

const suspectId = (suspect: Suspect) => suspect.id;

function buildParams(filters: {
  markTypeIds: Set<number>;
  q: string;
  noActiveBan: boolean;
  sort: SortOption;
}): URLSearchParams {
  const params = new URLSearchParams();
  if (filters.markTypeIds.size > 0) {
    params.set('mark_type_ids', [...filters.markTypeIds].join(','));
  }
  if (filters.q.trim()) params.set('q', filters.q.trim());
  if (filters.noActiveBan) params.set('no_active_ban', 'true');
  if (filters.sort !== 'last_seen_desc') params.set('sort', filters.sort);
  return params;
}

export function SuspectsBrowser() {
  const markTypesResource = useApiResource<MarkTypeOption[]>('/api/v1/mark-types');
  const markTypes = Array.isArray(markTypesResource.data) ? markTypesResource.data : NO_MARK_TYPES;
  const [q, setQ] = useState('');
  const [markTypeIds, setMarkTypeIds] = useState<Set<number>>(new Set());
  const [noActiveBan, setNoActiveBan] = useState(false);
  const [sort, setSort] = useState<SortOption>('last_seen_desc');

  const sortId = useId();
  const filters = useMemo(
    () => ({ markTypeIds, q, noActiveBan, sort }),
    [markTypeIds, q, noActiveBan, sort],
  );

  const fetchPage = useCallback(
    (cursor: string | null) => {
      const params = buildParams(filters);
      if (cursor) params.set('cursor', cursor);
      return apiFetch<SuspectsResponse>(`/api/v1/suspects?${params.toString()}`).then((body) => ({
        items: body.items,
        nextCursor: body.next_cursor,
      }));
    },
    [filters],
  );
  const list = useCursorList({ fetchPage, getId: suspectId });
  const { items: rows, loading, error } = list;

  function toggleMarkType(id: number) {
    setMarkTypeIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  const filtersApplied = q.trim() !== '' || markTypeIds.size > 0 || noActiveBan;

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
          search={
            <SearchField
              value={q}
              onCommit={setQ}
              label="Поиск по нику"
              placeholder="текущий или прошлый ник"
              clearLabel="Очистить поиск"
            />
          }
          filters={
            <>
              <Checkbox
                label="Без активного бана"
                checked={noActiveBan}
                onChange={(e) => setNoActiveBan(e.target.checked)}
              />
              {markTypes.length > 0 ? (
                // §2.C: типы меток — в выпадающем списке «Тип метки (n)», а не рядом чипов.
                <DropdownMenu>
                  <DropdownMenuTrigger render={<Button size="sm" variant="secondary" />}>
                    {markTypeIds.size > 0 ? `Тип метки (${markTypeIds.size})` : 'Тип метки'}
                    <ChevronDownIcon aria-hidden className="size-3.5" />
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="start" className="min-w-52">
                    {markTypes.map((type) => (
                      <DropdownMenuCheckboxItem
                        key={type.id}
                        checked={markTypeIds.has(type.id)}
                        onCheckedChange={() => toggleMarkType(type.id)}
                      >
                        <MarkTypeIcon icon={type.icon} className="size-3.5" />
                        {type.label_ru}
                      </DropdownMenuCheckboxItem>
                    ))}
                  </DropdownMenuContent>
                </DropdownMenu>
              ) : null}
              <label htmlFor={sortId} className="sr-only">
                Сортировка
              </label>
              <Select
                id={sortId}
                value={sort}
                onChange={(e) => setSort(e.target.value as SortOption)}
              >
                <option value="last_seen_desc">Недавно на сервере</option>
                <option value="last_seen_asc">Давно не заходили</option>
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
                ? 'Ни один игрок не подходит под запрос и выбранные типы меток.'
                : 'Ни на одном игроке нет активных меток.'
            }
          />
        ) : (
          <>
            <ResponsiveList
              label="Игроки с активными метками"
              framed={false}
              items={rows}
              getKey={(suspect) => suspect.id}
              table={
                <Table ariaLabel="Игроки с активными метками">
                  <TableHead>
                    <tr>
                      <Th>Игрок</Th>
                      <Th>Метки</Th>
                      <Th>Последний визит</Th>
                      <Th>Бан</Th>
                    </tr>
                  </TableHead>
                  <TableBody>
                    {rows.map((suspect) => (
                      <TableRow key={suspect.id} interactive>
                        <Td className="whitespace-nowrap">
                          <PlayerIdentityCell
                            name={suspect.canonical_name}
                            href={`/all-players/${suspect.id}`}
                            playerId={suspect.steam_id64}
                            extra={
                              suspect.role ? (
                                <RoleBadge name={suspect.role.name} color={suspect.role.color} />
                              ) : null
                            }
                          />
                        </Td>
                        <Td>
                          <span className="flex flex-wrap gap-1">
                            {suspect.marks.map((mark) => (
                              <Badge
                                key={mark.mark_type_id}
                                size="sm"
                                tone={MARK_TONE[severityTone(mark.severity)]}
                                title={mark.label_ru}
                              >
                                <MarkTypeIcon icon={mark.icon} className="size-3" />
                                <span>{mark.label_ru}</span>
                              </Badge>
                            ))}
                          </span>
                        </Td>
                        <Td className="whitespace-nowrap text-ink-3">
                          {formatDateOrDash(suspect.last_seen_at)}
                        </Td>
                        <Td className="whitespace-nowrap">
                          {suspect.has_active_ban ? (
                            <Badge tone="crit">забанен</Badge>
                          ) : (
                            <span className="text-ink-3">—</span>
                          )}
                        </Td>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              }
              renderCard={(suspect) => (
                <ListCard
                  title={suspect.canonical_name}
                  href={`/all-players/${suspect.id}`}
                  status={
                    suspect.has_active_ban ? (
                      <Badge tone="crit" size="sm">
                        забанен
                      </Badge>
                    ) : undefined
                  }
                  subtitle={
                    suspect.steam_id64 ? <PlayerIdLine value={suspect.steam_id64} /> : undefined
                  }
                  meta={
                    <>
                      <span>{formatDateOrDash(suspect.last_seen_at)}</span>
                      {suspect.marks.map((mark) => (
                        <span key={mark.mark_type_id}>{mark.label_ru}</span>
                      ))}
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
