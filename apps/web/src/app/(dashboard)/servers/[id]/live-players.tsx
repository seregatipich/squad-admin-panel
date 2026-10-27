'use client';
import dynamic from 'next/dynamic';
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { BulkModerationTarget } from '@/components/BulkModerationModal';
import { DirectMessageModal, type DirectMessageTarget } from '@/components/DirectMessageModal';
import type { SquadMessageTarget } from '@/components/SquadMessageModal';
import {
  BanIcon,
  Button,
  Card,
  CardBody,
  CardHeader,
  ChatIcon,
  CrownIcon,
  EmptyState,
  FlagIcon,
  InlineBanner,
  LockIcon,
  LogoutIcon,
  ShieldCheckIcon,
  SkeletonTable,
  StarIcon,
  WarningIcon,
} from '@/components/ui';
import { apiFetch } from '@/lib/api';
import { invalidateReadCache } from '@/lib/read-cache';
import { useLiveBusState, useLiveSubscription } from '@/lib/use-live-bus';
import { useApiResource, usePolledResource } from '@/lib/use-polled-resource';
import { prefetchPlayerCard } from './player-card-prefetch';
import type { QuickRequest } from './QuickModerationDialog';
import { quickAbilities } from './quick-abilities';
import { TeamRoster } from './RosterTeams';
import {
  groupRosterByTeam,
  type RosterPlayer,
  type RosterResponse,
  sortRoster,
} from './roster-format';
import type { SquadActionRequest } from './SquadActionDialog';

// The card, the moderation dialogs and the squad-message modal are closed on
// arrival and weigh far more than the roster itself, so they are separate
// chunks fetched on first use. The card's chunk is also requested on the first
// hover or focus on a name (`onPrefetchPlayer`), next to its data. Both paths
// share one request: two concurrent `import()` calls of a mocked module from
// one importer make Vitest 5.0.x hand the second one the real module
// (vitest-dev/vitest#11460), and a browser would fetch the chunk once anyway.
let playerActionCardRequest:
  | Promise<typeof import('./PlayerActionCard')['PlayerActionCard']>
  | undefined;
const loadPlayerActionCard = () => {
  playerActionCardRequest ??= import('./PlayerActionCard')
    .then((mod) => mod.PlayerActionCard)
    .catch((error: unknown) => {
      playerActionCardRequest = undefined;
      throw error;
    });
  return playerActionCardRequest;
};
const PlayerActionCard = dynamic(loadPlayerActionCard, { ssr: false });
const QuickModerationDialog = dynamic(
  () => import('./QuickModerationDialog').then((mod) => mod.QuickModerationDialog),
  { ssr: false },
);
const BulkModerationModal = dynamic(
  () => import('@/components/BulkModerationModal').then((mod) => mod.BulkModerationModal),
  { ssr: false },
);
const SquadActionDialog = dynamic(
  () => import('./SquadActionDialog').then((mod) => mod.SquadActionDialog),
  { ssr: false },
);
const SquadMessageModal = dynamic(
  () => import('@/components/SquadMessageModal').then((mod) => mod.SquadMessageModal),
  { ssr: false },
);

/**
 * `true` from the first render in which `active` was true, and for good: a
 * lazily loaded dialog mounts on first use and then stays mounted, so it can
 * play its own close transition and keep its state.
 */
function useOpenedOnce(active: boolean): boolean {
  const [opened, setOpened] = useState(active);
  if (active && !opened) setOpened(true);
  return opened;
}

export interface RosterMark {
  slug: string;
  label_ru: string;
  severity: number;
}

interface MarksSummaryItem {
  player_id: string;
  marks?: RosterMark[];
}

const BULK_KEYS = ['mod:warn', 'mod:kick', 'mod:ban_temp', 'mod:ban_perm'] as const;

