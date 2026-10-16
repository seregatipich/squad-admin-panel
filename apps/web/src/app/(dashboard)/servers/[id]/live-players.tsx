'use client';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BulkModerationModal, type BulkModerationTarget } from '@/components/BulkModerationModal';
import { DirectMessageModal, type DirectMessageTarget } from '@/components/DirectMessageModal';
import { SquadMessageModal, type SquadMessageTarget } from '@/components/SquadMessageModal';
import {
  AlertDialog,
  Button,
  Card,
  CardBody,
  CardHeader,
  ChatIcon,
  ChevronRightIcon,
  CrownIcon,
  EmptyState,
  FlagIcon,
  InlineBanner,
  LockIcon,
  ShieldCheckIcon,
  SkeletonTable,
  StarIcon,
} from '@/components/ui';
import { apiFetch, apiSend } from '@/lib/api';
import { invalidateReadCache } from '@/lib/read-cache';
import { useLiveBusState, useLiveSubscription } from '@/lib/use-live-bus';
import { usePolledResource } from '@/lib/use-polled-resource';
import { PlayerActionCard, prefetchPlayerCard } from './PlayerActionCard';
import { QuickModerationDialog, type QuickRequest, quickAbilities } from './QuickModerationDialog';
import { type SquadAction, TeamRoster } from './RosterTeams';
import {
  groupRosterByTeam,
  NEW_PLAYER_HOURS,
  type RosterPlayer,
  type RosterResponse,
  type SquadGroup,
  sortRoster,
  squadLabel,
  teamLabel,
} from './roster-format';

/** Метка игрока в сводке `GET /api/v1/marks/active-summary`. */
export interface RosterMark {
  slug: string;
  label_ru: string;
  severity: number;
}

interface PlayedListItem {
  id: string;
  total_time_played_seconds: number;
}

const PLAYED_PAGE_SIZE = 500;
const PLAYED_MAX_PAGES = 10;

interface MarksSummaryItem {
  player_id: string;
  marks?: RosterMark[];
}

const BULK_KEYS = ['mod:warn', 'mod:kick', 'mod:ban_temp', 'mod:ban_perm'] as const;

/** Имя отряда для меню и подтверждений: «Команда 1 · Отряд 2 «Клинок»». */
function squadActionLabel(group: SquadGroup): string {
  const squad =
    group.squad_id == null
      ? 'Без отряда'
      : `Отряд ${squadLabel(group.squad_id)}${group.name ? ` «${group.name}»` : ''}`;
  return group.team_id == null ? squad : `Команда ${teamLabel(group.team_id)} · ${squad}`;
}

