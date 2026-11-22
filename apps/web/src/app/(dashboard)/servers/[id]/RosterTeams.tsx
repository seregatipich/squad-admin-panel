'use client';
import { type ReactNode, useEffect, useId, useState } from 'react';
import type { BulkModerationTarget } from '@/components/BulkModerationModal';
import { DirectMessageButton } from '@/components/DirectMessageModal';
import { FactionFlag } from '@/components/FactionFlag';
import { RoleIcon } from '@/components/RoleIcon';
import type { SquadMessageTarget } from '@/components/SquadMessageModal';
import { Badge } from '@/components/shadcn/badge';
import { Card, CardAction, CardDescription, CardHeader, CardTitle } from '@/components/shadcn/card';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/shadcn/table';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/shadcn/tooltip';
import {
  BanIcon,
  ChatIcon,
  Checkbox,
  FlagIcon,
  IconButton,
  LockIcon,
  LogoutIcon,
  TrashIcon,
  WarningIcon,
} from '@/components/ui';
import { cn } from '@/lib/utils';
import type { RosterMark } from './live-players';
import { PlayerNickMenu } from './PlayerNickMenu';
import type { QuickRequest, quickAbilities } from './QuickModerationDialog';
import {
  formatTimeOnServer,
  isNewPlayer,
  kitIconSrc,
  kitLabel,
  NEW_PLAYER_HOURS,
  type RosterPlayer,
  SQUAD_MAX_SIZE,
  type SquadGroup,
  squadLabel,
  type TeamColumn,
  teamLabel,
} from './roster-format';
import { PlayerRosterActionsMenu } from './roster-player-actions';
import type { SquadActionRequest } from './SquadActionDialog';
import { LeaderCrown, SquadCrown } from './squad-crown';

export interface RosterRowsProps {
  serverId: string;
  /** Display name of the server; fills `{server}` in message templates. */
  serverName?: string;
  canChat: boolean;
  /** Squad `forceteamchange`: shows «Распустить отряд» in a squad header. */
  canSquadActions: boolean;
  onSquadAction: (request: SquadActionRequest) => void;
  canBulk: boolean;
  abilities: ReturnType<typeof quickAbilities>;
  selected: ReadonlySet<string>;
  onToggleSelected: (playerId: string) => void;
  onSelectGroup: (update: (current: ReadonlySet<string>) => ReadonlySet<string>) => void;
  onMessageSquad: (target: SquadMessageTarget) => void;
  onQuickAction: (request: QuickRequest) => void;
  onOpenPlayer: (player: RosterPlayer) => void;
  onPrefetchPlayer?: (playerId: string) => void;
  marksByPlayer: ReadonlyMap<string, RosterMark[]>;
}

export type RosterTeam = Omit<TeamColumn, 'team_id'> & { team_id: number | null };

export function TeamRosterFrame({ team, children }: { team: RosterTeam; children: ReactNode }) {
  const headingId = useId();
  const title =
    team.team_id == null
      ? 'Без команды'
      : team.name
        ? `${team.name}`
        : `Команда ${teamLabel(team.team_id)}`;
  const subtitle =
    team.team_id == null
      ? null
      : [team.name ? `Команда ${teamLabel(team.team_id)}` : null, team.faction]
          .filter((part) => part != null)
          .join(' · ') || null;
  const squadCount = team.squads.filter((group) => group.squad_id != null).length;

  return (
    <section aria-labelledby={headingId} className="min-w-0">
      <Card size="sm" className="min-w-0 gap-0 py-0">
        <CardHeader className="grid grid-cols-1 gap-x-3 gap-y-1.5 border-b bg-muted/50 py-2 min-[501px]:grid-cols-[minmax(0,1fr)_auto] min-[501px]:items-center [.border-b]:pb-2">
          <div className="flex min-w-0 flex-col gap-0.5">
            <div className="flex min-w-0 items-start gap-2">
              {/* Флаг рядом с названием фракции: «кто против кого» читается в
                  шапке команды, без перехода к карточке сервера. */}
              {team.faction ? (
                <FactionFlag faction={team.faction} className="mt-0.5 h-3.5 w-6 shrink-0" />
              ) : null}
              <CardTitle id={headingId} className="min-w-0 text-pretty break-words">
                {title}
              </CardTitle>
            </div>
            {subtitle ? (
              <CardDescription className="min-w-0 text-pretty break-words">
                {subtitle}
              </CardDescription>
            ) : null}
          </div>
          <CardAction className="static col-auto row-auto shrink-0 justify-self-start text-sm tabular-nums text-muted-foreground min-[501px]:justify-self-end">
            {team.player_count} {pluralPlayers(team.player_count)}
            {team.team_id != null ? ` · ${squadCount} ${pluralSquads(squadCount)}` : ''}
          </CardAction>
        </CardHeader>
        {children}
      </Card>
    </section>
  );
}