export const LivePlayers = memo(function LivePlayers({
  serverId,
  serverName,
  canChat = false,
  canSquadActions = false,
  modPermissions = [],
  panelPermissions = [],
  canViewCombat = false,
}: {
  serverId: string;
  /** Display name of the server, substituted for `{server}` in moderation message templates. */
  serverName?: string;
  canChat?: boolean;
  /** The caller holds the Squad `forceteamchange` permission: team change, remove from squad, disband. */
  canSquadActions?: boolean;
  /**
   * The caller's `mod:*` catalog keys from `GET /api/v1/me`.
   * Multi-select and the bulk action bar stay hidden unless at least one of
   * them is present; the API enforces the same keys independently.
   */
  modPermissions?: readonly string[];
  /**
   * Full `permissions` list from `GET /api/v1/me` (unfiltered): the player
   * card reads `player:set_flags` (marks editor) and `events:view` (chat tab).
   */
  panelPermissions?: readonly string[];
  canViewCombat?: boolean;
}) {
  // Никакого опроса по таймеру: список ведёт шина (`rcon.roster` публикуется после каждого
  // обновления состава). Остаётся перечитать список после обрыва шины и при возврате на
  // вкладку, которую браузер усыпил вместе с сокетом.
  //
  // Хук применяет только ответ самого свежего запроса; событие шины запрос в полёте не прерывает.
  const rosterPath = `/api/v1/servers/${serverId}/roster`;
  const {
    data: roster = null,
    errorMessage: err,
    refresh: load,
  } = usePolledResource<RosterResponse>(
    rosterPath,
    async (signal) => {
      const body = await apiFetch<RosterResponse>(rosterPath, { signal, timeoutMs: null });
      if (!Array.isArray(body?.players)) throw new Error('Некорректный ответ сервера');
      return body;
    },
    { pauseWhenHidden: true },
  );
  const [squadTarget, setSquadTarget] = useState<SquadMessageTarget | null>(null);
  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set());
  const [bulkOpen, setBulkOpen] = useState(false);
  const [quick, setQuick] = useState<QuickRequest | null>(null);
  const [squadAction, setSquadAction] = useState<SquadActionRequest | null>(null);
  // Карточка игрока по клику на имя; личное сообщение из карточки ведёт в
  // общий DirectMessageModal (карточку при этом закрываем — два окна друг над
  // другом только мешают). Состояние хранит игрока, на которого кликнули: карточка показывает
  // его строку из текущего ростера по `eos_id` (после смены команды — уже новую), а снимок
  // остаётся запасным вариантом, пока игрок вышел с сервера.
  const [clickedPlayer, setClickedPlayer] = useState<RosterPlayer | null>(null);
  const [dmTarget, setDmTarget] = useState<DirectMessageTarget | null>(null);
  // Активные метки игроков — один сводный запрос на весь ростер вместо
  // запроса на строку; без `player:view` флажок меток просто не рисуется.
  const marksSummary = useApiResource<{ items?: MarksSummaryItem[] }>(
    '/api/v1/marks/active-summary',
  ).data;
  const marksByPlayer = useMemo<ReadonlyMap<string, RosterMark[]>>(
    () =>
      new Map(
        Array.isArray(marksSummary?.items)
          ? marksSummary.items.map((entry) => [entry.player_id, entry.marks ?? []])
          : [],
      ),
    [marksSummary],
  );

  const canBulk = BULK_KEYS.some((key) => modPermissions.includes(key));

  const toggleSelected = useCallback((playerId: string) => {
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(playerId)) next.delete(playerId);
      else next.add(playerId);
      return next;
    });
  }, []);

  const busState = useLiveBusState();
  const previousBusState = useRef(busState);
  useEffect(() => {
    if (previousBusState.current !== 'open' && busState === 'open') void load();
    previousBusState.current = busState;
  }, [busState, load]);

  const onRoster = useCallback(
    (event: { data: { server_id: string } }) => {
      // Событий больше, чем успевает отвечать API: повторный запрос прерывал бы предыдущий, и список не обновлялся бы никогда.
      if (event.data.server_id === serverId) void load({ skipIfInFlight: true });
    },
    [serverId, load],
  );
  useLiveSubscription('rcon.roster', onRoster);

  const players = useMemo(() => (roster ? sortRoster(roster.players) : []), [roster]);
  const { teams, unaffiliated } = useMemo(
    () =>
      groupRosterByTeam(players, {
        teams: roster?.teams,
        squads: roster?.squads,
        teamFactions: roster?.team_factions,
      }),
    [players, roster],
  );
  // Only roster entries resolved to a panel player can be bulk-targeted —
  // the API takes player uuids, not roster slots.
  const selectable: BulkModerationTarget[] = players.flatMap((player) =>
    player.player_id ? [{ playerId: player.player_id, name: player.name }] : [],
  );
  const bulkTargets = selectable.filter((target) => selected.has(target.playerId));

  // A player who left the server (or logged back in) must not stay in — or
  // silently re-enter — the bulk-action selection once they drop out of the
  // current roster.
  useEffect(() => {
    if (!roster) return;
    const rosterPlayerIds = new Set(
      roster.players.flatMap((player) => (player.player_id ? [player.player_id] : [])),
    );
    setSelected((current) => {
      const next = new Set([...current].filter((id) => rosterPlayerIds.has(id)));
      return next.size === current.size ? current : next;
    });
  }, [roster]);
  const cardPlayer =
    clickedPlayer &&
    (roster?.players.find((player) => player.eos_id === clickedPlayer.eos_id) ?? clickedPlayer);
  const abilities = quickAbilities(modPermissions);
  const squadOpened = useOpenedOnce(squadTarget !== null);
  const cardOpened = useOpenedOnce(cardPlayer !== null);
  const bulkOpened = useOpenedOnce(bulkOpen);
  const quickOpened = useOpenedOnce(quick !== null);
  const squadActionOpened = useOpenedOnce(squadAction !== null);

  const rowProps = {
    serverId,
    ...(serverName ? { serverName } : {}),
    canChat,
    canSquadActions,
    onSquadAction: setSquadAction,
    canBulk,
    abilities,
    selected,
    onToggleSelected: toggleSelected,
    onSelectGroup: setSelected,
    onMessageSquad: setSquadTarget,
    onQuickAction: setQuick,
    onOpenPlayer: setClickedPlayer,
    onPrefetchPlayer: (playerId: string) => {
      void loadPlayerActionCard();
      prefetchPlayerCard(playerId, panelPermissions);
    },
    marksByPlayer,
  };

  return (
    <Card padding="none" as="section">
      <CardHeader title="Игроки онлайн" count={roster ? players.length : undefined} />

      {canBulk && bulkTargets.length > 0 ? (
        <div className="flex flex-wrap items-center gap-2 border-b border-line bg-raised px-4 py-2">
          <span className="text-xs text-ink-2">Выбрано: {bulkTargets.length}</span>
          <Button size="sm" variant="primary" onClick={() => setBulkOpen(true)}>
            Массовое действие
          </Button>
          <Button size="sm" onClick={() => setSelected(new Set())}>
            Снять выделение
          </Button>
        </div>
      ) : null}

      {err ? (
        <CardBody>
          <InlineBanner
            tone="crit"
            title="Не удалось загрузить список игроков"
            description={err}
            action={
              <Button size="sm" onClick={() => void load()}>
                Повторить
              </Button>
            }
          />
        </CardBody>
      ) : null}

      {!roster && !err ? (
        <CardBody>
          <SkeletonTable rows={6} cols={6} label="Загружается список игроков" />
        </CardBody>
      ) : null}

      {roster && players.length === 0 && !err ? (
        <EmptyState
          variant="initial"
          title="На сервере никого нет"
          description="Никто не подключён либо RCON-опрос ещё не выполнялся."
        />
      ) : null}

      {players.length > 0 ? (
        // Команды слева в две колонки (как экран отрядов в игре), легенда справа. Ниже `xl` всё встаёт
        // друг под другом; `items-start` не тянет колонку меньшей команды до высоты соседней.
        <CardBody className="flex flex-col items-start gap-4 xl:flex-row">
          <div className="grid min-w-0 flex-1 grid-cols-1 items-start gap-4 xl:grid-cols-2">
            {teams.map((team) => (
              <TeamRoster key={team.team_id} team={team} {...rowProps} />
            ))}
            {unaffiliated.length > 0 ? (
              <div className="xl:col-span-2">
                <TeamRoster
                  team={{
                    team_id: null,
                    name: null,
                    faction: null,
                    squads: [
                      {
                        team_id: null,
                        squad_id: null,
                        players: unaffiliated,
                        leader: null,
                        name: null,
                        locked: false,
                        is_command_squad: false,
                        creator_eos_id: null,
                      },
                    ],
                    player_count: unaffiliated.length,
                  }}
                  {...rowProps}
                />
              </div>
            ) : null}
          </div>

          {/* Легенда: значки строки короткие, и без подписей новичку приходится
            гадать, что означают звезда, корона и цветной щит перед именем. */}
          <aside className="shrink-0 rounded-card border border-line bg-raised p-3 xl:w-56">
            <p className="mb-2 text-xs font-medium uppercase tracking-[0.08em] text-ink-3">
              Обозначения
            </p>
            <ul
              aria-label="Обозначения значков"
              className="flex flex-wrap gap-x-4 gap-y-2 text-xs text-ink-3 xl:flex-col"
            >
              <li className="inline-flex items-center gap-1.5">
                <CrownIcon className="size-3.5 text-ink-2" /> командир отряда
              </li>
              <li className="inline-flex items-center gap-1.5">
                <CrownIcon className="size-3.5 text-crit" /> создатель отряда делегировал или ливнул
              </li>
              <li className="inline-flex items-center gap-1.5">
                <ShieldCheckIcon className="size-3.5 text-accent" /> роль в панели
              </li>
              <li className="inline-flex items-center gap-1.5">
                <StarIcon className="size-3.5 text-pink-500" /> VIP — имя розовым
              </li>
              <li className="inline-flex items-center gap-1.5">
                <FlagIcon className="size-3.5 text-warn" /> есть метка в карточке
              </li>
              <li className="inline-flex items-center gap-1.5">
                <LockIcon className="size-3.5 text-crit" /> отряд закрыт для входа
              </li>
              <li className="inline-flex items-center gap-1.5">
                <WarningIcon className="size-3.5" /> предупредить
              </li>
              <li className="inline-flex items-center gap-1.5">
                <LogoutIcon className="size-3.5" /> кикнуть
              </li>
              <li className="inline-flex items-center gap-1.5">
                <BanIcon className="size-3.5 text-crit" /> забанить
              </li>
              <li className="inline-flex items-center gap-1.5">
                <ChatIcon className="size-3.5" /> сообщение игроку или отряду
              </li>
              <li>клик по имени — карточка игрока</li>
              <li className="mt-1 text-ink-4">Подсветка строки:</li>
              <li className="inline-flex items-center gap-1.5">
                <span className="size-3.5 rounded-sm bg-crit/60" /> есть открытые репорты
              </li>
              <li className="inline-flex items-center gap-1.5">
                <span className="size-3.5 rounded-sm bg-warn/60" /> больше трёх нарушений
              </li>
              <li className="inline-flex items-center gap-1.5">
                <span className="size-3.5 rounded-sm bg-sky-500/60" /> есть метка в карточке
              </li>
            </ul>
          </aside>
        </CardBody>
      ) : null}

      {squadOpened ? (
        <SquadMessageModal
          target={squadTarget}
          onOpenChange={(open) => !open && setSquadTarget(null)}
        />
      ) : null}

      <DirectMessageModal target={dmTarget} onOpenChange={(open) => !open && setDmTarget(null)} />

      {cardOpened ? (
        <PlayerActionCard
          player={cardPlayer}
          serverId={serverId}
          canChat={canChat}
          canSquadActions={canSquadActions}
          onSquadAction={(request) => {
            setClickedPlayer(null);
            setSquadAction(request);
          }}
          abilities={abilities}
          panelPermissions={panelPermissions}
          canViewCombat={canViewCombat}
          onClose={() => setClickedPlayer(null)}
          onQuickAction={(request) => {
            setClickedPlayer(null);
            setQuick(request);
          }}
          onMessage={(player) => {
            setClickedPlayer(null);
            if (player.player_id) {
              setDmTarget({
                serverId,
                ...(serverName ? { serverName } : {}),
                playerId: player.player_id,
                playerName: player.name,
              });
            }
          }}
        />
      ) : null}

      {bulkOpened ? (
        <BulkModerationModal
          serverId={serverId}
          targets={bulkOpen ? bulkTargets : null}
          permissions={modPermissions}
          onOpenChange={(open) => {
            if (!open) setBulkOpen(false);
          }}
          onApplied={() => {
            setSelected(new Set());
            // Действия меняют журналы и статусы — иначе закэшированные чтения
            // карточек показали бы состояние до наказания.
            invalidateReadCache();
            void load();
          }}
        />
      ) : null}

      {quickOpened ? (
        <QuickModerationDialog
          serverId={serverId}
          {...(serverName ? { serverName } : {})}
          request={quick}
          permissions={modPermissions}
          onClose={() => setQuick(null)}
          onApplied={() => {
            setQuick(null);
            void load();
          }}
        />
      ) : null}

      {squadActionOpened ? (
        <SquadActionDialog
          request={squadAction}
          onClose={() => setSquadAction(null)}
          onDone={() => {
            setSquadAction(null);
            void load();
          }}
        />
      ) : null}
    </Card>
  );
});
