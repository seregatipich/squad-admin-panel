'use client';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import { LoadMoreFooter } from '@/components/ListControls';
import { LoadFailureState } from '@/components/LoadFailureState';
import { PlayerIdentityCell, PlayerIdLine } from '@/components/PlayerIdentityCell';
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from '@/components/shadcn/dropdown-menu';
import { ListCard, ResponsiveList } from '@/components/templates';
import {
  Badge,
  Button,
  Card,
  Checkbox,
  DateTime,
  EmptyState,
  PageContainer,
  PageHeader,
  SearchField,
  Skeleton,
  SkeletonTable,
  StatusDot,
  Table,
  TableBody,
  TableHead,
  TableRow,
  Td,
  Th,
  Toolbar,
} from '@/components/ui';
import { ChevronDownIcon } from '@/components/ui/icons';
import { classifyLoadFailure } from '@/lib/data/access';
import type { PlayerSummary } from '@/lib/data/dto';
import { listPlayers, PLAYERS_MAX_LIMIT, playerLabel } from '@/lib/data/players';
import { toCursorPage } from '@/lib/data/transport';
import { playerHref } from '@/lib/ids';
import { useCursorList } from '@/lib/use-cursor-list';
import { usePolledResource } from '@/lib/use-polled-resource';
import {
  buildPlayersViewQuery,
  normalizePlayersQuery,
  PLAYERS_PAGE_SIZE,
  parsePlayersViewParams,
} from './helpers';

/** How often the «онлайн сейчас» set is re-read. */
const ONLINE_POLL_MS = 15_000;

/**
 * «Все игроки». Поиск и фильтр «онлайн» живут в адресной строке, поэтому «назад» из карточки
 * игрока открывает тот же срез. Порядок фиксирован бэкендом: сначала новые игроки.
 */
export default function PlayersPage() {
  return (
    <Suspense
      fallback={
        <PageContainer>
          <Skeleton variant="text" width="10rem" label="Загрузка списка игроков" />
        </PageContainer>
      }
    >
      <PlayersList />
    </Suspense>
  );
}

function steamProfileUrl(steamId: string | null): string | undefined {
  return steamId ? `https://steamcommunity.com/profiles/${steamId}` : undefined;
}