export function LivePlayers({
  serverId,
  serverName,
  canChat = false,
  squadPermissions = [],
  modPermissions = [],
  panelPermissions = [],
}: {
  serverId: string;
  /** Server display name: fills the `{server}` token in moderation templates. */
  serverName?: string;
  /** Shows the per-squad "message" button. Hidden without the 'chat' squad permission. */
  canChat?: boolean;
  /**
   * Caller's `squad_permissions` from `GET /api/v1/me` (Admins.cfg keys):
   * 'forceteamchange' unlocks team moves and squad name reset, 'kick'
   * unlocks squad disband — the API enforces the same keys.
   */
  squadPermissions?: readonly string[];
  /**
   * The caller's `mod:*` catalog keys from `GET /api/v1/me` (MOD-4, #61).
   * Multi-select and the bulk action bar stay hidden unless at least one of
   * them is present; the API enforces the same keys independently.
   */
  modPermissions?: readonly string[];
  /**
   * Full `permissions` list from `GET /api/v1/me` (unfiltered): the player
   * card reads `player:set_flags` (marks editor) and `events:view` (chat tab).
   */
  panelPermissions?: readonly string[];
}) {
  // Никакого опроса по таймеру: список ведёт шина. worker-rcon публикует
  // `rcon.roster` сразу после каждого обновления состава, и строка появляется
  // ровно тогда, когда игрок зашёл, а не на следующем тике часов.
  //
  // Событий достаточно, пока сокет жив, поэтому единственное, что здесь
  // остаётся, — перечитать список после обрыва: за время, пока шина
  // переподключалась, события потерялись. То же самое при возврате на вкладку,
  // которую браузер усыпил вместе с сокетом.
  //
  // Загрузки идут из шины, возврата на вкладку и после модерации и могут
  // завершиться не по порядку: хук применяет только ответ самого свежего
  // запроса, а после смены сервера или размонтирования прежний отбрасывает.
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
  // Действие с отрядом ждёт подтверждения в AlertDialog: переброска и роспуск
  // меняют живой состав, поэтому запрос уходит в API только после «да».
  const [squadAction, setSquadAction] = useState<{
    kind: Exclude<SquadAction, 'message'>;
    group: SquadGroup;
  } | null>(null);
  const [squadBusy, setSquadBusy] = useState(false);
  const [squadError, setSquadError] = useState<string | null>(null);
  // Один баннер ошибки на все три squad-диалога: без него отказ сервера
  // (RCON недоступен, нет права) просто снимал busy без объяснения.
  const squadErrorBanner = squadError ? (
    <InlineBanner tone="crit" title="Не удалось выполнить" description={squadError} />
  ) : null;
  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set());
  const [bulkOpen, setBulkOpen] = useState(false);
  const [quick, setQuick] = useState<QuickRequest | null>(null);
  // Карточка игрока по клику на имя; личное сообщение из карточки ведёт в
  // общий DirectMessageModal (карточку при этом закрываем — два окна друг над
  // другом только мешают).
  const [cardPlayer, setCardPlayer] = useState<RosterPlayer | null>(null);
  const [dmTarget, setDmTarget] = useState<DirectMessageTarget | null>(null);
  // Активные метки игроков — один сводный запрос на весь ростер вместо
  // запроса на строку; без `player:view` флажок меток просто не рисуется.
  const [marksByPlayer, setMarksByPlayer] = useState<ReadonlyMap<string, RosterMark[]>>(new Map());

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const body = await apiFetch<{ items?: MarksSummaryItem[] }>('/api/v1/marks/active-summary');
        if (cancelled || !Array.isArray(body.items)) return;
        setMarksByPlayer(new Map(body.items.map((entry) => [entry.player_id, entry.marks ?? []])));
      } catch {
        // Нет права или старый бэкенд — метки не показываем.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // Часы игры: список игроков, отсортированный по времени, читаем страницами до
  // первого игрока с временем меньше порога «новичка». Все, кого в этом наборе нет, играли
  // меньше порога — нужный набор собран одними запросами без изменения API ростера.
  // Без `player:view` часы неизвестны — такие игроки помечаются New.
  const [playedByPlayer, setPlayedByPlayer] = useState<ReadonlyMap<string, number>>(new Map());

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const threshold = NEW_PLAYER_HOURS * 3600;
      const veterans = new Map<string, number>();
      try {
        for (let page = 0; page < PLAYED_MAX_PAGES; page += 1) {
          const body = await apiFetch<{ items?: PlayedListItem[] }>(
            `/api/v1/players?sort=total_time&dir=desc&limit=${PLAYED_PAGE_SIZE}&offset=${page * PLAYED_PAGE_SIZE}`,
          );
          if (cancelled || !Array.isArray(body.items)) return;
          for (const item of body.items) {
            if (item.total_time_played_seconds >= threshold) {
              veterans.set(item.id, item.total_time_played_seconds);
            }
          }
          const last = body.items[body.items.length - 1];
          if (
            body.items.length < PLAYED_PAGE_SIZE ||
            !last ||
            last.total_time_played_seconds < threshold
          ) {
            break;
          }
        }
        if (!cancelled) setPlayedByPlayer(veterans);
      } catch {
        // Нет права или сбой сети — часы неизвестны, бейдж New у всех.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const canBulk = BULK_KEYS.some((key) => modPermissions.includes(key));
  // Ключи из Admins.cfg, а не панельные `mod:*`: игра сама смотрит эти
  // флаги при выполнении RCON-команды, API повторяет ту же проверку.
  const canForceTeamChange = squadPermissions.includes('forceteamchange');
  const canDisbandSquad = squadPermissions.includes('kick');

  const handleSquadAction = useCallback(
    (group: SquadGroup, action: SquadAction) => {
      setSquadError(null);
      if (action === 'message') {
        if (group.team_id == null || group.squad_id == null) return;
        setSquadTarget({
          serverId,
          teamId: group.team_id,
          squadId: group.squad_id,
          label: squadActionLabel(group),
          leaderName: group.leader?.name ?? null,
        });
        return;
      }
      setSquadAction({ kind: action, group });
    },
    [serverId],
  );

  const runSquadAction = useCallback(
    async (kind: Exclude<SquadAction, 'message'>, group: SquadGroup) => {
      if (squadBusy || group.squad_id == null || group.team_id == null) return;
      setSquadBusy(true);
      setSquadError(null);
      try {
        await apiSend(
          `/api/v1/servers/${serverId}/squads/${group.squad_id}/${
            kind === 'move' ? 'force-team' : kind === 'disband' ? 'disband' : 'rename'
          }?team_id=${group.team_id}`,
          { method: 'POST' },
        );
        invalidateReadCache();
        setSquadAction(null);
        void load();
      } catch (actionError) {
        setSquadError((actionError as Error).message);
      } finally {
        setSquadBusy(false);
      }
    },
    [squadBusy, serverId, load],
  );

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
      if (event.data.server_id === serverId) void load();
    },
    [serverId, load],
  );
  useLiveSubscription('rcon.roster', onRoster);

  const players = useMemo(
    () =>
      roster
        ? sortRoster(
            roster.players.map((player) =>
              player.played_seconds != null || !player.player_id
                ? player
                : { ...player, played_seconds: playedByPlayer.get(player.player_id) ?? null },
            ),
          )
        : [],
    [roster, playedByPlayer],
  );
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
  const abilities = quickAbilities(modPermissions);

  const rowProps = {
    serverId,
    canChat,
    canBulk,
    abilities,
    selected,
    onToggleSelected: toggleSelected,
    onSelectGroup: setSelected,
    onMessageSquad: setSquadTarget,
    onSquadAction: handleSquadAction,
    canForceTeamChange,
    canDisbandSquad,
    onQuickAction: setQuick,
    onOpenPlayer: setCardPlayer,
    onPrefetchPlayer: prefetchPlayerCard,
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
        // Команды в две колонки (как экран отрядов в игре). Легенда —
        // раскрываемой плашкой над сеткой, а не колонкой сбоку: в сложенном
        // виде она занимает одну строку и не крадёт у ростера половину
        // ширины. `items-start` снимает растягивание: колонка меньшей
        // команды заканчивается на своём последнем игроке, а не тянется
        // пустотой до соседней.
        <CardBody className="flex flex-col gap-3">
          <details className="group rounded-ctl border border-line bg-raised/50 px-3 py-1.5 text-xs text-ink-3">
            <summary className="flex cursor-pointer list-none items-center gap-2 select-none">
              <ChevronRightIcon className="size-3.5 transition-transform group-open:rotate-90" />
              Обозначения
              <span className="ml-auto inline-flex items-center gap-2 group-open:hidden">
                <CrownIcon className="size-3" />
                <ShieldCheckIcon className="size-3 text-accent" />
                <StarIcon className="size-3 text-pink-500" />
                <FlagIcon className="size-3 text-warn" />
                <LockIcon className="size-3 text-crit" />
              </span>
            </summary>
            <ul
              aria-label="Обозначения значков"
              className="mt-2 flex flex-wrap gap-x-4 gap-y-2 border-t border-line pt-2"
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
                <ChatIcon className="size-3.5" /> сообщение игроку или отряду
              </li>
              <li>клик по имени — карточка игрока</li>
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
          </details>
          <div className="grid min-w-0 grid-cols-1 items-start gap-4 xl:grid-cols-2">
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
                      },
                    ],
                    player_count: unaffiliated.length,
                  }}
                  {...rowProps}
                />
              </div>
            ) : null}
          </div>
        </CardBody>
      ) : null}

      <SquadMessageModal
        target={squadTarget}
        onOpenChange={(open) => !open && setSquadTarget(null)}
      />

      <AlertDialog
        open={squadAction?.kind === 'move'}
        onClose={() => setSquadAction(null)}
        title="Перекинуть отряд"
        body={
          <>
            {squadAction
              ? `Весь состав «${squadActionLabel(squadAction.group)}» (${squadAction.group.players.length} чел.) отправится в другую команду. Игра может отклонить переход, если та заполнена.`
              : ''}
            {squadErrorBanner}
          </>
        }
        confirmLabel={squadBusy ? 'Перекидываю…' : 'Перекинуть'}
        cancelLabel="Отмена"
        tone="default"
        busy={squadBusy}
        onConfirm={() => (squadAction ? runSquadAction('move', squadAction.group) : undefined)}
      />
      <AlertDialog
        open={squadAction?.kind === 'rename'}
        onClose={() => setSquadAction(null)}
        title="Сбросить название отряда"
        body={
          <>
            {squadAction?.group.name
              ? `Название «${squadAction.group.name}» сбросится на стандартное «Отряд ${squadAction.group.squad_id}».`
              : 'У отряда нет собственного названия — сбрасывать нечего.'}
            {squadErrorBanner}
          </>
        }
        confirmLabel={squadBusy ? 'Сбрасываю…' : 'Сбросить'}
        cancelLabel="Отмена"
        tone="default"
        busy={squadBusy}
        onConfirm={() => (squadAction ? runSquadAction('rename', squadAction.group) : undefined)}
      />
      <AlertDialog
        open={squadAction?.kind === 'disband'}
        onClose={() => setSquadAction(null)}
        title="Расформировать отряд"
        body={
          <>
            {squadAction
              ? `Отряд «${squadActionLabel(squadAction.group)}» будет расформирован: ${squadAction.group.players.length} игроков останутся на сервере без отряда.`
              : ''}
            {squadErrorBanner}
          </>
        }
        confirmLabel={squadBusy ? 'Расформировываю…' : 'Расформировать'}
        cancelLabel="Отмена"
        tone="destructive"
        busy={squadBusy}
        onConfirm={() => (squadAction ? runSquadAction('disband', squadAction.group) : undefined)}
      />

      <DirectMessageModal target={dmTarget} onOpenChange={(open) => !open && setDmTarget(null)} />

      <PlayerActionCard
        // Смена игрока = новый экземпляр карточки: диалоги, баннеры и
        // черновики (разбан, продление, team-change) не переживают переход
        // от игрока A к игроку B — иначе у B скрывалась бы кнопка продления
        // после отправленной заявки у A.
        key={cardPlayer ? cardPlayer.eos_id : 'closed'}
        player={cardPlayer}
        serverId={serverId}
        canChat={canChat}
        canForceTeamChange={canForceTeamChange}
        onRosterChanged={() => void load()}
        abilities={abilities}
        panelPermissions={panelPermissions}
        onClose={() => setCardPlayer(null)}
        onQuickAction={(request) => {
          setCardPlayer(null);
          setQuick(request);
        }}
        onMessage={(player) => {
          setCardPlayer(null);
          if (player.player_id) {
            setDmTarget({ serverId, playerId: player.player_id, playerName: player.name });
          }
        }}
      />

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

      <QuickModerationDialog
        serverId={serverId}
        serverName={serverName}
        request={quick}
        permissions={modPermissions}
        onClose={() => setQuick(null)}
        onApplied={() => {
          setQuick(null);
          invalidateReadCache();
          void load();
        }}
      />
    </Card>
  );
}
