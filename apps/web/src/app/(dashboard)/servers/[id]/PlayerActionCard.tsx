'use client';
import type { ReactNode } from 'react';
import { useCallback, useEffect, useId, useMemo, useState } from 'react';
import type { BulkModerationTarget } from '@/components/BulkModerationModal';
import { RoleIcon, RoleName } from '@/components/RoleIcon';
import {
  AlertDialog,
  BanIcon,
  BookIcon,
  Button,
  CalendarIcon,
  ChatIcon,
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
  WarningIcon,
} from '@/components/ui';
import { handleTablistKeyDown } from '@/components/ui/roving-tabs';
import { apiFetch, apiSend } from '@/lib/api';
import {
  CHART_AXIS,
  CHART_FRAME,
  CHART_GRID,
  CHART_HOVER,
  CHART_HOVER_OPACITY,
} from '@/lib/chart-tokens';
import { cachedApiGet, invalidateReadCache } from '@/lib/read-cache';
import { niceHourMax } from '../../all-players/[id]/presence-chart';
import {
  type ActiveBan,
  describeMarkError,
  describeUnbanError,
  fillPresenceDays,
  formatKd,
  isStaleMarkError,
  type ModerationActionRow,
  type PresenceDay,
  pickActiveBan,
} from './player-card-helpers';
import { ChatPanel, CombatPanel, HistoryPanel, JoinsPanel } from './player-card-panels';
import type { QuickRequest, quickAbilities } from './QuickModerationDialog';
import {
  formatTimeOnServer,
  kitIconSrc,
  kitLabel,
  type RosterPlayer,
  squadLabel,
  teamLabel,
} from './roster-format';
import { CrownGlyph } from './squad-crown';

const ACTION_BUTTON = 'h-11 justify-start gap-2.5 px-3 text-sm';

/** Метка (маркер) игрока из `GET /api/v1/players/:id/marks?include_cleared=true`. */
interface PlayerMark {
  id: string;
  comment: string | null;
  mark_type: { id: number; slug: string; label_ru: string; severity: number };
  created_by_name: string | null;
  created_at: string;
  active: boolean;
  cleared_by_name: string | null;
  cleared_at: string | null;
  clear_reason: string | null;
}

/** Тип метки из `GET /api/v1/mark-types`. */
interface MarkType {
  id: number;
  slug: string;
  label_ru: string;
  icon: string;
  severity: number;
  is_active: boolean;
}

/** Боевая сводка из `GET /api/v1/players/:id/dossier` (`skill`-секция). */
interface DossierSkill {
  kills: number;
  deaths: number;
  teamkills: number;
  revives: number;
  kd: number | null;
  matches: number;
}

/** Профиль из `GET /api/v1/players/:id` — поля нужные шапке карточки. */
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

interface CardExtras {
  marks: PlayerMark[];
  /** Метки не загрузились: пустой список в таком случае читался бы как «меток нет». */
  marksFailed: boolean;
  skill: DossierSkill | null;
  profile: ProfilePlayer | null;
  clanTag: string | null;
  location: string | null;
  discord: DiscordState | null;
  primetime: string | null;
  presence: PresenceDay[];
  liveSince: string | null;
  activeBan: ActiveBan | null;
  /** Журнал банов не загрузился: «Разбанить» и плашка бана недостоверны. */
  activeBanFailed: boolean;
}

const EMPTY_EXTRAS: CardExtras = {
  marks: [],
  marksFailed: false,
  skill: null,
  profile: null,
  clanTag: null,
  location: null,
  discord: null,
  primetime: null,
  presence: [],
  liveSince: null,
  activeBan: null,
  activeBanFailed: false,
};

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

/**
 * Классы вторичной кнопки `md` из дизайн-системы — для «голого» `<a>`.
 * `ButtonLink` (next/link) внутри нативного `<dialog>` не переходит по клику,
 * поэтому «Профиль» — обычная ссылка с полной навигацией.
 */