function PlayersList() {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const [initialView] = useState(() => parsePlayersViewParams(searchParams));
  const [q, setQ] = useState(initialView.q);
  const [onlyOnline, setOnlyOnline] = useState(initialView.onlyOnline);
  // EOS ID — в «Колонки ▾», по умолчанию скрыт: он есть в подсказке у строки SteamID.
  const [showEos, setShowEos] = useState(false);

  useEffect(() => {
    const viewQuery = buildPlayersViewQuery({ q, onlyOnline });
    router.replace(viewQuery ? `${pathname}?${viewQuery}` : pathname, { scroll: false });
  }, [router, pathname, q, onlyOnline]);

  const search = normalizePlayersQuery(q);
  const [failure, setFailure] = useState<unknown>(null);
  const fetchPage = useCallback(
    (cursor: string | null) =>
      listPlayers({
        q: search,
        online: onlyOnline ? true : undefined,
        cursor,
        limit: PLAYERS_PAGE_SIZE,
      }).then(toCursorPage),
    [search, onlyOnline],
  );
  const list = useCursorList<PlayerSummary>({
    fetchPage,
    getId: (p) => p.id,
    onRestart: () => setFailure(null),
    onFirstPageError: (error) => {
      setFailure(error);
      return true;
    },
  });
  const { loadFirstPage } = list;

  // Кто онлайн: тот же список с `online=true`. Больше 200 одновременно на наших серверах не бывает;
  // если всё же есть следующая страница, счётчик показывает «200+».
  const online = usePolledResource(
    'players:online',
    (signal) => listPlayers({ online: true, limit: PLAYERS_MAX_LIMIT }, { signal }),
    { intervalMs: ONLINE_POLL_MS },
  );
  const onlineIds = useMemo(() => new Set(online.data?.items.map((p) => p.id)), [online.data]);
  const onlineCount = online.data
    ? `${online.data.items.length}${online.data.next_cursor ? '+' : ''}`
    : '…';

  const refresh = () => {
    loadFirstPage();
    void online.refresh();
  };

  const filtersApplied = search !== '' || onlyOnline;
  const loadFailure = failure === null ? null : classifyLoadFailure(failure);
  const rows = list.items;

  return (
    <PageContainer>
      <PageHeader
        title="Игроки"
        meta={
          <>
            <span>загружено: {rows.length}</span>
            <span>онлайн сейчас: {onlineCount}</span>
          </>
        }
      />

      <Toolbar
        search={
          <SearchField
            value={q}
            onCommit={setQ}
            label="Поиск по игрокам"
            placeholder="Поиск по нику, SteamID или EOS ID…"
            clearLabel="Очистить поиск"
          />
        }
        filters={
          <>
            <Checkbox
              label="только онлайн"
              checked={onlyOnline}
              onChange={(e) => setOnlyOnline(e.target.checked)}
            />
            <DropdownMenu>
              <DropdownMenuTrigger render={<Button size="sm" variant="secondary" />}>
                Колонки
                <ChevronDownIcon aria-hidden className="size-3.5" />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="min-w-44">
                <DropdownMenuCheckboxItem
                  checked={showEos}
                  onCheckedChange={(checked) => setShowEos(checked === true)}
                >
                  EOS ID
                </DropdownMenuCheckboxItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </>
        }
        summary={rows.length > 0 ? `сначала новые · показано: ${rows.length}` : undefined}
      />

      <Card padding="none">
        {loadFailure ? (
          <div className="p-3">
            <LoadFailureState failure={loadFailure} subject="список игроков" onRetry={refresh} />
          </div>
        ) : list.loading ? (
          <div className="p-3">
            <SkeletonTable rows={8} cols={4} label="Загрузка списка игроков" />
          </div>
        ) : rows.length === 0 ? (
          <EmptyState
            variant={filtersApplied ? 'filtered' : 'initial'}
            title={filtersApplied ? 'Нет совпадений' : 'Пока никто не подключался'}
            description={
              filtersApplied
                ? onlyOnline && search === ''
                  ? 'Сейчас на серверах никого нет.'
                  : 'Ни один игрок не подходит под запрос и фильтр.'
                : 'Ни один игрок ещё не подключался. Запустите сервер и подключитесь в Squad-клиенте.'
            }
            action={
              filtersApplied ? (
                <Button
                  onClick={() => {
                    setQ('');
                    setOnlyOnline(false);
                  }}
                >
                  Сбросить фильтры
                </Button>
              ) : undefined
            }
          />
        ) : (
          <>
            <ResponsiveList
              label="Все игроки"
              framed={false}
              items={rows}
              getKey={(p) => String(p.id)}
              table={
                <Table ariaLabel="Все игроки">
                  <TableHead>
                    <tr>
                      <Th>Статус</Th>
                      <Th>Ник</Th>
                      {showEos ? <Th>EOS ID</Th> : null}
                      <Th>Впервые</Th>
                      <Th>Был(а)</Th>
                    </tr>
                  </TableHead>
                  <TableBody>
                    {rows.map((p) => {
                      const isOnline = onlineIds.has(p.id);
                      return (
                        <TableRow key={p.id} interactive>
                          <Td>
                            <StatusDot
                              state={isOnline ? 'good' : 'idle'}
                              label={isOnline ? 'онлайн' : 'офлайн'}
                            />
                          </Td>
                          <Td>
                            <PlayerIdentityCell
                              name={playerLabel(p)}
                              href={playerHref(p.id)}
                              nameClassName="font-medium text-accent no-underline hover:brightness-110"
                              playerId={p.steam_id}
                              eosId={p.eos_id}
                              playerIdHref={steamProfileUrl(p.steam_id)}
                              extra={<ConflictBadge player={p} />}
                            />
                            {p.steam_id ? null : (
                              <span
                                className="block font-mono text-[11px] text-ink-4"
                                title="SteamID64 неизвестен"
                              >
                                —
                              </span>
                            )}
                          </Td>
                          {showEos ? (
                            <Td className="font-mono text-2xs text-ink-3">{p.eos_id ?? '—'}</Td>
                          ) : null}
                          <Td className="text-xs text-ink-3">
                            <DateTime value={p.first_seen_at} />
                          </Td>
                          <Td className="text-xs text-ink-3">
                            {isOnline ? (
                              <span className="text-good">сейчас на сервере</span>
                            ) : (
                              <DateTime value={p.last_seen_at} />
                            )}
                          </Td>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              }
              renderCard={(p) => {
                const isOnline = onlineIds.has(p.id);
                return (
                  <ListCard
                    title={playerLabel(p)}
                    href={playerHref(p.id)}
                    status={
                      <span className="inline-flex items-center gap-2">
                        <StatusDot
                          state={isOnline ? 'good' : 'idle'}
                          label={isOnline ? 'онлайн' : 'офлайн'}
                          hideLabel
                        />
                        <ConflictBadge player={p} />
                      </span>
                    }
                    subtitle={
                      p.steam_id ? (
                        <PlayerIdLine
                          value={p.steam_id}
                          title={p.eos_id ? `EOS ID: ${p.eos_id}` : undefined}
                        />
                      ) : undefined
                    }
                    meta={
                      isOnline ? (
                        <span className="text-good">сейчас на сервере</span>
                      ) : (
                        <DateTime value={p.last_seen_at} />
                      )
                    }
                  />
                );
              }}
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

/** SteamID64 и EOS ID встречались у разных игроков — повод проверить на твинка. */
function ConflictBadge({ player }: { player: PlayerSummary }) {
  if (!player.steam_eos_conflict) return null;
  return (
    <Badge
      size="sm"
      tone="warn"
      title="SteamID64 и EOS ID этого игрока встречались у разных записей"
    >
      конфликт ID
    </Badge>
  );
}
