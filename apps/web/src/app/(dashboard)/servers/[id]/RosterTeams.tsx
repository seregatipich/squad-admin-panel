'use client';
import { useEffect, useId, useState } from 'react';
import type { BulkModerationTarget } from '@/components/BulkModerationModal';
import { DirectMessageButton } from '@/components/DirectMessageModal';
import { FactionFlag } from '@/components/FactionFlag';
import { RoleIcon } from '@/components/RoleIcon';
import type { SquadMessageTarget } from '@/components/SquadMessageModal';
import {
  BanIcon,
  ChatIcon,
  Checkbox,
  FlagIcon,
  IconButton,
  LockIcon,
  LogoutIcon,
  Table,
  TableBody,
  TableHead,
  TableRow,
  Td,
  Th,
  TrashIcon,
  WarningIcon,
} from '@/components/ui';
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

export function TeamRoster({
  team,
  ...rowProps
}: RosterRowsProps & {
  /** `team_id: null` — блок игроков, у которых команда ещё не определена. */
  team: Omit<TeamColumn, 'team_id'> & { team_id: number | null };
}) {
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

  // Таблица в фиксированной раскладке: в авто-режиме длинный ник без пробелов
  // задаёт минимальную ширину колонки, таблица вырастает шире своей половины и
  // уезжает под соседнюю. С фиксированными колонками остаток получает имя, и
  // оно обрезается многоточием.
  return (
    <section aria-labelledby={headingId} className="min-w-0 rounded-card border border-line">
      <header className="flex items-center justify-between gap-3 border-b border-line bg-raised px-3 py-2">
        <div className="flex min-w-0 items-center gap-2">
          {/* Флаг рядом с названием фракции: «кто против кого» читается в
              шапке команды, без перехода к карточке сервера. */}
          {team.faction ? <FactionFlag faction={team.faction} className="h-3.5 w-6" /> : null}
          <h3 id={headingId} className="truncate text-sm font-semibold text-ink">
            {title}
          </h3>
          {subtitle ? <span className="shrink-0 text-[13px] text-ink-3">{subtitle}</span> : null}
        </div>
        <span className="shrink-0 text-[13px] tabular-nums text-ink-3">
          {team.player_count} {pluralPlayers(team.player_count)}
          {team.team_id != null ? ` · ${squadCount} ${pluralSquads(squadCount)}` : ''}
        </span>
      </header>
      {team.squads.length === 0 ? (
        <p className="px-3 py-4 text-center text-xs text-ink-3">В этой команде пока никого нет</p>
      ) : (
        <Table ariaLabel={`Игроки: ${title}`} layout="fixed" dense>
          <TableHead>
            <TableRow>
              {rowProps.canBulk ? (
                <Th className="w-8">
                  <span className="sr-only">Выбор</span>
                </Th>
              ) : null}
              <Th>Игрок</Th>
              <Th align="right" className="w-20">
                На сервере
              </Th>
              <Th align="right" className="w-52">
                Действия
              </Th>
            </TableRow>
          </TableHead>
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
    </section>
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

function SquadGroupRows({
  group,
  serverId,
  serverName,
  canChat,
  canSquadActions,
  onSquadAction,
  canBulk,
  abilities,
  selected,
  onToggleSelected,
  onSelectGroup,
  onMessageSquad,
  onQuickAction,
  onOpenPlayer,
  onPrefetchPlayer,
  marksByPlayer,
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
  const colSpan = 3 + (canBulk ? 1 : 0);
  const groupSelectable = group.players
    .map((player) => player.player_id)
    .filter((id): id is string => id !== null);
  const groupSelected =
    groupSelectable.length > 0 && groupSelectable.every((id) => selected.has(id));

  return (
    <>
      <tr className="bg-raised">
        {/* Не `Th`: заголовок колонки набирается заглавными, а это название
            отряда — смысловой текст, и капслок ему запрещён (§1). */}
        <th
          scope="colgroup"
          colSpan={colSpan}
          className="px-3 py-2.5 text-left text-sm font-semibold text-ink-2"
        >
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
                <span
                  className="w-6 shrink-0 text-center tabular-nums text-ink-3"
                  title="Номер отряда"
                >
                  {squadLabel(group.squad_id)}
                </span>
              ) : null}
              <span className="truncate">{squadTitle}</span>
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
        </th>
      </tr>
      {group.players.map((player) => (
        <RosterRow
          key={player.eos_id}
          player={player}
          serverId={serverId}
          serverName={serverName}
          canChat={canChat}
          canBulk={canBulk}
          abilities={abilities}
          checked={player.player_id !== null && selected.has(player.player_id)}
          onToggleSelected={onToggleSelected}
          onQuickAction={onQuickAction}
          onOpenPlayer={onOpenPlayer}
          onPrefetchPlayer={onPrefetchPlayer}
          marksByPlayer={marksByPlayer}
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

function TimeOnServer({ firstSeenAt }: { firstSeenAt: string | null }) {
  const [now, setNow] = useState<number>(() => Date.now());
  useEffect(() => subscribeToTick(setNow), []);
  return <>{formatTimeOnServer(firstSeenAt, now)}</>;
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
  // Действия модерации бьют по игроку панели, а не по слоту ростера: строка
  // без `player_id` ещё не сопоставлена с профилем, и целью быть не может.
  const target: BulkModerationTarget | null = player.player_id
    ? { playerId: player.player_id, name: player.name }
    : null;
  const playerId = player.player_id;
  const prefetchCard =
    playerId !== null && onPrefetchPlayer ? () => onPrefetchPlayer(playerId) : undefined;
  const kit = kitLabel(player.role);
  const marks = player.player_id ? (marksByPlayer.get(player.player_id) ?? []) : [];
  // Колонок SteamID64/EOS в половине ширины нет — идентификаторы остаются в
  // подсказке имени и в досье.
  const identity = [
    player.steam_id64 ? `SteamID64: ${player.steam_id64}` : null,
    `EOS: ${player.eos_id}`,
  ]
    .filter(Boolean)
    .join('\n');

  // Рамка строки — чтение рисков с первого взгляда: синяя — уже стоит метка,
  // жёлтая — накопилось больше трёх нарушений, красная — на игрока висят
  // открытые репорты. При совпадении побеждает более весомый сигнал.
  const rowTint =
    marks.length > 0
      ? 'border-2 border-sky-400/80'
      : (player.violation_count ?? 0) > 3
        ? 'border-2 border-warn/80'
        : (player.report_count ?? 0) > 0
          ? 'border-2 border-crit/80'
          : '';

  return (
    <TableRow interactive selected={checked} className={`h-12 ${rowTint}`}>
      {canBulk ? (
        <Td>
          <Checkbox
            label={<span className="sr-only">{`Выбрать игрока: ${player.name}`}</span>}
            checked={checked}
            disabled={player.player_id === null}
            title={
              player.player_id === null ? 'Игрок ещё не сопоставлен с профилем панели' : undefined
            }
            onChange={() => player.player_id && onToggleSelected(player.player_id)}
          />
        </Td>
      ) : null}
      <Td>
        <span className="flex min-w-0 items-center gap-1.5">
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
            identity={identity}
            onOpenPlayer={onOpenPlayer}
            onPrefetch={prefetchCard}
          />
          {isNewPlayer(player.played_seconds) ? (
            <span
              className="shrink-0 rounded-sm bg-good/20 px-1.5 py-0.5 text-[11px] font-bold uppercase tracking-wide text-good-ink"
              title={
                player.played_seconds
                  ? `Новичок: ${Math.floor(player.played_seconds / 3600)} ч игры (меньше ${NEW_PLAYER_HOURS})`
                  : 'Новичок: часы игры неизвестны'
              }
            >
              New
            </span>
          ) : null}
          {kitIconSrc(player.role) ? (
            // Иконка кита рядом с именем; текстовая подпись остаётся
            // запасным вариантом для китов, которых нет в ассетах.
            // biome-ignore lint/performance/noImgElement: kit icon is a small static asset from public/
            <img
              src={kitIconSrc(player.role) ?? ''}
              alt={kit ?? player.role ?? ''}
              title={player.role ?? undefined}
              width={32}
              height={32}
              className="size-8 shrink-0 [filter:var(--kit-icon-filter)]"
            />
          ) : kit ? (
            <span className="shrink-0 text-[13px] text-ink-3" title={player.role ?? undefined}>
              {kit}
            </span>
          ) : null}
          {player.report_count ? (
            <span
              className="shrink-0 rounded-sm bg-crit/15 px-1 py-0.5 text-[11px] font-semibold text-crit"
              title={`Открытых репортов: ${player.report_count}`}
            >
              {player.report_count}р
            </span>
          ) : null}
        </span>
      </Td>
      <Td numeric className="whitespace-nowrap text-[15px]">
        <TimeOnServer firstSeenAt={player.first_seen_at} />
      </Td>
      <Td align="right">
        <div className="flex items-center justify-end gap-0.5">
          {marks.length > 0 ? (
            <span
              className="mr-1 inline-flex shrink-0 items-center gap-1 rounded-sm bg-sky-500/20 px-1.5 py-1 text-sky-300"
              title={`Метки: ${marks.map((mark) => mark.label_ru).join(', ')}`}
              role="img"
              aria-label={`Метки: ${marks.map((mark) => mark.label_ru).join(', ')}`}
            >
              <FlagIcon className="size-[18px]" />
              {marks.length > 1 ? (
                <span className="text-xs font-semibold">{marks.length}</span>
              ) : null}
            </span>
          ) : null}
          {target && abilities.warn ? (
            <IconButton
              icon={<WarningIcon className="size-[18px]" />}
              label={`Предупредить: ${player.name}`}
              onClick={() => onQuickAction({ action: 'warn', target })}
            />
          ) : null}
          {target && abilities.kick ? (
            <IconButton
              icon={<LogoutIcon className="size-[18px]" />}
              label={`Кик: ${player.name}`}
              onClick={() => onQuickAction({ action: 'kick', target })}
            />
          ) : null}
          {target && abilities.ban ? (
            <IconButton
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
        </div>
      </Td>
    </TableRow>
  );
}