const PROFILE_LINK_CLASS =
  'inline-flex h-8 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-ctl border border-line-2 bg-transparent px-3 text-xs font-medium text-ink no-underline transition-colors duration-150 hover:bg-raised';

/** Тон бордера метки по severity: 3+ — крит, 2 — warn, ниже — нейтральный акцент. */
function markToneClass(severity: number): string {
  if (severity >= 3) return 'border-l-crit text-crit-ink';
  if (severity === 2) return 'border-l-warn text-warn-ink';
  return 'border-l-accent text-ink';
}

const PRESENCE_DEFAULT_RANGE: PresenceRange = '30';
const presenceDailyPath = (playerId: string, range: PresenceRange) =>
  `/api/v1/players/${playerId}/presence/daily?range=${range}`;
/** Один путь для карточки и префетча — иначе прогретый ответ не попадёт в кэш. */
const activeBansPath = (playerId: string) =>
  `/api/v1/players/${playerId}/moderation-actions?active_bans=true&limit=50`;

/** Пауза после последнего наведения, чтобы пролёт курсора по ростеру не стрелял запросами. */
const PREFETCH_DEBOUNCE_MS = 150;
/** Сколько не повторять префетч пути, который уже упал (нет права, сбой API). */
const PREFETCH_RETRY_AFTER_MS = 60_000;

const prefetchFailedAt = new Map<string, number>();
let prefetchTimer: ReturnType<typeof setTimeout> | null = null;

function prefetchSections(playerId: string, permissions: readonly string[]): void {
  const paths: string[] = [];
  if (permissions.includes('player:view')) {
    paths.push(
      `/api/v1/players/${playerId}/dossier`,
      `/api/v1/players/${playerId}`,
      `/api/v1/players/${playerId}/discord`,
      `/api/v1/players/${playerId}/primetime`,
      activeBansPath(playerId),
      `/api/v1/players/${playerId}/moderation-actions?limit=50`,
      `/api/v1/players/${playerId}/marks?include_cleared=true`,
      presenceDailyPath(playerId, PRESENCE_DEFAULT_RANGE),
      `/api/v1/players/${playerId}/presence`,
    );
  }
  if (permissions.includes('events:view')) {
    paths.push(`/api/v1/chat/messages?playerId=${playerId}&limit=50`);
  }
  // Боевые вкладки не прогреваем: это три запроса на каждое наведение, а
  // открываются они реже остальных; карточка грузит их сама при открытии.
  const now = Date.now();
  for (const path of paths) {
    const failedAt = prefetchFailedAt.get(path);
    if (failedAt !== undefined && now - failedAt < PREFETCH_RETRY_AFTER_MS) continue;
    // Префетч не ждёт ответа: ошибку покажет сама секция при открытии, а здесь
    // её лишь запоминаем, чтобы не бить в тот же путь на каждом наведении.
    cachedApiGet(path).catch(() => prefetchFailedAt.set(path, Date.now()));
  }
}

/**
 * Прогревает чтения карточки через общий кэш: ростер вызывает это по наведению
 * на имя игрока, и к моменту клика ответы уже лежат в `cachedApiGet` — карточка
 * открывается мгновенно вместо «пары секунд на спиннере».
 *
 * Запрашиваются только разделы, на которые у пользователя есть право
 * (`player:view` — досье, журнал, метки, активность; `events:view` — чат), иначе
 * каждое наведение давало бы десяток заведомых 403. Вызовы схлопываются
 * (debounce {@link PREFETCH_DEBOUNCE_MS} мс: прогревается игрок, на котором
 * курсор задержался), а упавший путь не повторяется
 * {@link PREFETCH_RETRY_AFTER_MS} мс.
 *
 * @param playerId Игрок, над именем которого навели курсор.
 * @param permissions Панельные права из `GET /api/v1/me`.
 */
export function prefetchPlayerCard(playerId: string, permissions: readonly string[]): void {
  if (prefetchTimer !== null) clearTimeout(prefetchTimer);
  prefetchTimer = setTimeout(() => {
    prefetchTimer = null;
    prefetchSections(playerId, permissions);
  }, PREFETCH_DEBOUNCE_MS);
}