export function TeamRoster({
  team,
  ...rowProps
}: RosterRowsProps & {
  /** `team_id: null` — блок игроков, у которых команда ещё не определена. */
  team: RosterTeam;
}) {
  const title =
    team.team_id == null
      ? 'Без команды'
      : team.name
        ? `${team.name}`
        : `Команда ${teamLabel(team.team_id)}`;

  // Фиксированные колонки: в авто-режиме длинный ник без пробелов задаёт
  // минимальную ширину и уезжает под соседнюю команду. Имя занимает остаток
  // и переносится, а не обрезается.
  return (
    <TeamRosterFrame team={team}>
      {team.squads.length === 0 ? (
        <p className="px-3 py-4 text-center text-xs text-muted-foreground">
          В этой команде пока никого нет
        </p>
      ) : (
        <Table
          aria-label={`Игроки: ${title}`}
          className="table-fixed text-[13px] [&_tr]:h-8 [&_th]:py-1 [&_td]:py-1 [&_th_button]:py-1"
        >
          <TableHeader>
            <TableRow>
              {rowProps.canBulk ? (
                <TableHead className="w-8">
                  <span className="sr-only">Выбор</span>
                </TableHead>
              ) : null}
              <TableHead>Игрок</TableHead>
              <TableHead className="w-20 text-right">На сервере</TableHead>
              <TableHead className="w-9">
                <span className="sr-only">Действия</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {team.squads.map((group) => (
              <SquadGroupRows
                key={`${group.team_id}:${group.squad_id}`}
                group={group}
                {...rowProps}
              />
            ))}
          </TableBody>
        </Table>
      )}
    </TeamRosterFrame>
  );
}

function pluralPlayers(count: number): string {
  return pluralize(count, ['игрок', 'игрока', 'игроков']);
}

function pluralSquads(count: number): string {
  return pluralize(count, ['отряд', 'отряда', 'отрядов']);
}

function pluralize(count: number, forms: readonly [string, string, string]): string {
  const mod10 = count % 10;
  const mod100 = count % 100;
  if (mod10 === 1 && mod100 !== 11) return forms[0];
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 10 || mod100 >= 20)) return forms[1];
  return forms[2];
}

