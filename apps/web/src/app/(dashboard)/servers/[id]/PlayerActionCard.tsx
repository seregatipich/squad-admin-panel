'use client';
import type { ReactNode } from 'react';
import { useId, useMemo, useState } from 'react';
import type { BulkModerationTarget } from '@/components/BulkModerationModal';
import type { DossierSkill } from '@/components/dossier';
import { RoleIcon, RoleName } from '@/components/RoleIcon';
import {
  AlertDialog,
  BanIcon,
  BookIcon,
  Button,
  buttonClassName,
  CalendarIcon,
  ChatIcon,
  Checkbox,
  ChevronDownIcon,
  CrosshairIcon,
  FlagIcon,
  InlineBanner,
  LogoutIcon,
  Modal,
  SegmentedControl,
  SkullIcon,
  SwordsIcon,
  Textarea,
  TextInput,
  UserIcon,
  UsersIcon,
  WarningIcon,
} from '@/components/ui';
import { handleTablistKeyDown } from '@/components/ui/roving-tabs';
import { apiSend } from '@/lib/api';
import type { PlayerMark } from '@/lib/marks';
import { invalidateReadCache } from '@/lib/read-cache';
import { useApiResource, useCachedResource } from '@/lib/use-polled-resource';
import { DailyBarsChart } from '../../all-players/[id]/DailyBarsChart';
import type { MarkType } from '../../settings/mark-types/helpers';
import {
  describeMarkError,
  describeUnbanError,
  fillPresenceDays,
  formatKd,
  isLedgerOnlyUnbanRefusal,
  isStaleMarkError,
  type ModerationActionRow,
  type PresenceDay,
  pickActiveBan,
  sendUnban,
  UNBAN_ACKNOWLEDGE_LABEL,
  UNBAN_ACKNOWLEDGE_REQUIRED_TEXT,
  UNBAN_NOT_IN_GAME_NOTICE,
} from './player-card-helpers';
import { ChatPanel, CombatPanel, HistoryPanel, JoinsPanel } from './player-card-panels';
import { activeBansPath, PRESENCE_DEFAULT_RANGE, presenceDailyPath } from './player-card-prefetch';
import type { QuickRequest, quickAbilities } from './QuickModerationDialog';
import {
  formatTimeOnServer,
  kitIconSrc,
  kitLabel,
  type RosterPlayer,
  squadLabel,
  teamLabel,
} from './roster-format';
import type { SquadActionRequest } from './SquadActionDialog';
import { CrownGlyph } from './squad-crown';

const ACTION_BUTTON = 'h-11 justify-start gap-2.5 px-3 text-sm';

interface ProfilePlayer {
  steam_id64: string | null;
  canonical_name: string;
  first_seen_at: string;
  last_seen_at: string;
  total_time_played_seconds: number;
  avatar_url: string | null;
  persona_name: string | null;
  vac_banned: boolean | null;
  vac_ban_count: number | null;
  game_ban_count: number | null;
  steam_playtime_minutes: number | null;
}

interface DiscordState {
  linked: boolean;
  discord_username: string | null;
}

type CardTab = 'marks' | 'chat' | 'frags' | 'deaths' | 'teamkills' | 'joins' | 'history';

const TABS: ReadonlyArray<{ id: CardTab; label: string; icon: typeof ChatIcon }> = [
  { id: 'marks', label: 'Метки', icon: FlagIcon },
  { id: 'chat', label: 'Чат', icon: ChatIcon },
  { id: 'frags', label: 'Фраги', icon: SwordsIcon },
  { id: 'deaths', label: 'Смерти', icon: SkullIcon },
  { id: 'teamkills', label: 'Тимкиллы', icon: CrosshairIcon },
  { id: 'joins', label: 'Заходы', icon: CalendarIcon },
  { id: 'history', label: 'История', icon: BookIcon },
];

/** Вкладки, которые API отдаёт только с флагом роли `combat_view`. */
const COMBAT_TABS: ReadonlySet<CardTab> = new Set<CardTab>(['frags', 'deaths', 'teamkills']);

/** «2077ч 50м» — компактная запись часов для плашек статистики. */
function formatPlayedHours(seconds: number): string {
  const h = Math.floor(seconds / 3600);
  const m = Math.round((seconds % 3600) / 60);
  return m > 0 ? `${h}ч ${m}м` : `${h}ч`;
}

