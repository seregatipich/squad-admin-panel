'use client';
import { useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { FactionFlag } from '@/components/FactionFlag';
import { RoleIcon, roleTextColor } from '@/components/RoleIcon';
import type { SquadMessageTarget } from '@/components/SquadMessageModal';
import {
  BanIcon,
  ChatIcon,
  Checkbox,
  ChevronDownIcon,
  ChevronRightIcon,
  FlagIcon,
  IconButton,
  LockIcon,
  NoteIcon,
  SwapIcon,
  Table,
  TableBody,
  TableRow,
  Td,
  WarningIcon,
  WrenchIcon,
} from '@/components/ui';
import type { RosterMark } from './live-players';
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
import { LeaderCrown, SquadCrown } from './squad-crown';

/* Палитра отрядов: каждая группа получает следующий оттенок, цвет зацикливается.
   Классы должны быть литералами — Tailwind не видит строки, собранные в рантайме. */
const SQUAD_HUES = [
  'bg-sky-500/20 text-sky-300',
  'bg-emerald-500/20 text-emerald-300',
  'bg-amber-500/20 text-amber-300',
  'bg-purple-500/20 text-purple-300',
  'bg-teal-500/20 text-teal-300',
  'bg-pink-500/20 text-pink-300',
  'bg-cyan-500/20 text-cyan-300',
  'bg-orange-500/20 text-orange-300',
] as const;

/** Действия меню отряда: предупредить/перебросить/сбросить имя/расформировать. */
export type SquadAction = 'message' | 'move' | 'rename' | 'disband';

export interface RosterRowsProps {
  serverId: string;
  canChat: boolean;
  canBulk: boolean;
  abilities: ReturnType<typeof quickAbilities>;
  /** Squad-права: `forceteamchange` открывает переброску и сброс имени, `kick` — роспуск. */
  canForceTeamChange: boolean;
  canDisbandSquad: boolean;
  /** Действие с отрядом из меню шапки; подтверждение показывает владелец. */
  onSquadAction: (group: SquadGroup, action: SquadAction) => void;
  selected: ReadonlySet<string>;
  onToggleSelected: (playerId: string) => void;
  onSelectGroup: (update: (current: ReadonlySet<string>) => ReadonlySet<string>) => void;
  onMessageSquad: (target: SquadMessageTarget) => void;
  onQuickAction: (request: QuickRequest) => void;
  /** Клик по имени игрока: открывает карточку действий по центру экрана. */
  onOpenPlayer: (player: RosterPlayer) => void;
  /** Наведение на имя: прогревает кэш чтений карточки до клика. */
  onPrefetchPlayer?: (playerId: string) => void;
  /** Активные метки по `player_id` из `/api/v1/marks/active-summary`. */
  marksByPlayer: ReadonlyMap<string, RosterMark[]>;
}

/** Колонка одной команды: шапка с фракцией и таблица её отрядов. */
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
    // overflow-hidden подрезает содержимое по скруглению карточки: без него
    // шапка и подсвеченные строки (border-2) углами вылезают за рамку.
    <section
      aria-labelledby={headingId}
      className="min-w-0 overflow-hidden rounded-card border border-line"
    >
      <header className="flex items-center justify-between gap-3 border-b border-line bg-raised px-3 py-1.5">
        <div className="flex min-w-0 items-center gap-2">
          {/* Флаг рядом с названием фракции: «кто против кого» читается в
              шапке команды, без перехода к карточке сервера. */}
          {team.faction ? <FactionFlag faction={team.faction} className="h-3.5 w-6" /> : null}
          <h3 id={headingId} className="truncate text-[13px] font-semibold text-ink">
            {title}
          </h3>
          {subtitle ? <span className="shrink-0 text-xs text-ink-3">{subtitle}</span> : null}
        </div>
        <span className="shrink-0 text-xs tabular-nums text-ink-3">
          {team.player_count} {pluralPlayers(team.player_count)}
          {team.team_id != null ? ` · ${squadCount} ${pluralSquads(squadCount)}` : ''}
        </span>
      </header>
      {team.squads.length === 0 ? (
        <p className="px-3 py-4 text-center text-xs text-ink-3">В этой команде пока никого нет</p>
      ) : (
        <Table ariaLabel={`Игроки: ${title}`} layout="fixed">
          {/* Ширины колонок задаёт colgroup: единой thead-шапки у таблицы
              нет — подписи «Игрок»/«На сервере» повторяются в каждом отряде
              над его составом, командирский включительно. */}
          <colgroup>
            {rowProps.canBulk ? <col className="w-8" /> : null}
            <col />
            <col className="w-24" />
          </colgroup>
          <TableBody>
            {team.squads.map((group, index) => (
              <SquadGroupRows
                key={`${group.team_id}:${group.squad_id}`}
                group={group}
                isFirst={index === 0}
                hue={SQUAD_HUES[index % SQUAD_HUES.length] ?? SQUAD_HUES[0]}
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

/**
 * Компактное меню действий отряда в шапке группы. Общий `Menu` из ui/ живёт
 * в верхней панели и тащит за собой триггер высотой 40px — в строке отряда
 * это разрывает плотность таблицы, поэтому здесь свой лёгкий дропдаун:
 * клик/стрелки по пунктам, закрытие по клику вне и Escape.
 */
function SquadMenu({
  label,
  group,
  canChat,
  canForceTeamChange,
  canDisbandSquad,
  onAction,
}: {
  label: string;
  group: SquadGroup;
  canChat: boolean;
  canForceTeamChange: boolean;
  canDisbandSquad: boolean;
  onAction: (group: SquadGroup, action: SquadAction) => void;
}) {
  const [open, setOpen] = useState(false);
  // Якорь меню в координатах вьюпорта: дропдаун рисуется порталом в body,
  // потому что секция команды имеет overflow-hidden — абсолютное меню
  // внутри неё обрезается рамкой и залезает слоем на строки соседних отрядов.
  const [anchor, setAnchor] = useState<{ top: number; right: number } | null>(null);
  const rootRef = useRef<HTMLSpanElement>(null);
  const menuRef = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!rootRef.current?.contains(target) && !menuRef.current?.contains(target)) {
        setOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  const items: Array<{
    action: SquadAction;
    label: string;
    icon: typeof ChatIcon;
    show: boolean;
    destructive?: boolean;
  }> = [
    { action: 'message', label: 'Предупредить отряд', icon: WarningIcon, show: canChat },
    {
      action: 'move',
      label: 'Перекинуть в другую команду',
      icon: SwapIcon,
      show: canForceTeamChange,
    },
    {
      action: 'rename',
      label: 'Сбросить название',
      icon: NoteIcon,
      show: canForceTeamChange && group.name != null,
    },
    {
      action: 'disband',
      label: 'Расформировать отряд',
      icon: BanIcon,
      show: canDisbandSquad,
      destructive: true,
    },
  ];
  const visible = items.filter((item) => item.show);
  if (visible.length === 0) return null;

  return (
    <span ref={rootRef} className="inline-flex">
      <IconButton
        icon={<WrenchIcon className="size-4" />}
        label={`Действия отряда: ${label}`}
        aria-expanded={open}
        onClick={() => {
          const rect = rootRef.current?.getBoundingClientRect();
          if (rect) {
            setAnchor({ top: rect.bottom + 4, right: window.innerWidth - rect.right });
          }
          setOpen((v) => !v);
        }}
      />
      {open && anchor
        ? createPortal(
            <span
              ref={menuRef}
              role="menu"
              aria-label={`Действия отряда: ${label}`}
              className="fixed z-50 block w-56 rounded-card border border-line-2 bg-surface p-1 shadow-lg"
              style={{ top: anchor.top, right: anchor.right }}
            >
              {visible.map((item) => (
                <button
                  key={item.action}
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setOpen(false);
                    onAction(group, item.action);
                  }}
                  className={`flex w-full items-center gap-2 rounded-ctl px-2.5 py-1.5 text-left text-xs transition-colors ${
                    item.destructive
                      ? 'text-crit-ink hover:bg-crit/15'
                      : 'text-ink-2 hover:bg-raised hover:text-ink'
                  }`}
                >
                  <item.icon className="size-3.5 shrink-0" />
                  {item.label}
                </button>
              ))}
            </span>,
            document.body,
          )
        : null}
    </span>
  );
}

function SquadGroupRows({
  group,
  serverId,
  canChat,
  canBulk,
  canForceTeamChange,
  canDisbandSquad,
  onSquadAction,
  selected,
  onToggleSelected,
  onSelectGroup,
  onMessageSquad,
  onOpenPlayer,
  onPrefetchPlayer,
  marksByPlayer,
  isFirst = false,
  hue,
}: RosterRowsProps & {
  group: SquadGroup;
  /** Первый отряд в таблице не получает верхний разделитель — над ним уже шапка. */
  isFirst?: boolean;
  /** Цвет группы: чип номера и левая кромка строк — отряды различаются с первого взгляда. */
  hue: (typeof SQUAD_HUES)[number];
}) {
  // Свёрнутый отряд показывает только шапку: так составы можно быстро
  // «пролистать» и переносить фокус между группами, не теряясь в простыне строк.
  const [collapsed, setCollapsed] = useState(false);
  const messageable = canChat && group.team_id != null && group.squad_id != null;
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
  const colSpan = 2 + (canBulk ? 1 : 0);
  const groupSelectable = group.players
    .map((player) => player.player_id)
    .filter((id): id is string => id !== null);
  const groupSelected =
    groupSelectable.length > 0 && groupSelectable.every((id) => selected.has(id));

  return (
    <>
      {/* Двойная линия сверху отделяет отряды друг от друга. Она вешается
          на ячейку, а не на строку: `divide-y` у TableBody ставит каждой
          строке `border-top-width: 1px` и своей специфичностью затирает
          `border-t-2` на <tr> — без линии на ячейке шапки соседних отрядов
          сливаются, и свёрнутый отряд «забирает» следующий. */}
      <tr className="bg-raised">
        {/* Не `Th`: заголовок колонки набирается заглавными, а это название
            отряда — смысловой текст, и капслок ему запрещён (§1). */}
        <th
          scope="colgroup"
          colSpan={colSpan}
          className={`px-2 py-1.5 text-left text-[13px] font-semibold text-ink-2 sm:px-3 ${
            isFirst ? '' : 'border-t-2 border-line-2'
          }`}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="flex min-w-0 items-center gap-2">
              <button
                type="button"
                className="flex shrink-0 items-center text-ink-3 transition-colors hover:text-ink"
                title={collapsed ? 'Развернуть отряд' : 'Свернуть отряд'}
                aria-expanded={!collapsed}
                onClick={() => setCollapsed((v) => !v)}
              >
                {collapsed ? (
                  <ChevronRightIcon className="size-4" />
                ) : (
                  <ChevronDownIcon className="size-4" />
                )}
              </button>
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
                  className={`w-6 shrink-0 rounded-sm px-0.5 text-center tabular-nums ${hue}`}
                  title="Номер отряда"
                >
                  {squadLabel(group.squad_id)}
                </span>
              ) : null}
              <span className="truncate">{squadTitle}</span>
              {group.locked ? (
                // Значок сам по себе ничего не сообщает и цветом тоже: подпись
                // уходит в текст для скринридера и во всплывающую подсказку.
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
            <span className="flex shrink-0 items-center gap-0.5">
              {messageable ? (
                <IconButton
                  icon={<ChatIcon className="size-4" />}
                  label={`Сообщение отряду: ${label}`}
                  onClick={() =>
                    onMessageSquad({
                      serverId,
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
              {group.team_id != null && group.squad_id != null ? (
                <SquadMenu
                  label={label}
                  group={group}
                  canChat={canChat}
                  canForceTeamChange={canForceTeamChange}
                  canDisbandSquad={canDisbandSquad}
                  onAction={onSquadAction}
                />
              ) : null}
            </span>
          </div>
        </th>
      </tr>
      {/* Подписи колонок повторяются в каждом отряде, под его шапкой: когда
          таблица держала их один раз на самом верху, шапка командирского
          отряда (первая, без верхнего разделителя) зрительно «съедала» и
          подписи, и границу со следующим отрядом. `aria-hidden`: это
          декоративный дубль, имя таблицы несёт её `aria-label`. */}
      {collapsed ? null : (
        <>
          <tr className="bg-surface/60">
            {canBulk ? <td className="px-2 py-0.5 sm:px-3" /> : null}
            <td
              aria-hidden="true"
              className="px-2 py-0.5 text-2xs font-medium uppercase tracking-[0.1em] text-ink-4 sm:px-3"
            >
              Игрок
            </td>
            <td
              aria-hidden="true"
              className="w-24 px-2 py-0.5 text-right text-2xs font-medium uppercase tracking-[0.1em] text-ink-4 sm:px-3"
            >
              На сервере
            </td>
          </tr>
          {group.players.map((player) => (
            <RosterRow
              key={player.eos_id}
              player={player}
              canBulk={canBulk}
              checked={player.player_id !== null && selected.has(player.player_id)}
              onToggleSelected={onToggleSelected}
              onOpenPlayer={onOpenPlayer}
              onPrefetchPlayer={onPrefetchPlayer}
              marksByPlayer={marksByPlayer}
            />
          ))}
        </>
      )}
    </>
  );
}

/**
 * Колонка «На сервере» со своим секундным таймером: тикает только эта ячейка,
 * а не весь ростер, и не тикает, пока вкладка скрыта.
 */
function TimeOnServer({ firstSeenAt }: { firstSeenAt: string | null }) {
  const [now, setNow] = useState<number>(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') setNow(Date.now());
    }, 1000);
    return () => clearInterval(timer);
  }, []);
  return <>{formatTimeOnServer(firstSeenAt, now)}</>;
}

function RosterRow({
  player,
  canBulk,
  checked,
  onToggleSelected,
  onOpenPlayer,
  onPrefetchPlayer,
  marksByPlayer,
}: {
  player: RosterPlayer;
  canBulk: boolean;
  checked: boolean;
  onToggleSelected: (playerId: string) => void;
  onOpenPlayer: (player: RosterPlayer) => void;
  onPrefetchPlayer?: (playerId: string) => void;
  marksByPlayer: ReadonlyMap<string, RosterMark[]>;
}) {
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
    <TableRow interactive selected={checked} className={`h-9 sm:h-10 ${rowTint}`}>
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
          {/* Имя — кнопка, а не ссылка: клик открывает карточку игрока с
              крупными действиями, а досье открывается уже из карточки.
              У игрока с панельной ролью имя красится её цветом из RBAC —
              админа видно в списке из ста строк с первого взгляда. */}
          <button
            type="button"
            className="truncate text-left text-[14px] font-medium text-ink transition-colors hover:brightness-125 sm:text-[15px]"
            style={player.panel_role ? roleTextColor(player.panel_role.color) : undefined}
            title={identity}
            // Клик идёт следом за наведением — префетч успевает прогреть
            // кэш чтений, и карточка открывается почти без ожидания.
            onPointerEnter={() =>
              player.player_id !== null ? onPrefetchPlayer?.(player.player_id) : undefined
            }
            onFocus={() =>
              player.player_id !== null ? onPrefetchPlayer?.(player.player_id) : undefined
            }
            onClick={() => onOpenPlayer(player)}
          >
            {player.name}
          </button>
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
              width={28}
              height={28}
              className="size-5 shrink-0 [filter:var(--kit-icon-filter)] sm:size-7"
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
          {marks.length > 0 ? (
            <span
              className="inline-flex shrink-0 items-center gap-1 rounded-sm bg-sky-500/20 px-1.5 py-1 text-sky-300"
              title={`Метки: ${marks.map((mark) => mark.label_ru).join(', ')}`}
              role="img"
              aria-label={`Метки: ${marks.map((mark) => mark.label_ru).join(', ')}`}
            >
              <FlagIcon className="size-[14px]" />
              {marks.length > 1 ? (
                <span className="text-xs font-semibold">{marks.length}</span>
              ) : null}
            </span>
          ) : null}
        </span>
      </Td>
      <Td numeric className="whitespace-nowrap text-[12px] sm:text-[13px]">
        <TimeOnServer firstSeenAt={player.first_seen_at} />
      </Td>
    </TableRow>
  );
}