export function SquadGroupBar({
  group,
  serverId,
  serverName,
  canChat,
  canSquadActions,
  onSquadAction,
  canBulk,
  selected,
  onSelectGroup,
  onMessageSquad,
}: RosterRowsProps & { group: SquadGroup }) {
  const messageable = canChat && group.team_id != null && group.squad_id != null;
  // Без строки в снимке ListSquads нет имени, а имя вместе с создателем и защищает от
  // роспуска чужого отряда, занявшего тот же номер, поэтому такой группе кнопки нет.
  const disbandable =
    canSquadActions && group.team_id != null && group.squad_id != null && group.name !== null;
  const squadTitle =
    group.squad_id == null
      ? 'Без отряда'
      : group.name
        ? group.name
        : `Отряд ${squadLabel(group.squad_id)}`;
  // Полное имя цели для окна сообщения и подписей — с командой, потому что
  // отряды нумеруются в каждой команде заново.
  const label =
    group.squad_id != null
      ? `Команда ${teamLabel(group.team_id)} · Отряд ${squadLabel(group.squad_id)}${
          group.name ? ` «${group.name}»` : ''
        }`
      : `Команда ${teamLabel(group.team_id)} · Без отряда`;
  const groupSelectable = group.players
    .map((player) => player.player_id)
    .filter((id): id is string => id !== null);
  const groupSelected =
    groupSelectable.length > 0 && groupSelectable.every((id) => selected.has(id));

  return (
    <div className="flex items-center justify-between gap-2">
      <span className="flex min-w-0 items-center gap-2">
        {canBulk && groupSelectable.length > 0 ? (
          <Checkbox
            label={<span className="sr-only">{`Выделить отряд: ${label}`}</span>}
            checked={groupSelected}
            onChange={() =>
              onSelectGroup((current) => {
                const next = new Set(current);
                for (const id of groupSelectable) {
                  if (groupSelected) next.delete(id);
                  else next.add(id);
                }
                return next;
              })
            }
          />
        ) : null}
        {group.squad_id != null ? (
          <span className="w-6 shrink-0 text-center tabular-nums text-ink-3" title="Номер отряда">
            {squadLabel(group.squad_id)}
          </span>
        ) : null}
        <span className="min-w-0 whitespace-normal break-words [overflow-wrap:anywhere]">
          {squadTitle}
        </span>
        {group.locked ? (
          <span className="shrink-0 text-crit" title="Отряд закрыт для входа">
            <LockIcon className="size-4" />
            <span className="sr-only">Отряд закрыт для входа</span>
          </span>
        ) : null}
        <span className="shrink-0 font-normal tabular-nums text-ink-3">
          {group.squad_id != null
            ? `${group.players.length}/${SQUAD_MAX_SIZE}`
            : group.players.length}
        </span>
      </span>
      <span className="flex shrink-0 items-center gap-1">
        {disbandable ? (
          <IconButton
            icon={<TrashIcon className="size-4" />}
            label={`Распустить отряд: ${label}`}
            onClick={() =>
              onSquadAction({
                kind: 'disband',
                serverId,
                squad: {
                  // biome-ignore lint/style/noNonNullAssertion: guarded by `disbandable`
                  teamId: group.team_id!,
                  // biome-ignore lint/style/noNonNullAssertion: guarded by `disbandable`
                  squadId: group.squad_id!,
                  // biome-ignore lint/style/noNonNullAssertion: guarded by `disbandable`
                  name: group.name!,
                  creatorEosId: group.creator_eos_id,
                  memberCount: group.players.length,
                },
              })
            }
          />
        ) : null}
        {messageable ? (
          <IconButton
            icon={<ChatIcon className="size-4" />}
            label={`Сообщение отряду: ${label}`}
            onClick={() =>
              onMessageSquad({
                serverId,
                serverName: serverName ?? null,
                // biome-ignore lint/style/noNonNullAssertion: guarded by `messageable`
                teamId: group.team_id!,
                // biome-ignore lint/style/noNonNullAssertion: guarded by `messageable`
                squadId: group.squad_id!,
                label,
                leaderName: group.leader?.name ?? null,
              })
            }
          />
        ) : null}
      </span>
    </div>
  );
}

function SquadGroupRows(props: RosterRowsProps & { group: SquadGroup }) {
  const colSpan = 3 + (props.canBulk ? 1 : 0);
  return (
    <>
      <TableRow className="h-auto bg-muted/50 hover:bg-muted/50">
        {/* Не колонка таблицы: это название отряда, капслок ему запрещён (§1). */}
        <TableHead
          scope="colgroup"
          colSpan={colSpan}
          className="h-auto px-3 py-2.5 text-left text-sm font-semibold whitespace-normal"
        >
          <SquadGroupBar {...props} />
        </TableHead>
      </TableRow>
      {props.group.players.map((player) => (
        <RosterRow
          key={player.eos_id}
          player={player}
          serverId={props.serverId}
          serverName={props.serverName}
          canChat={props.canChat}
          canBulk={props.canBulk}
          abilities={props.abilities}
          checked={player.player_id !== null && props.selected.has(player.player_id)}
          onToggleSelected={props.onToggleSelected}
          onQuickAction={props.onQuickAction}
          onOpenPlayer={props.onOpenPlayer}
          onPrefetchPlayer={props.onPrefetchPlayer}
          marksByPlayer={props.marksByPlayer}
        />
      ))}
    </>
  );
}

const tickListeners = new Set<(now: number) => void>();
let tickTimer: ReturnType<typeof setInterval> | null = null;

/**
 * Подписывает колонку «На сервере» на один общий `setInterval` на весь ростер:
 * по таймеру на строку это сотня одновременных таймеров на сервере с полным
 * составом. Интервал стартует с первым подписчиком, останавливается с последним
 * и не тикает, пока вкладка скрыта.
 */
function subscribeToTick(listener: (now: number) => void): () => void {
  tickListeners.add(listener);
  if (tickTimer === null) {
    tickTimer = setInterval(() => {
      if (document.visibilityState !== 'visible') return;
      const now = Date.now();
      for (const notify of tickListeners) notify(now);
    }, 1000);
  }
  return () => {
    tickListeners.delete(listener);
    if (tickListeners.size === 0 && tickTimer !== null) {
      clearInterval(tickTimer);
      tickTimer = null;
    }
  };
}

export function TimeOnServer({ firstSeenAt }: { firstSeenAt: string | null }) {
  const [now, setNow] = useState<number>(() => Date.now());
  useEffect(() => subscribeToTick(setNow), []);
  return <>{formatTimeOnServer(firstSeenAt, now)}</>;
}