function formatDateTime(iso: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString('ru-RU', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

/**
 * Диапазоны графика активности; «год» — 365 дней. Набор совпадает с тем,
 * что принимает `GET /api/v1/players/:id/presence/daily` (`30 | 90 | 365`):
 * любое другое значение API отвергает с 400.
 */
const PRESENCE_RANGES = [
  { value: '30', label: '30д' },
  { value: '90', label: '90д' },
  { value: '365', label: 'Год' },
] as const;
type PresenceRange = (typeof PRESENCE_RANGES)[number]['value'];

function markToneClass(severity: number): string {
  if (severity >= 3) return 'border-l-crit text-crit-ink';
  if (severity === 2) return 'border-l-warn text-warn-ink';
  return 'border-l-accent text-ink';
}

interface PlayerActionCardProps {
  player: RosterPlayer | null;
  /** Сервер, с ростера которого открыта карточка, — для приоритета бана этого сервера. */
  serverId: string;
  canChat: boolean;
  /** Squad `forceteamchange`: «Перекинуть в другую команду» и «Убрать из отряда». */
  canSquadActions?: boolean;
  onSquadAction?: (request: SquadActionRequest) => void;
  abilities: ReturnType<typeof quickAbilities>;
  /**
   * Панельные ключи из `GET /api/v1/me` (`permissions`, без фильтра `mod:`):
   * редактор меток смотрит `player:set_flags`, вкладка чата — `events:view`.
   */
  panelPermissions?: readonly string[];
  /**
   * Флаг роли `combat_view` из `GET /api/v1/me`: без него вкладки «Фраги»,
   * «Смерти» и «Тимкиллы» скрыты и их три запроса не уходят (API ответил бы 403).
   */
  canViewCombat?: boolean;
  onClose: () => void;
  onQuickAction: (request: QuickRequest) => void;
  onMessage: (player: RosterPlayer) => void;
}

/**
 * Карточка игрока по клику в живом составе: крупные действия с подписями, метки, боевая
 * сводка и последние наказания с автором. Сама карточка действий не выполняет:
 * предупреждение/кик/бан передаёт выше в `QuickModerationDialog`, сообщение — в
 * `DirectMessageModal`, чтобы вся модерация шла по одному проверенному пути.
 *
 * Досье, метки и журнал догружаются лениво и по отдельности: секция, не сумевшая загрузиться,
 * просто не показывается. Боевые вкладки без флага роли `combat_view` не показываются и не
 * запрашиваются.
 *
 * Игрок приходит из живого ростера, а не снимком с момента клика: после смены команды карточка
 * показывает новую команду и отряд, и действия уходят с ними. Состояние карточки (вкладка,
 * диапазон графика, окно разбана с причиной) принадлежит игроку и сбрасывается при смене
 * `eos_id`, поэтому текст, набранный для одного игрока, не переходит к следующему.
 */
export function PlayerActionCard({ player, ...props }: PlayerActionCardProps) {
  if (!player) return null;
  return <PlayerCard key={player.eos_id} player={player} {...props} />;
}

function PlayerCard({
  player,
  serverId,
  canChat,
  canSquadActions = false,
  onSquadAction,
  abilities,
  panelPermissions = [],
  canViewCombat = false,
  onClose,
  onQuickAction,
  onMessage,
}: PlayerActionCardProps & { player: RosterPlayer }) {
  const playerId = player.player_id;
  const [tab, setTab] = useState<CardTab>('history');
  const [presenceRange, setPresenceRange] = useState<PresenceRange>(PRESENCE_DEFAULT_RANGE);
  const [historyVersion, setHistoryVersion] = useState(0);
  const [unbanOpen, setUnbanOpen] = useState(false);
  const [unbanReason, setUnbanReason] = useState('');
  const [unbanBusy, setUnbanBusy] = useState(false);
  const [unbanError, setUnbanError] = useState<string | null>(null);
  // Отказ «строки бана нет» оператор снимает явным подтверждением; без отказа флажка нет.
  const [unbanAcknowledgeNeeded, setUnbanAcknowledgeNeeded] = useState(false);
  const [unbanAcknowledged, setUnbanAcknowledged] = useState(false);
  const [unbanNotInGame, setUnbanNotInGame] = useState(false);
  const tabsId = useId();
  const canFlags = panelPermissions.includes('player:set_flags');
  const canViewEvents = panelPermissions.includes('events:view');
  const canUnban = panelPermissions.includes('mod:unban');

  // Досье, метки и журнал грузятся лениво и по-отдельности через общий кэш
  // (его греет hover-префетч ростера); сбой секции не ломает остальные.
  const playerPath = playerId ? `/api/v1/players/${playerId}` : null;
  const marksRead = useCachedResource<{ items?: PlayerMark[] }>(
    playerPath && `${playerPath}/marks?include_cleared=true`,
  );
  const activeBanRead = useCachedResource<{ actions?: ModerationActionRow[] }>(
    playerId && activeBansPath(playerId),
  );
  const dossier = useCachedResource<{ skill?: DossierSkill }>(
    playerPath && `${playerPath}/dossier`,
  ).data;
  const profileBody = useCachedResource<{
    player?: ProfilePlayer;
    clan?: { name: string; tags: string[] } | null;
    locations?: Array<{ country_code: string; country_name: string | null }>;
  }>(playerPath).data;
  const discord = useCachedResource<DiscordState>(playerPath && `${playerPath}/discord`).data;
  const primetimeBody = useCachedResource<{ primetime?: { label: string } | null }>(
    playerPath && `${playerPath}/primetime`,
  ).data;
  // График активности грузится отдельным запросом на каждый диапазон:
  // переключатель 30/90/365 не должен перетягивать остальные секции.
  const presenceRead = useCachedResource<{
    series?: PresenceDay[];
    live?: { online: boolean; since: string | null };
  }>(playerId && presenceDailyPath(playerId, presenceRange));

  const target: BulkModerationTarget | null = player.player_id
    ? { playerId: player.player_id, name: player.name }
    : null;
  const kit = kitLabel(player.role);
  const where =
    player.team_id != null
      ? `Команда ${teamLabel(player.team_id)}${player.squad_id != null ? ` · Отряд ${squadLabel(player.squad_id)}` : ' · без отряда'}`
      : 'Без команды';
  const marks = marksRead.data?.items ?? [];
  const skill = dossier?.skill ?? null;
  const profile = profileBody?.player ?? null;
  const clanTag = profileBody?.clan ? (profileBody.clan.tags[0] ?? profileBody.clan.name) : null;
  const firstLocation = profileBody?.locations?.[0];
  const location = firstLocation
    ? (firstLocation.country_name ?? firstLocation.country_code)
    : null;
  const primetime = primetimeBody?.primetime?.label ?? null;
  const presence = presenceRead.data?.series ?? [];
  const liveSince = presenceRead.data?.live?.online ? (presenceRead.data.live.since ?? null) : null;
  const activeBan = pickActiveBan(activeBanRead.data?.actions, serverId);
  const activeMarks = marks.filter((m) => m.active);
  const showUnban = canUnban && activeBan !== null;
  const canBanNick = panelPermissions.includes('mod:ban_temp');
  // Действие уходит с командой и отрядом, показанными на карточке; API откажет, если ростер уже другой.
  const teamId = player.team_id;
  const squadId = player.squad_id;
  const canMovePlayer = canSquadActions && onSquadAction !== undefined && teamId !== null;
  const hasActions =
    target !== null &&
    (abilities.warn || abilities.kick || abilities.ban || canChat || showUnban || canMovePlayer);
  const visibleTabs = TABS.filter((t) => {
    if (t.id === 'chat') return canViewEvents;
    if (COMBAT_TABS.has(t.id)) return canViewCombat;
    return true;
  });

  const reports = player.report_count ?? 0;
  const violations = player.violation_count ?? 0;
  const steamId = profile?.steam_id64 ?? player.steam_id64;
  const kd = skill?.kd ?? null;

  async function submitUnban() {
    if (!activeBan || unbanBusy) return;
    const trimmed = unbanReason.trim();
    if (!trimmed) {
      setUnbanError('Укажите причину разбана — она попадёт в журнал.');
      return;
    }
    if (unbanAcknowledgeNeeded && !unbanAcknowledged) {
      setUnbanError(UNBAN_ACKNOWLEDGE_REQUIRED_TEXT);
      return;
    }
    setUnbanBusy(true);
    setUnbanError(null);
    // Чтение, стартовавшее посреди разбана, закэшировало бы состояние «до»
    // на 30 с, поэтому кэш игрока сбрасывается и до запроса, и после него.
    invalidateReadCache(`/api/v1/players/${playerId}`);
    try {
      setUnbanNotInGame(await sendUnban(activeBan.id, trimmed, unbanAcknowledgeNeeded));
      setUnbanOpen(false);
      setUnbanReason('');
    } catch (unbanErr) {
      setUnbanAcknowledgeNeeded(isLedgerOnlyUnbanRefusal(unbanErr));
      setUnbanAcknowledged(false);
      setUnbanError(describeUnbanError(unbanErr));
    } finally {
      // Журнал мог измениться и при отказе (бан уже сняли в другом окне), а у
      // игрока может остаться второй действующий бан — берём состояние с сервера.
      invalidateReadCache(`/api/v1/players/${playerId}`);
      setHistoryVersion((version) => version + 1);
      void activeBanRead.refresh();
      setUnbanBusy(false);
    }
  }

  function renderPanel(id: CardTab, panelPlayerId: string): ReactNode {
    switch (id) {
      case 'marks':
        return (
          <MarksPanel
            playerId={panelPlayerId}
            marks={marks}
            failed={marksRead.error !== null}
            canEdit={canFlags}
            onChanged={() => {
              // Метки изменены действием — свежий ответ не должен прийти из кэша, который грел hover-префетч.
              invalidateReadCache(`/api/v1/players/${panelPlayerId}/marks`);
              void marksRead.refresh();
            }}
          />
        );
      case 'chat':
        return <ChatPanel playerId={panelPlayerId} />;
      case 'joins':
        return <JoinsPanel playerId={panelPlayerId} />;
      case 'history':
        return <HistoryPanel playerId={panelPlayerId} reloadToken={historyVersion} />;
      case 'frags':
      case 'deaths':
      case 'teamkills':
        return <CombatPanel playerId={panelPlayerId} kind={id} />;
    }
  }

  const identRows: Array<{ label: string; value: ReactNode; title?: string }> = [
    { label: 'Steam ID', value: steamId ?? '—', title: steamId ?? undefined },
    { label: 'EOS', value: player.eos_id || '—', title: player.eos_id || undefined },
    {
      label: 'VAC',
      value:
        profile?.vac_banned == null
          ? '—'
          : profile.vac_banned
            ? `да${profile.vac_ban_count ? ` ×${profile.vac_ban_count}` : ''}`
            : 'нет',
    },
    {
      label: 'Discord',
      value: discord ? (discord.linked ? (discord.discord_username ?? 'привязан') : 'нет') : '—',
    },
    { label: 'Локация', value: location ?? '—' },
    { label: 'Прайм-тайм', value: primetime ?? '—' },
    { label: 'Первый заход', value: formatDateTime(profile?.first_seen_at ?? null) },
    { label: 'Последний заход', value: formatDateTime(profile?.last_seen_at ?? null) },
  ];

  return (
    <Modal
      open
      onClose={onClose}
      size="2xl"
      position="end"
      title={player.name}
      closeLabel="Закрыть"
    >
      <div className="space-y-3">
        {/* Шапка: аватар/кит, имя с кланом и ролью, статусы под ником. */}
        <div className="flex items-center gap-3">
          <span className="grid size-16 shrink-0 place-items-center overflow-hidden rounded-card border border-line bg-surface text-ink-2">
            {profile?.avatar_url ? (
              // biome-ignore lint/performance/noImgElement: external avatar, small thumbnail
              <img
                src={profile.avatar_url}
                alt={player.name}
                width={64}
                height={64}
                className="size-16 object-cover"
              />
            ) : kitIconSrc(player.role) ? (
              // biome-ignore lint/performance/noImgElement: kit icon is a small static asset from public/
              <img
                src={kitIconSrc(player.role) ?? ''}
                alt={kit ?? player.role ?? ''}
                width={56}
                height={56}
                className="size-14 [filter:var(--kit-icon-filter)]"
              />
            ) : (
              <UserIcon className="size-8" />
            )}
          </span>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-baseline gap-x-2">
              <h3 className="truncate text-lg font-semibold text-ink">{player.name}</h3>
              {clanTag ? <span className="text-sm text-ink-3">[{clanTag}]</span> : null}
              {player.panel_role ? (
                <span className="inline-flex items-center gap-1.5 text-sm font-medium">
                  <RoleIcon name={player.panel_role.name} color={player.panel_role.color} />
                  <RoleName name={player.panel_role.name} color={player.panel_role.color} />
                </span>
              ) : null}
            </div>
            <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-ink-3">
              {kit ? <span>{kit}</span> : null}
              <span>{where}</span>
              {player.is_leader ? (
                <span className="inline-flex items-center gap-1 text-ink-2">
                  <SquadLeaderMark /> командир
                </span>
              ) : null}
              {player.first_seen_at ? (
                <span className="text-good">
                  на сервере {formatTimeOnServer(player.first_seen_at, Date.now())}
                </span>
              ) : null}
            </div>
            {(reports > 0 || violations > 0) && (
              <div className="mt-1 flex flex-wrap items-center gap-1.5 text-2xs">
                {reports > 0 ? (
                  <span className="rounded-sm bg-crit/15 px-1.5 py-0.5 font-medium text-crit">
                    Репортов: {reports}
                  </span>
                ) : null}
                {violations > 0 ? (
                  <span className="rounded-sm bg-warn/15 px-1.5 py-0.5 font-medium text-warn-ink">
                    Нарушений: {violations}
                  </span>
                ) : null}
              </div>
            )}
          </div>
          <div className="flex shrink-0 flex-col items-end gap-1.5">
            {player.player_id ? (
              // Обычная <a>, а не ButtonLink: next/link внутри нативного
              // <dialog> не даёт переход — ссылка уходит полной навигацией.
              <a
                href={`/all-players/${player.player_id}`}
                className={buttonClassName({ className: 'no-underline' })}
              >
                Профиль
              </a>
            ) : null}
            {/* Активные метки — значки справа; клик ведёт на вкладку «Метки». */}
            {activeMarks.length > 0 ? (
              <div className="flex max-w-60 flex-wrap justify-end gap-1">
                {activeMarks.slice(0, 4).map((mark) => (
                  <button
                    key={mark.id}
                    type="button"
                    onClick={() => setTab('marks')}
                    title={mark.comment ?? mark.mark_type.label_ru}
                    className={`inline-flex items-center gap-1 rounded-sm border border-line border-l-2 bg-raised px-1.5 py-0.5 text-2xs font-medium ${markToneClass(mark.mark_type.severity)}`}
                  >
                    <FlagIcon className="size-3 shrink-0" />
                    {mark.mark_type.label_ru}
                  </button>
                ))}
                {activeMarks.length > 4 ? (
                  <button
                    type="button"
                    onClick={() => setTab('marks')}
                    className="rounded-sm bg-raised px-1.5 py-0.5 text-2xs text-ink-3"
                  >
                    +{activeMarks.length - 4}
                  </button>
                ) : null}
              </div>
            ) : null}
          </div>
        </div>

        {/* Действия модерации — крупными кнопками сразу под шапкой. */}
        {target && hasActions ? (
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
            {abilities.warn ? (
              <Button
                fullWidth
                className={ACTION_BUTTON}
                onClick={() => onQuickAction({ action: 'warn', target })}
              >
                <WarningIcon className="size-4 shrink-0" />
                Предупредить
              </Button>
            ) : null}
            {abilities.kick ? (
              <Button
                fullWidth
                className={ACTION_BUTTON}
                onClick={() => onQuickAction({ action: 'kick', target })}
              >
                <LogoutIcon className="size-4 shrink-0" />
                Кикнуть
              </Button>
            ) : null}
            {canChat ? (
              <Button fullWidth className={ACTION_BUTTON} onClick={() => onMessage(player)}>
                <ChatIcon className="size-4 shrink-0" />
                Сообщение
              </Button>
            ) : null}
            {abilities.ban ? (
              <Button
                variant="destructive"
                fullWidth
                className={ACTION_BUTTON}
                onClick={() => onQuickAction({ action: 'ban', target })}
              >
                <BanIcon className="size-4 shrink-0" />
                Забанить
              </Button>
            ) : null}
            {canBanNick ? (
              <Button
                variant="destructive"
                fullWidth
                className={ACTION_BUTTON}
                onClick={() => onQuickAction({ action: 'ban', target, banSubject: 'nick' })}
              >
                <BanIcon className="size-4 shrink-0" />
                Забанить по нику
              </Button>
            ) : null}
            {canMovePlayer ? (
              <Button
                fullWidth
                className={ACTION_BUTTON}
                onClick={() =>
                  onSquadAction({
                    kind: 'team-change',
                    serverId,
                    player: { eosId: player.eos_id, name: player.name, teamId },
                  })
                }
              >
                <UsersIcon className="size-4 shrink-0" />
                Перекинуть в другую команду
              </Button>
            ) : null}
            {canMovePlayer && squadId !== null ? (
              <Button
                fullWidth
                className={ACTION_BUTTON}
                onClick={() =>
                  onSquadAction({
                    kind: 'remove-from-squad',
                    serverId,
                    player: { eosId: player.eos_id, name: player.name, teamId, squadId },
                  })
                }
              >
                <LogoutIcon className="size-4 shrink-0" />
                Убрать из отряда
              </Button>
            ) : null}
            {showUnban ? (
              <Button
                variant="success"
                fullWidth
                className={ACTION_BUTTON}
                onClick={() => {
                  setUnbanAcknowledgeNeeded(false);
                  setUnbanAcknowledged(false);
                  setUnbanNotInGame(false);
                  setUnbanOpen(true);
                }}
              >
                <LogoutIcon className="size-4 shrink-0 rotate-180" />
                Разбанить
              </Button>
            ) : null}
          </div>
        ) : (
          <InlineBanner
            tone="warn"
            title={target ? 'Нет доступных действий' : 'Действия недоступны'}
            description={
              target
                ? 'У вашей роли нет прав на действия с игроками.'
                : 'Игрок ещё не сопоставлен с профилем панели.'
            }
          />
        )}

        {/* Активный бан — плашкой с причиной сразу на карточке, чтобы не
            лезть в журнал за контекстом. */}
        {activeBanRead.error ? (
          <InlineBanner
            tone="warn"
            title="Не удалось проверить действующие баны"
            description="Отсутствие плашки бана ниже ничего не значит."
            action={
              <Button size="sm" onClick={() => void activeBanRead.refresh()}>
                Повторить
              </Button>
            }
          />
        ) : null}
        {unbanNotInGame ? (
          <InlineBanner
            tone="warn"
            title={UNBAN_NOT_IN_GAME_NOTICE.title}
            description={UNBAN_NOT_IN_GAME_NOTICE.description}
            onDismiss={() => setUnbanNotInGame(false)}
            dismissLabel="Скрыть предупреждение"
          />
        ) : null}
        {activeBan ? (
          <InlineBanner
            tone="crit"
            title={`Забанен${activeBan.server_name ? ` на «${activeBan.server_name}»` : ''}`}
            description={activeBan.reason ?? 'Причина не указана.'}
          />
        ) : null}

        {/* Идентификация: две колонки «метка — значение». */}
        <dl className="grid grid-cols-1 gap-x-6 gap-y-1 rounded-card border border-line bg-raised/50 p-3 text-xs sm:grid-cols-2">
          {identRows.map(({ label, value, title }) => (
            <div key={label} className="flex items-baseline gap-2">
              <dt className="w-24 shrink-0 text-ink-3">{label}</dt>
              <dd className="min-w-0 flex-1 truncate font-mono text-ink-2" title={title}>
                {value}
              </dd>
            </div>
          ))}
        </dl>

        {/* Плашки онлайна и график активности — по умолчанию за 30 дней. */}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
          <dl className="grid grid-cols-3 gap-2 sm:grid-cols-1">
            <StatPill
              label="Онлайн"
              value={profile ? formatPlayedHours(profile.total_time_played_seconds) : '—'}
              hint={liveSince ? 'сейчас в игре' : undefined}
            />
            <StatPill
              label="Часы в Steam"
              value={
                profile?.steam_playtime_minutes
                  ? formatPlayedHours(profile.steam_playtime_minutes * 60)
                  : '—'
              }
            />
            <StatPill label="Матчи" value={skill ? String(skill.matches) : '—'} />
          </dl>
          <PresenceChart
            series={presence}
            range={presenceRange}
            failed={presenceRead.error !== null}
            onRetry={() => void presenceRead.refresh()}
            onRangeChange={(value) => setPresenceRange(value as PresenceRange)}
          />
        </div>

        {/* Боевая сводка — плитки в одну строку. */}
        {skill ? (
          <dl className="grid grid-cols-3 gap-2 sm:grid-cols-5">
            {(
              [
                ['K/D', formatKd(kd, skill.deaths), 'text-accent-ink'],
                ['Убийства', skill.kills, 'text-ink'],
                ['Смерти', skill.deaths, 'text-ink'],
                ['ТК', skill.teamkills, skill.teamkills > 0 ? 'text-crit' : 'text-ink'],
                [kit ?? 'Кит', kitIconSrc(player.role) ? null : (kit ?? '—'), 'text-ink'],
              ] as const
            ).map(([label, value, tone], i) => (
              <div
                key={label}
                className="rounded-ctl border border-line bg-raised px-2.5 py-2 text-center"
              >
                <dd className={`text-lg font-semibold tabular-nums ${tone}`}>
                  {i === 4 && kitIconSrc(player.role) ? (
                    // biome-ignore lint/performance/noImgElement: kit icon is a small static asset from public/
                    <img
                      src={kitIconSrc(player.role) ?? ''}
                      alt={kit ?? ''}
                      width={24}
                      height={24}
                      className="mx-auto size-6 [filter:var(--kit-icon-filter)]"
                    />
                  ) : (
                    (value ?? '—')
                  )}
                </dd>
                <dt className="text-2xs text-ink-3">{label}</dt>
              </div>
            ))}
          </dl>
        ) : null}

        {/* Горизонтальная лента вкладок под общим блоком. */}
        {playerId ? (
          <div>
            <div
              role="tablist"
              aria-label="Разделы карточки игрока"
              onKeyDown={(event) =>
                handleTablistKeyDown(
                  event,
                  visibleTabs.map((t) => t.id),
                  tab,
                  setTab,
                )
              }
              className="-mx-1 flex gap-1 overflow-x-auto border-b border-line px-1"
            >
              {visibleTabs.map(({ id, label, icon: TabIcon }) => {
                const selected = tab === id;
                return (
                  <button
                    key={id}
                    type="button"
                    role="tab"
                    id={`${tabsId}-tab-${id}`}
                    aria-selected={selected}
                    aria-controls={`${tabsId}-panel-${id}`}
                    tabIndex={selected ? 0 : -1}
                    onClick={() => setTab(id)}
                    className={`-mb-px inline-flex shrink-0 items-center gap-1.5 border-b-2 px-3 py-2 text-xs font-medium transition ${
                      selected
                        ? 'border-accent text-ink'
                        : 'border-transparent text-ink-3 hover:text-ink-2'
                    }`}
                  >
                    <TabIcon className="size-3.5" />
                    {label}
                    {id === 'marks' && activeMarks.length > 0 ? (
                      <span className="rounded-sm bg-warn/15 px-1 text-2xs text-warn-ink">
                        {activeMarks.length}
                      </span>
                    ) : null}
                  </button>
                );
              })}
            </div>

            {/* Неактивные вкладки остаются смонтированными (hidden): переключение
                между «фрагами» и «тимкиллами» не должно перезапрашивать API. */}
            <div className="pt-3">
              {visibleTabs.map(({ id }) => (
                <div
                  key={id}
                  role="tabpanel"
                  id={`${tabsId}-panel-${id}`}
                  aria-labelledby={`${tabsId}-tab-${id}`}
                  hidden={tab !== id}
                >
                  {renderPanel(id, playerId)}
                </div>
              ))}
            </div>
          </div>
        ) : null}
      </div>
      {/* Разбан — обратимая операция (журнал остаётся), поэтому подтверждение
          обычное, без ввода-челленджа; причина обязательна схемой API. */}
      <AlertDialog
        open={unbanOpen && activeBan !== null}
        onClose={() => setUnbanOpen(false)}
        title="Разбанить игрока"
        confirmLabel="Разбанить"
        tone="default"
        busy={unbanBusy}
        onConfirm={submitUnban}
        body={
          <div className="space-y-3">
            <p>
              {player.name} — бан
              {activeBan?.server_name ? ` на «${activeBan.server_name}»` : ''}
              {activeBan?.reason ? ` (${activeBan.reason})` : ''} будет отменён.
            </p>
            <Textarea
              aria-label="Причина разбана"
              value={unbanReason}
              onChange={(e) => setUnbanReason(e.target.value)}
              maxLength={300}
              rows={2}
              placeholder="Причина разбана"
              invalid={unbanError !== null}
            />
            {unbanError ? <p className="text-xs text-crit">{unbanError}</p> : null}
            {unbanAcknowledgeNeeded ? (
              <Checkbox
                label={UNBAN_ACKNOWLEDGE_LABEL}
                checked={unbanAcknowledged}
                onChange={(e) => setUnbanAcknowledged(e.target.checked)}
              />
            ) : null}
          </div>
        }
      />
    </Modal>
  );
}

function StatPill({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="rounded-ctl border border-line bg-raised px-2.5 py-2 text-center">
      <dd className="text-lg font-semibold tabular-nums text-ink">{value}</dd>
      <dt className="text-2xs text-ink-3">
        {label}
        {hint ? <span className="ml-1 text-good">· {hint}</span> : null}
      </dt>
    </div>
  );
}

/**
 * График активности: stacked-бары «онлайн + буст» по дням за выбранный
 * диапазон (30/90/365). Чистый SVG без зависимостей; ось Y — сетка по часам
 * (`niceHourMax` подбирает круглый максимум), наведение на столбец показывает
 * точные часы строкой над графиком — тот же паттерн, что в профиле игрока.
 * Сам график данные не тянет — серию грузит карточка; при её сбое вместо
 * пустых столбцов (они читались бы как «не играл») показывается ошибка с повтором.
 */
function PresenceChart({
  series,
  range,
  failed,
  onRetry,
  onRangeChange,
}: {
  series: PresenceDay[];
  range: PresenceRange;
  failed: boolean;
  onRetry: () => void;
  onRangeChange: (value: string) => void;
}) {
  const dayCount = Number(range);
  const shown = useMemo(() => fillPresenceDays(series, dayCount), [series, dayCount]);

  return (
    <figure className="flex flex-col rounded-card border border-line bg-raised/50 p-3">
      <figcaption className="mb-1 flex flex-wrap items-center justify-between gap-2 text-2xs text-ink-3">
        <span className="inline-flex items-center gap-3">
          Активность
          <SegmentedControl
            items={PRESENCE_RANGES.map((r) => ({ value: r.value, label: r.label }))}
            value={range}
            onChange={onRangeChange}
            size="sm"
            ariaLabel="Диапазон графика активности"
          />
        </span>
        <span className="flex items-center gap-2">
          <span className="inline-flex items-center gap-1">
            <i className="inline-block size-2 rounded-[2px] bg-accent" /> онлайн
          </span>
          <span className="inline-flex items-center gap-1">
            <i className="inline-block size-2 rounded-[2px] bg-good" /> буст
          </span>
        </span>
      </figcaption>
      {failed ? (
        <div
          role="alert"
          className="flex flex-1 flex-col items-center justify-center gap-2 py-8 text-center text-xs text-ink-3"
        >
          <p>Не удалось загрузить график активности.</p>
          <Button size="sm" onClick={onRetry}>
            Повторить
          </Button>
        </div>
      ) : (
        <DailyBarsChart
          days={shown}
          ariaLabel={`График ежедневной активности за ${dayCount} дней`}
          segmentsOf={(d) => [
            { seconds: d.online_seconds, className: 'fill-accent/80' },
            { seconds: d.boost_seconds, className: 'fill-good/80' },
          ]}
          barTitle={(d) =>
            `${d.day}: онлайн ${formatPlayedHours(d.online_seconds)}${
              d.boost_seconds > 0 ? `, буст ${formatPlayedHours(d.boost_seconds)}` : ''
            }`
          }
          readout={(active) =>
            active ? (
              <span className="tabular-nums text-ink-2">
                {active.day} ·{' '}
                <span className="text-accent">{formatPlayedHours(active.online_seconds)}</span>
                {active.boost_seconds > 0 ? (
                  <span className="text-good">
                    {' '}
                    · буст {formatPlayedHours(active.boost_seconds)}
                  </span>
                ) : null}
              </span>
            ) : (
              <span className="text-ink-3">Наведите на столбец или выберите день стрелками</span>
            )
          }
        />
      )}
    </figure>
  );
}

function SquadLeaderMark() {
  return (
    <span role="img" aria-label="Командир отряда" className="inline-flex text-ink-2">
      <CrownGlyph className="size-4" />
    </span>
  );
}

/**
 * Одна активная метка: заголовок с типом всегда виден, а комментарий и автор
 * прячутся за клик — при пачке меток список не распухает (треды можно
 * сворачивать по одной).
 */
function MarkCard({
  mark,
  canEdit,
  busy,
  onClear,
}: {
  mark: PlayerMark;
  canEdit: boolean;
  busy: boolean;
  onClear: () => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <li
      className={`rounded-ctl border border-line border-l-2 bg-raised px-3 py-2 ${markToneClass(mark.mark_type.severity)}`}
    >
      <div className="flex items-start justify-between gap-2">
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen((v) => !v)}
          className="inline-flex min-w-0 items-center gap-1.5 text-left text-[13px] font-medium"
          title={open ? 'Скрыть детали метки' : 'Показать комментарий и детали'}
        >
          <FlagIcon className="size-3.5 shrink-0" />
          <span className="truncate">{mark.mark_type.label_ru}</span>
          <ChevronDownIcon
            className={`size-3 shrink-0 text-ink-3 transition-transform duration-150 ${open ? '' : '-rotate-90'}`}
          />
        </button>
        {canEdit ? (
          <Button size="sm" disabled={busy} onClick={onClear}>
            Снять
          </Button>
        ) : null}
      </div>
      {open ? (
        <>
          {mark.comment ? <p className="mt-1 text-xs text-ink-2">{mark.comment}</p> : null}
          <p className="mt-1 text-2xs text-ink-4">
            {mark.created_by_name ? `поставил ${mark.created_by_name} · ` : ''}
            {formatDateTime(mark.created_at)}
          </p>
        </>
      ) : null}
    </li>
  );
}

/**
 * Панель меток: активные метки карточками (тип, комментарий, автор, дата),
 * снятие через диалог с причиной — каждое снятие пишется в аудит API и
 * остаётся в «Снятые» ниже. Добавление — чипами типов вместо селекта.
 * Право `player:set_flags` проверяет и API; без него панель — только чтение.
 */
function MarksPanel({
  playerId,
  marks,
  failed,
  canEdit,
  onChanged,
}: {
  playerId: string;
  marks: PlayerMark[];
  failed: boolean;
  canEdit: boolean;
  onChanged: () => void;
}) {
  const typesRead = useApiResource<MarkType[]>('/api/v1/mark-types', { enabled: canEdit });
  const types = (Array.isArray(typesRead.data) ? typesRead.data : []).filter((t) => t.is_active);
  const [typeId, setTypeId] = useState<number | null>(null);
  const [comment, setComment] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [clearTarget, setClearTarget] = useState<PlayerMark | null>(null);
  const [clearReason, setClearReason] = useState('');
  const [clearBusy, setClearBusy] = useState(false);
  const reasonId = useId();

  const activeMarks = marks.filter((m) => m.active);
  const clearedMarks = marks.filter((m) => !m.active);
  const activeTypeIds = new Set(activeMarks.map((m) => m.mark_type.id));
  const options = types.filter((t) => !activeTypeIds.has(t.id));

  async function add() {
    if (!typeId || busy) return;
    setBusy(true);
    setError(null);
    // Кэш меток сбрасывается до запроса и после него: чтение, стартовавшее
    // посреди мутации, иначе закэшировало бы список «до» на весь TTL.
    invalidateReadCache(`/api/v1/players/${playerId}/marks`);
    try {
      await apiSend(`/api/v1/players/${playerId}/marks`, {
        method: 'POST',
        json: { mark_type_id: typeId, comment: comment.trim() || undefined },
      });
      setTypeId(null);
      setComment('');
      onChanged();
    } catch (e) {
      setError(describeMarkError(e));
      if (isStaleMarkError(e)) {
        setTypeId(null);
        onChanged();
      }
    } finally {
      invalidateReadCache(`/api/v1/players/${playerId}/marks`);
      setBusy(false);
    }
  }

  async function clear() {
    if (!clearTarget || clearBusy) return;
    setClearBusy(true);
    setError(null);
    invalidateReadCache(`/api/v1/players/${playerId}/marks`);
    try {
      await apiSend(`/api/v1/players/${playerId}/marks/${clearTarget.id}`, {
        method: 'DELETE',
        json: { clear_reason: clearReason.trim() || undefined },
      });
      setClearTarget(null);
      setClearReason('');
      onChanged();
    } catch (e) {
      setError(describeMarkError(e));
      if (isStaleMarkError(e)) {
        setClearTarget(null);
        onChanged();
      }
    } finally {
      invalidateReadCache(`/api/v1/players/${playerId}/marks`);
      setClearBusy(false);
    }
  }

  return (
    <section aria-label="Метки игрока" className="space-y-3">
      {failed ? (
        <InlineBanner
          tone="warn"
          title="Не удалось загрузить метки"
          description="Список ниже может быть неполным."
          action={
            <Button size="sm" onClick={onChanged}>
              Повторить
            </Button>
          }
        />
      ) : null}
      {activeMarks.length > 0 ? (
        <ul className="grid gap-2 sm:grid-cols-2">
          {activeMarks.map((mark) => (
            <MarkCard
              key={mark.id}
              mark={mark}
              canEdit={canEdit}
              busy={busy || clearBusy}
              onClear={() => {
                setClearReason('');
                setClearTarget(mark);
              }}
            />
          ))}
        </ul>
      ) : failed ? null : (
        <p className="text-xs text-ink-3">Активных меток нет.</p>
      )}

      {canEdit ? (
        <div className="space-y-2 rounded-ctl border border-line bg-raised/50 p-3">
          <p className="text-2xs font-medium uppercase tracking-[0.08em] text-ink-3">
            Поставить метку
          </p>
          {typesRead.error ? (
            <div className="flex flex-wrap items-center gap-2 text-2xs text-crit">
              <span role="alert">Не удалось загрузить типы меток.</span>
              <Button size="sm" onClick={() => void typesRead.refresh()}>
                Повторить
              </Button>
            </div>
          ) : options.length > 0 ? (
            <div className="flex flex-wrap gap-1.5">
              {options.map((t) => {
                const selected = typeId === t.id;
                return (
                  <button
                    key={t.id}
                    type="button"
                    aria-pressed={selected}
                    onClick={() => setTypeId(selected ? null : t.id)}
                    className={`inline-flex items-center gap-1 rounded-sm border px-2 py-1 text-xs transition ${
                      selected
                        ? 'border-accent bg-accent-dim font-medium text-ink'
                        : 'border-line bg-raised text-ink-2 hover:border-line-2 hover:text-ink'
                    }`}
                  >
                    <FlagIcon className="size-3 shrink-0" />
                    {t.label_ru}
                  </button>
                );
              })}
            </div>
          ) : (
            <p className="text-2xs text-ink-4">Все доступные метки уже поставлены.</p>
          )}
          <div className="flex flex-wrap items-center gap-2">
            <TextInput
              aria-label="Комментарий к метке"
              value={comment}
              onChange={(e) => setComment(e.target.value)}
              placeholder="Комментарий для других админов"
              size="sm"
              className="min-w-56 flex-1"
              maxLength={512}
            />
            <Button
              size="sm"
              variant="primary"
              onClick={() => void add()}
              disabled={!typeId || busy}
              loading={busy}
            >
              Поставить
            </Button>
          </div>
        </div>
      ) : null}

      {/* Журнал снятых меток: кто, когда и с какой причиной снял — каждое
          снятие также пишется в аудит API. */}
      {clearedMarks.length > 0 ? (
        <details className="space-y-1">
          <summary className="cursor-pointer select-none text-2xs font-medium uppercase tracking-[0.08em] text-ink-3">
            Снятые метки ({clearedMarks.length})
          </summary>
          <ul className="mt-1 space-y-1">
            {clearedMarks.map((mark) => (
              <li
                key={mark.id}
                className="rounded-ctl border border-line bg-raised/40 px-3 py-1.5 text-xs opacity-70"
              >
                <span className="font-medium text-ink-2 line-through">
                  {mark.mark_type.label_ru}
                </span>
                {mark.comment ? <span className="text-ink-3"> — {mark.comment}</span> : null}
                <span className="block text-2xs text-ink-4">
                  {mark.created_by_name ? `поставил ${mark.created_by_name} · ` : ''}
                  {formatDateTime(mark.created_at)}
                  {' → '}
                  {mark.cleared_by_name ? `снял ${mark.cleared_by_name} · ` : 'снята · '}
                  {formatDateTime(mark.cleared_at)}
                  {mark.clear_reason ? ` · «${mark.clear_reason}»` : ''}
                </span>
              </li>
            ))}
          </ul>
        </details>
      ) : null}

      {error ? (
        <p role="alert" className="text-2xs text-crit">
          {error}
        </p>
      ) : null}

      {/* Снятие метки с причиной: причина необязательна, но попадает в
          журнал метки и в аудит. */}
      <AlertDialog
        open={clearTarget !== null}
        onClose={() => setClearTarget(null)}
        title={`Снять метку «${clearTarget?.mark_type.label_ru ?? ''}»`}
        confirmLabel="Снять метку"
        tone="default"
        busy={clearBusy}
        onConfirm={clear}
        body={
          <div className="space-y-2">
            <p>
              Метка перестанет быть активной, но останется в журнале с автором и причиной снятия.
            </p>
            <TextInput
              id={reasonId}
              aria-label="Причина снятия"
              value={clearReason}
              onChange={(e) => setClearReason(e.target.value)}
              placeholder="Причина снятия (необязательно)"
              maxLength={512}
            />
          </div>
        }
      />
    </section>
  );
}