/**
 * Карточка игрока по клику в живом составе: крупные действия с подписями
 * вместо ряда голых значков, метки, боевая сводка и последние наказания с
 * автором — всё то, ради чего раньше приходилось уходить в досье. Сама
 * карточка не выполняет действий: предупреждение/кик/бан передаёт выше в
 * `QuickModerationDialog`, сообщение — в `DirectMessageModal`, чтобы вся
 * модерация шла по одному проверенному пути.
 *
 * Досье, метки и журнал догружаются лениво при открытии и по-отдельности:
 * каждая секция, не сумевшая загрузиться (нет `player:view`, игрок не
 * сопоставлен), просто не показывается — карточка остаётся рабочей. Боевые
 * вкладки без флага роли `combat_view` не показываются и не запрашиваются.
 */
export function PlayerActionCard({
  player,
  serverId,
  canChat,
  abilities,
  panelPermissions = [],
  canViewCombat = false,
  onClose,
  onQuickAction,
  onMessage,
}: {
  /** `null`, пока карточка закрыта. */
  player: RosterPlayer | null;
  /** Сервер, с ростера которого открыта карточка, — для приоритета бана этого сервера. */
  serverId: string;
  canChat: boolean;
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
}) {
  const [extras, setExtras] = useState<CardExtras>(EMPTY_EXTRAS);
  // По клику на ник оператор ждёт сразу историю наказаний — она и открыта.
  const [tab, setTab] = useState<CardTab>('history');
  const [presenceRange, setPresenceRange] = useState<PresenceRange>(PRESENCE_DEFAULT_RANGE);
  const [presenceFailed, setPresenceFailed] = useState(false);
  const [presenceReload, setPresenceReload] = useState(0);
  // Вкладка «История» перечитывается, когда разбан поменял журнал под открытой карточкой.
  const [historyVersion, setHistoryVersion] = useState(0);
  const [unbanOpen, setUnbanOpen] = useState(false);
  const [unbanReason, setUnbanReason] = useState('');
  const [unbanBusy, setUnbanBusy] = useState(false);
  const [unbanError, setUnbanError] = useState<string | null>(null);
  const tabsId = useId();
  const playerId = player?.player_id ?? null;
  const canFlags = panelPermissions.includes('player:set_flags');
  const canViewEvents = panelPermissions.includes('events:view');
  const canUnban = panelPermissions.includes('mod:unban');

  const loadMarks = useCallback(async (id: string, signal?: { cancelled: () => boolean }) => {
    try {
      const body = await cachedApiGet<{ items?: PlayerMark[] }>(
        `/api/v1/players/${id}/marks?include_cleared=true`,
      );
      if (signal?.cancelled()) return;
      setExtras((current) => ({
        ...current,
        marks: Array.isArray(body.items) ? body.items : [],
        marksFailed: false,
      }));
    } catch {
      // Карточка остаётся рабочей, но вкладка «Метки» обязана сказать, что список
      // не загрузился, а не показать «меток нет».
      if (!signal?.cancelled()) setExtras((current) => ({ ...current, marksFailed: true }));
    }
  }, []);

  // Свежий активный бан — «Разбанить» и плашка показываются, только когда он реально есть.
  const loadActiveBan = useCallback(
    async (id: string, signal?: { cancelled: () => boolean }) => {
      try {
        const body = await cachedApiGet<{ actions?: ModerationActionRow[] }>(activeBansPath(id));
        if (signal?.cancelled()) return;
        setExtras((current) => ({
          ...current,
          activeBan: pickActiveBan(body.actions, serverId),
          activeBanFailed: false,
        }));
      } catch {
        if (!signal?.cancelled()) setExtras((current) => ({ ...current, activeBanFailed: true }));
      }
    },
    [serverId],
  );

  useEffect(() => {
    setTab('history');
    if (!playerId) {
      setExtras(EMPTY_EXTRAS);
      return;
    }
    let cancelled = false;
    const safe = async <T,>(path: string, pick: (body: T) => Partial<CardExtras>) => {
      try {
        const body = await cachedApiGet<T>(path);
        if (!cancelled) setExtras((current) => ({ ...current, ...pick(body) }));
      } catch {
        // Секция остаётся пустой — карточка без неё всё ещё полезна.
      }
    };
    setExtras(EMPTY_EXTRAS);
    void safe<{ skill?: DossierSkill }>(`/api/v1/players/${playerId}/dossier`, (body) => ({
      skill: body.skill ?? null,
    }));
    void safe<{
      player?: ProfilePlayer;
      clan?: { name: string; tags: string[] } | null;
      locations?: Array<{ country_code: string; country_name: string | null }>;
    }>(`/api/v1/players/${playerId}`, (body) => ({
      profile: body.player ?? null,
      clanTag: body.clan ? (body.clan.tags[0] ?? body.clan.name) : null,
      location: body.locations?.[0]
        ? [body.locations[0].country_name ?? body.locations[0].country_code]
            .filter(Boolean)
            .join('')
        : null,
    }));
    void safe<DiscordState>(`/api/v1/players/${playerId}/discord`, (body) => ({
      discord: { linked: body.linked, discord_username: body.discord_username },
    }));
    void safe<{ primetime?: { label: string } | null }>(
      `/api/v1/players/${playerId}/primetime`,
      (body) => ({ primetime: body.primetime?.label ?? null }),
    );
    void loadActiveBan(playerId, { cancelled: () => cancelled });
    void loadMarks(playerId, { cancelled: () => cancelled });
    return () => {
      cancelled = true;
    };
  }, [playerId, loadMarks, loadActiveBan]);

  // График активности грузится отдельным запросом на каждый диапазон:
  // переключатель 30/90/365 не должен перетягивать остальные секции.
  useEffect(() => {
    if (!playerId) return;
    // `presenceReload` — «Повторить» после сбоя: сама перезагрузка идёт через deps.
    void presenceReload;
    let cancelled = false;
    setPresenceFailed(false);
    void (async () => {
      try {
        const body = await cachedApiGet<{
          series?: PresenceDay[];
          live?: { online: boolean; since: string | null };
        }>(presenceDailyPath(playerId, presenceRange));
        if (cancelled) return;
        setExtras((current) => ({
          ...current,
          presence: Array.isArray(body.series) ? body.series : [],
          liveSince: body.live?.online ? (body.live.since ?? null) : null,
        }));
      } catch {
        // Пустой график читался бы как «не играл» — показываем ошибку с повтором.
        if (!cancelled) setPresenceFailed(true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [playerId, presenceRange, presenceReload]);

  if (!player) return null;

  const target: BulkModerationTarget | null = player.player_id
    ? { playerId: player.player_id, name: player.name }
    : null;
  const kit = kitLabel(player.role);
  const where =
    player.team_id != null
      ? `Команда ${teamLabel(player.team_id)}${player.squad_id != null ? ` · Отряд ${squadLabel(player.squad_id)}` : ' · без отряда'}`
      : 'Без команды';
  const {
    marks,
    skill,
    profile,
    clanTag,
    location,
    discord,
    primetime,
    presence,
    liveSince,
    activeBan,
    activeBanFailed,
  } = extras;
  const activeMarks = marks.filter((m) => m.active);
  const showUnban = canUnban && activeBan !== null;
  const canBanNick = panelPermissions.includes('mod:ban_temp');
  const hasActions =
    target !== null && (abilities.warn || abilities.kick || abilities.ban || canChat || showUnban);
  // Без сопоставленного профиля вкладки с данными досье бессмысленны.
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
    setUnbanBusy(true);
    setUnbanError(null);
    // Чтение, стартовавшее посреди разбана, закэшировало бы состояние «до»
    // на 30 с, поэтому кэш игрока сбрасывается и до запроса, и после него.
    invalidateReadCache(`/api/v1/players/${playerId}`);
    try {
      await apiSend(`/api/v1/moderation-actions/${activeBan.id}/revert`, {
        method: 'POST',
        json: { reason: trimmed },
      });
      setUnbanOpen(false);
      setUnbanReason('');
    } catch (unbanErr) {
      setUnbanError(describeUnbanError(unbanErr));
    } finally {
      // Журнал мог измениться и при отказе (бан уже сняли в другом окне), а у
      // игрока может остаться второй действующий бан — берём состояние с сервера.
      invalidateReadCache(`/api/v1/players/${playerId}`);
      setHistoryVersion((version) => version + 1);
      if (playerId) void loadActiveBan(playerId);
      setUnbanBusy(false);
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
    // Выдвижная панель справа: недельный график и история наказаний под рукой,
    // а состав сервера остаётся виден слева за подложкой.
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
              // Аватар из Steam CDN: домен уже разрешён в next.config, но
              // img здесь проще, чем возня с sizes для 64px.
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
              <a href={`/all-players/${player.player_id}`} className={PROFILE_LINK_CLASS}>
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
            {showUnban ? (
              <Button
                variant="success"
                fullWidth
                className={ACTION_BUTTON}
                onClick={() => setUnbanOpen(true)}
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
        {activeBanFailed ? (
          <InlineBanner
            tone="warn"
            title="Не удалось проверить действующие баны"
            description="Отсутствие плашки бана ниже ничего не значит."
            action={
              playerId ? (
                <Button size="sm" onClick={() => void loadActiveBan(playerId)}>
                  Повторить
                </Button>
              ) : undefined
            }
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
            failed={presenceFailed}
            onRetry={() => setPresenceReload((version) => version + 1)}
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
              <div
                role="tabpanel"
                id={`${tabsId}-panel-marks`}
                aria-labelledby={`${tabsId}-tab-marks`}
                hidden={tab !== 'marks'}
              >
                <MarksPanel
                  playerId={playerId}
                  marks={marks}
                  failed={extras.marksFailed}
                  canEdit={canFlags}
                  onChanged={() => {
                    // Метки изменены действием — свежий ответ не должен
                    // прийти из кэша, который грел hover-префетч.
                    invalidateReadCache(`/api/v1/players/${playerId}/marks`);
                    void loadMarks(playerId);
                  }}
                />
              </div>
              {canViewEvents ? (
                <div
                  role="tabpanel"
                  id={`${tabsId}-panel-chat`}
                  aria-labelledby={`${tabsId}-tab-chat`}
                  hidden={tab !== 'chat'}
                >
                  <ChatPanel playerId={playerId} />
                </div>
              ) : null}
              {canViewCombat ? (
                <>
                  <div
                    role="tabpanel"
                    id={`${tabsId}-panel-frags`}
                    aria-labelledby={`${tabsId}-tab-frags`}
                    hidden={tab !== 'frags'}
                  >
                    <CombatPanel playerId={playerId} kind="frags" />
                  </div>
                  <div
                    role="tabpanel"
                    id={`${tabsId}-panel-deaths`}
                    aria-labelledby={`${tabsId}-tab-deaths`}
                    hidden={tab !== 'deaths'}
                  >
                    <CombatPanel playerId={playerId} kind="deaths" />
                  </div>
                  <div
                    role="tabpanel"
                    id={`${tabsId}-panel-teamkills`}
                    aria-labelledby={`${tabsId}-tab-teamkills`}
                    hidden={tab !== 'teamkills'}
                  >
                    <CombatPanel playerId={playerId} kind="teamkills" />
                  </div>
                </>
              ) : null}
              <div
                role="tabpanel"
                id={`${tabsId}-panel-joins`}
                aria-labelledby={`${tabsId}-tab-joins`}
                hidden={tab !== 'joins'}
              >
                <JoinsPanel playerId={playerId} />
              </div>
              <div
                role="tabpanel"
                id={`${tabsId}-panel-history`}
                aria-labelledby={`${tabsId}-tab-history`}
                hidden={tab !== 'history'}
              >
                <HistoryPanel playerId={playerId} reloadToken={historyVersion} />
              </div>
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
        cancelLabel="Отмена"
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
          </div>
        }
      />
    </Modal>
  );
}

/** Маленькая плашка «значение + подпись» для блока онлайна. */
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
 * Геометрия графика активности: фиксированный viewBox сохраняет пропорции
 * при любом масштабе (в отличие от `preserveAspectRatio="none"`, который
 * сплющивал подписи оси), а левая колонка вмещает часовые метки сетки.
 */
const CHART_W = 720;
const CHART_H = 200;
const CHART_PAD = { top: 10, right: 8, bottom: 20, left: 36 };
const CHART_INNER_W = CHART_W - CHART_PAD.left - CHART_PAD.right;
const CHART_INNER_H = CHART_H - CHART_PAD.top - CHART_PAD.bottom;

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
  /** Серия не загрузилась. */
  failed: boolean;
  onRetry: () => void;
  onRangeChange: (value: string) => void;
}) {
  const dayCount = Number(range);
  const [hovered, setHovered] = useState<number | null>(null);
  const shown = useMemo(() => fillPresenceDays(series, dayCount), [series, dayCount]);

  const maxSec = Math.max(1, ...shown.map((d) => d.online_seconds + d.boost_seconds));
  const hourMax = niceHourMax(maxSec);
  const yMaxSec = hourMax * 3600;
  // Не более пяти линий сетки: при максимуме до 5ч шаг 1ч, дальше — кратный.
  const hourStep = Math.max(1, Math.ceil(hourMax / 5));
  const hourTicks: number[] = [];
  for (let h = 0; h <= hourMax; h += hourStep) hourTicks.push(h);

  const slot = CHART_INNER_W / shown.length;
  const barWidth = Math.max(0.8, slot * 0.72);
  const labelStep = Math.max(1, Math.ceil(shown.length / 6));
  const active = hovered !== null ? shown[hovered] : null;

  const pickBar = (event: React.PointerEvent<SVGSVGElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    if (rect.width === 0) return;
    const viewBoxX = ((event.clientX - rect.left) / rect.width) * CHART_W;
    const plotX = viewBoxX - CHART_PAD.left;
    if (plotX < 0 || plotX > CHART_INNER_W) {
      setHovered(null);
      return;
    }
    setHovered(Math.min(shown.length - 1, Math.max(0, Math.floor(plotX / slot))));
  };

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
        <>
          {/* Ридаут наведённого столбца: высота зарезервирована, чтобы раскладка
          не прыгала между «нет ховера» и выбранным днём. */}
          <div className="mb-1 h-4 text-xs">
            {active ? (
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
              <span className="text-ink-3">Наведите на столбец — покажу точные часы</span>
            )}
          </div>
          <svg
            viewBox={`0 0 ${CHART_W} ${CHART_H}`}
            className="w-full touch-none"
            role="img"
            aria-label={`График ежедневной активности за ${dayCount} дней`}
            onPointerMove={pickBar}
            onPointerDown={pickBar}
            onPointerLeave={() => setHovered(null)}
          >
            {hourTicks.map((hours) => {
              const y = CHART_PAD.top + CHART_INNER_H - (hours / hourMax) * CHART_INNER_H;
              return (
                <g key={hours}>
                  <line
                    x1={CHART_PAD.left}
                    y1={y}
                    x2={CHART_PAD.left + CHART_INNER_W}
                    y2={y}
                    stroke={CHART_GRID}
                    strokeWidth="0.5"
                  />
                  <text
                    x={CHART_PAD.left - 4}
                    y={y + 3}
                    textAnchor="end"
                    fontSize="9"
                    fill={CHART_AXIS}
                  >
                    {hours}ч
                  </text>
                </g>
              );
            })}

            {hovered !== null ? (
              <rect
                x={CHART_PAD.left + hovered * slot}
                y={CHART_PAD.top}
                width={slot}
                height={CHART_INNER_H}
                fill={CHART_HOVER}
                opacity={CHART_HOVER_OPACITY}
                pointerEvents="none"
              />
            ) : null}

            {shown.map((d, i) => {
              const total = d.online_seconds + d.boost_seconds;
              if (total <= 0) return null;
              const x = CHART_PAD.left + i * slot + (slot - barWidth) / 2;
              const onlineH = (d.online_seconds / yMaxSec) * CHART_INNER_H;
              const boostH = (d.boost_seconds / yMaxSec) * CHART_INNER_H;
              return (
                <g key={d.day}>
                  <title>
                    {d.day}: онлайн {formatPlayedHours(d.online_seconds)}
                    {d.boost_seconds > 0 ? `, буст ${formatPlayedHours(d.boost_seconds)}` : ''}
                  </title>
                  <rect
                    x={x}
                    y={CHART_PAD.top + CHART_INNER_H - onlineH}
                    width={barWidth}
                    height={Math.max(0.4, onlineH)}
                    className="fill-accent/80"
                    opacity={i === hovered ? 1 : 0.82}
                    pointerEvents="none"
                  />
                  {boostH > 0 ? (
                    <rect
                      x={x}
                      y={CHART_PAD.top + CHART_INNER_H - onlineH - boostH}
                      width={barWidth}
                      height={Math.max(0.4, boostH)}
                      className="fill-good/80"
                      opacity={i === hovered ? 1 : 0.82}
                      pointerEvents="none"
                    />
                  ) : null}
                </g>
              );
            })}

            <line
              x1={CHART_PAD.left}
              y1={CHART_PAD.top + CHART_INNER_H}
              x2={CHART_PAD.left + CHART_INNER_W}
              y2={CHART_PAD.top + CHART_INNER_H}
              stroke={CHART_FRAME}
              strokeWidth="1"
            />

            {shown.map((d, i) =>
              i % labelStep === 0 ? (
                <text
                  key={`lbl-${d.day}`}
                  x={CHART_PAD.left + i * slot + slot / 2}
                  y={CHART_H - 5}
                  textAnchor="middle"
                  fontSize="9"
                  fill={CHART_AXIS}
                >
                  {d.day.slice(5)}
                </text>
              ) : null,
            )}
          </svg>
        </>
      )}
    </figure>
  );
}

/** Серая корона рядом с подписью «командир отряда» в шапке карточки. */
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
  /** Список меток не загрузился — вместо «Активных меток нет» показывается ошибка. */
  failed: boolean;
  canEdit: boolean;
  onChanged: () => void;
}) {
  const [types, setTypes] = useState<MarkType[]>([]);
  const [typesFailed, setTypesFailed] = useState(false);
  const [typesReload, setTypesReload] = useState(0);
  const [typeId, setTypeId] = useState<number | null>(null);
  const [comment, setComment] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [clearTarget, setClearTarget] = useState<PlayerMark | null>(null);
  const [clearReason, setClearReason] = useState('');
  const [clearBusy, setClearBusy] = useState(false);
  const reasonId = useId();

  useEffect(() => {
    if (!canEdit) return;
    // `typesReload` — «Повторить» после сбоя: перезагрузка идёт через deps.
    void typesReload;
    let cancelled = false;
    setTypesFailed(false);
    apiFetch<MarkType[]>('/api/v1/mark-types')
      .then((rows) => {
        if (!cancelled) setTypes(Array.isArray(rows) ? rows.filter((t) => t.is_active) : []);
      })
      .catch(() => {
        if (!cancelled) setTypesFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [canEdit, typesReload]);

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
      // Метку уже поставили в другом окне — на экране устаревший список.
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
          {typesFailed ? (
            <div className="flex flex-wrap items-center gap-2 text-2xs text-crit">
              <span role="alert">Не удалось загрузить типы меток.</span>
              <Button size="sm" onClick={() => setTypesReload((version) => version + 1)}>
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
        cancelLabel="Отмена"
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