/** Рамка строки убрана: метки и нарушения читаются по бейджу и карточке. */
export function rosterRowTint(
  _marks: readonly RosterMark[],
  _violationCount: number | null | undefined,
) {
  return '';
}

export function playerIdentityTitle(player: RosterPlayer): string {
  return [player.steam_id64 ? `SteamID64: ${player.steam_id64}` : null, `EOS: ${player.eos_id}`]
    .filter(Boolean)
    .join('\n');
}

export function PlayerSelectBox({
  player,
  checked,
  onToggleSelected,
}: {
  player: RosterPlayer;
  checked: boolean;
  onToggleSelected: (playerId: string) => void;
}) {
  return (
    <Checkbox
      label={<span className="sr-only">{`Выбрать игрока: ${player.name}`}</span>}
      checked={checked}
      disabled={player.player_id === null}
      title={player.player_id === null ? 'Игрок ещё не сопоставлен с профилем панели' : undefined}
      onChange={() => player.player_id && onToggleSelected(player.player_id)}
    />
  );
}

export function PlayerIdentity({
  player,
  onOpenPlayer,
  onPrefetchPlayer,
}: {
  player: RosterPlayer;
  onOpenPlayer: (player: RosterPlayer) => void;
  onPrefetchPlayer?: (playerId: string) => void;
}) {
  const playerId = player.player_id;
  const prefetch =
    playerId !== null && onPrefetchPlayer ? () => onPrefetchPlayer(playerId) : undefined;
  const kit = kitLabel(player.role);
  return (
    <span className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
      {/* Короны: серая — текущий командир (по `is_leader`), красная —
          создатель отряда, который передал командование или ливнул
          (по `squad_crown` из истории отрядов). Если создатель снова
          командует, короны не дублируются — серая уже его обозначает. */}
      {player.is_leader ? (
        <LeaderCrown />
      ) : player.squad_crown ? (
        <SquadCrown crown={player.squad_crown} />
      ) : null}
      {player.panel_role ? (
        <RoleIcon name={player.panel_role.name} color={player.panel_role.color} />
      ) : null}
      {/* Ник — кнопка, а не ссылка: клик открывает меню (скопировать ID, открыть
          карточку), а без буфера обмена — сразу карточку игрока с крупными
          действиями; досье открывается уже из карточки. У игрока с панельной
          ролью ник красится её цветом из RBAC — админа видно в списке из ста
          строк с первого взгляда. */}
      <PlayerNickMenu
        player={player}
        identity={playerIdentityTitle(player)}
        onOpenPlayer={onOpenPlayer}
        onPrefetch={prefetch}
      />
      {isNewPlayer(player.played_seconds) ? (
        <Badge
          variant="secondary"
          title={
            player.played_seconds
              ? `Новичок: ${Math.floor(player.played_seconds / 3600)} ч игры (меньше ${NEW_PLAYER_HOURS})`
              : 'Новичок: часы игры неизвестны'
          }
        >
          новичок
        </Badge>
      ) : null}
      <KitBadge role={player.role} kit={kit} />
    </span>
  );
}

export function KitBadge({ role, kit }: { role: string | null; kit: string | null }) {
  const icon = kitIconSrc(role);
  if (icon) {
    return (
      // Иконка кита рядом с именем; текстовая подпись остаётся
      // запасным вариантом для китов, которых нет в ассетах.
      // biome-ignore lint/performance/noImgElement: kit icon is a small static asset from public/
      <img
        src={icon}
        alt={kit ?? role ?? ''}
        title={role ?? undefined}
        width={32}
        height={32}
        className="size-8 shrink-0 [filter:var(--kit-icon-filter)]"
      />
    );
  }
  if (!kit) return null;
  return (
    <Tooltip>
      <TooltipTrigger render={<Badge variant="secondary">{kit}</Badge>} />
      <TooltipContent>{role}</TooltipContent>
    </Tooltip>
  );
}

export function PlayerMarks({ marks }: { marks: readonly RosterMark[] }) {
  if (marks.length === 0) return null;
  const label = `Метки: ${marks.map((mark) => mark.label_ru).join(', ')}`;
  return (
    <Badge variant="outline" title={label} role="img" aria-label={label} className="mr-1">
      <FlagIcon data-icon="inline-start" />
      {marks.length > 1 ? marks.length : null}
    </Badge>
  );
}

export function PlayerQuickActions({
  player,
  serverId,
  serverName,
  canChat,
  abilities,
  onQuickAction,
  marks,
  showMarks = true,
  buttonSize = 'md',
}: {
  player: RosterPlayer;
  serverId: string;
  serverName: string | undefined;
  canChat: boolean;
  abilities: ReturnType<typeof quickAbilities>;
  onQuickAction: (request: QuickRequest) => void;
  marks: readonly RosterMark[];
  showMarks?: boolean;
  buttonSize?: 'sm' | 'md';
}) {
  const target: BulkModerationTarget | null = player.player_id
    ? { playerId: player.player_id, name: player.name }
    : null;
  return (
    <>
      {showMarks ? <PlayerMarks marks={marks} /> : null}
      {target && abilities.warn ? (
        <IconButton
          size={buttonSize}
          icon={<WarningIcon className="size-[18px]" />}
          label={`Предупредить: ${player.name}`}
          onClick={() => onQuickAction({ action: 'warn', target })}
        />
      ) : null}
      {target && abilities.kick ? (
        <IconButton
          size={buttonSize}
          icon={<LogoutIcon className="size-[18px]" />}
          label={`Кик: ${player.name}`}
          onClick={() => onQuickAction({ action: 'kick', target })}
        />
      ) : null}
      {target && abilities.ban ? (
        <IconButton
          size={buttonSize}
          tone="destructive"
          icon={<BanIcon className="size-[18px]" />}
          label={`Бан: ${player.name}`}
          onClick={() => onQuickAction({ action: 'ban', target })}
        />
      ) : null}
      {/* Иконки, а не подписи: в половине ширины текстовые кнопки не
          помещаются в строку, а подпись каждой остаётся в `aria-label` и
          всплывающей подсказке. Клик по имени открывает карточку игрока
          с этими же действиями крупно и с подписями. */}
      <DirectMessageButton
        playerId={player.player_id}
        name={player.name}
        canChat={canChat}
        serverId={serverId}
        {...(serverName ? { serverName } : {})}
        variant="icon"
      />
    </>
  );
}

function RosterRow({
  player,
  serverId,
  serverName,
  canChat,
  canBulk,
  abilities,
  checked,
  onToggleSelected,
  onQuickAction,
  onOpenPlayer,
  onPrefetchPlayer,
  marksByPlayer,
}: {
  player: RosterPlayer;
  serverId: string;
  serverName: string | undefined;
  canChat: boolean;
  canBulk: boolean;
  abilities: ReturnType<typeof quickAbilities>;
  checked: boolean;
  onToggleSelected: (playerId: string) => void;
  onQuickAction: (request: QuickRequest) => void;
  onOpenPlayer: (player: RosterPlayer) => void;
  onPrefetchPlayer?: (playerId: string) => void;
  marksByPlayer: ReadonlyMap<string, RosterMark[]>;
}) {
  const marks = player.player_id ? (marksByPlayer.get(player.player_id) ?? []) : [];
  const [rowMenuOpen, setRowMenuOpen] = useState(false);
  const hasRowMenu =
    player.player_id !== null && (canChat || abilities.warn || abilities.kick || abilities.ban);
  // `h-auto!` перекрывает плотную высоту таблицы, чтобы перенесённый ник не обрезался.
  const rowTint = rosterRowTint(marks, player.violation_count);

  return (
    <TableRow
      data-state={checked ? 'selected' : undefined}
      className={cn('group h-auto min-h-12', rowTint)}
      onContextMenu={
        hasRowMenu
          ? (event) => {
              event.preventDefault();
              setRowMenuOpen(true);
            }
          : undefined
      }
    >
      {canBulk ? (
        <TableCell>
          <PlayerSelectBox player={player} checked={checked} onToggleSelected={onToggleSelected} />
        </TableCell>
      ) : null}
      <TableCell className="whitespace-normal">
        <PlayerIdentity
          player={player}
          onOpenPlayer={onOpenPlayer}
          onPrefetchPlayer={onPrefetchPlayer}
        />
      </TableCell>
      <TableCell className="whitespace-nowrap text-right text-[15px] tabular-nums">
        <TimeOnServer firstSeenAt={player.first_seen_at} />
      </TableCell>
      <TableCell className="text-right">
        <div className="flex items-center justify-end gap-0.5">
          <PlayerRosterActionsMenu
            player={player}
            serverId={serverId}
            serverName={serverName}
            canChat={canChat}
            abilities={abilities}
            onQuickAction={onQuickAction}
            open={rowMenuOpen}
            onOpenChange={setRowMenuOpen}
          />
        </div>
      </TableCell>
    </TableRow>
  );
}
