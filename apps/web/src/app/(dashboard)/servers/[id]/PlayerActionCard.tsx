'use client';
import type { ReactNode } from 'react';
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { BanLengthField } from '@/components/BanLengthField';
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
  CopyIcon,
  CrosshairIcon,
  FlagIcon,
  InlineBanner,
  LogoutIcon,
  Modal,
  SegmentedControl,
  SkullIcon,
  SwapIcon,
  SwordsIcon,
  Textarea,
  TextInput,
  UserIcon,
  WarningIcon,
} from '@/components/ui';
import { apiFetch, apiResult, apiSend } from '@/lib/api';
import {
  CHART_AXIS,
  CHART_FRAME,
  CHART_GRID,
  CHART_HOVER,
  CHART_HOVER_OPACITY,
} from '@/lib/chart-tokens';
import { cachedApiGet, invalidateReadCache } from '@/lib/read-cache';
import { niceHourMax } from '../../all-players/[id]/presence-chart';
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

const ACTION_BUTTON = 'h-12 justify-start gap-2.5 px-3.5 text-[15px]';

/** Цвет только у значка кнопки и только у предупреждающих действий: сама кнопка остаётся спокойной. */
const ICON_WARN = 'size-4 shrink-0 text-warn-ink';
const ICON_KICK = 'size-4 shrink-0 text-crit-ink';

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

interface PresenceDay {
  day: string;
  online_seconds: number;
  boost_seconds: number;
}

interface DiscordState {
  linked: boolean;
  discord_username: string | null;
}

/** Активный (не отменённый) бан из журнала — цель кнопки «Разбанить». */
interface ActiveBan {
  id: string;
  action_type: string;
  reason: string | null;
  server_name: string | null;
}

interface CardExtras {
  marks: PlayerMark[];
  skill: DossierSkill | null;
  profile: ProfilePlayer | null;
  clanTag: string | null;
  location: string | null;
  discord: DiscordState | null;
  primetime: string | null;
  presence: PresenceDay[];
  liveSince: string | null;
  activeBan: ActiveBan | null;
}

const EMPTY_EXTRAS: CardExtras = {
  marks: [],
  skill: null,
  profile: null,
  clanTag: null,
  location: null,
  discord: null,
  primetime: null,
  presence: [],
  liveSince: null,
  activeBan: null,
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

/** Диапазоны графика активности; «год» — 365 дней. */
const PRESENCE_RANGES = [
  { value: '7', label: '7д' },
  { value: '30', label: '30д' },
  { value: '90', label: '90д' },
  { value: '365', label: 'Год' },
] as const;
type PresenceRange = (typeof PRESENCE_RANGES)[number]['value'];

/** Метрика графика: «всего» — онлайн+буст стеком, остальные — один ряд баров. */
const PRESENCE_METRICS = [
  { value: 'total', label: 'Всего' },
  { value: 'online', label: 'Онлайн' },
  { value: 'boost', label: 'Буст' },
] as const;
type PresenceMetric = (typeof PRESENCE_METRICS)[number]['value'];

/** Порядок баров: по дате или по убыванию выбранной метрики. */
const PRESENCE_SORTS = [
  { value: 'date', label: 'По дате' },
  { value: 'value', label: 'По значению' },
] as const;
type PresenceSort = (typeof PRESENCE_SORTS)[number]['value'];

/** Секунды выбранной метрики у дня — для шкалы, баров и сортировки. */
function presenceMetricSeconds(day: PresenceDay, metric: PresenceMetric): number {
  if (metric === 'online') return day.online_seconds;
  if (metric === 'boost') return day.boost_seconds;
  return day.online_seconds + day.boost_seconds;
}

/**
 * Классы вторичной кнопки `md` из дизайн-системы — для «голого» `<a>`.
 * `ButtonLink` (next/link) внутри нативного `<dialog>` не переходит по клику,
 * поэтому «Профиль» — обычная ссылка с полной навигацией.
 */
const PROFILE_LINK_CLASS =
  'inline-flex h-9 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-ctl border border-line-2 bg-transparent px-3.5 text-sm font-medium text-ink no-underline transition-colors duration-150 hover:bg-raised';

/** Типы действий, считающихся баном, — для поиска активного бана в журнале. */
const BAN_ACTION_TYPES = new Set(['ban', 'name_ban', 'ip_ban']);

/** Коды ошибок `POST /api/v1/ban-extensions` → подпись в диалоге заявки. */
const EXTEND_ERROR_TEXT: Record<string, string> = {
  moderation_action_not_found: 'Запись о бане не найдена — обновите карточку.',
  action_not_extendable: 'Продлить можно только обычный бан.',
  action_reverted: 'Этот бан уже снят.',
  request_already_pending: 'Заявка на продление этого бана уже ждёт решения.',
  forbidden: 'Недостаточно прав на запрос продления.',
};

/** Тон бордера метки по severity: 3+ — крит, 2 — warn, ниже — нейтральный акцент. */
function markToneClass(severity: number): string {
  if (severity >= 3) return 'border-l-crit text-crit-ink';
  if (severity === 2) return 'border-l-warn text-warn-ink';
  return 'border-l-accent text-ink';
}

/**
 * Прогревает все чтения карточки (секции + вкладки) через общий кэш:
 * ростер вызывает это по наведению на имя игрока, и к моменту клика
 * ответы уже лежат в `cachedApiGet` — карточка и вкладки открываются
 * мгновенно вместо «пары секунд на спиннере». Дубликаты схлопываются
 * дедупликацией кэша, промахи прав/сети безопасно игнорируются.
 */
export function prefetchPlayerCard(playerId: string): void {
  const paths = [
    `/api/v1/players/${playerId}/dossier`,
    `/api/v1/players/${playerId}`,
    `/api/v1/players/${playerId}/discord`,
    `/api/v1/players/${playerId}/primetime`,
    `/api/v1/players/${playerId}/moderation-actions?limit=50`,
    `/api/v1/players/${playerId}/marks?include_cleared=true`,
    // Прогрев кэша идёт под диапазон по умолчанию (неделя): остальные
    // диапазоны карточка догружает при переключении.
    `/api/v1/players/${playerId}/presence/daily?range=7`,
    `/api/v1/players/${playerId}/presence`,
    `/api/v1/chat/messages?playerId=${playerId}&limit=50`,
    `/api/v1/combat-events?attackerPlayerId=${playerId}&type=death&excludeTeamkills=true&limit=50`,
    `/api/v1/combat-events?victimPlayerId=${playerId}&type=death&limit=50`,
    `/api/v1/combat-events?attackerPlayerId=${playerId}&type=death&teamkillsOnly=true&limit=50`,
  ];
  for (const path of paths) {
    // Префетч не ждёт ответа: ошибку (нет права, сети) покажет сама секция
    // при открытии — здесь она лишь не должна ложиться в кэш.
    void cachedApiGet(path).catch(() => undefined);
  }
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
 * каждая секция, не сумевшая загрузиться (нет `player:view`/`combat:view`,
 * игрок не сопоставлен), просто не показывается — карточка остаётся рабочей.
 */
async function writeClipboard(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // Без clipboard API (http-контекст) — fallback через временную
    // textarea: панель работает по https, но запасной путь почти бесплатен.
    const area = document.createElement('textarea');
    area.value = text;
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    try {
      return document.execCommand('copy');
    } finally {
      area.remove();
    }
  }
}

/**
 * Кликабельное значение в блоке «Идентификация»: нажатие кладёт `text`
 * в буфер и на полторы секунды подменяет значение на «Скопировано» —
 * так видно и что скопировалось, и что значение вообще кликабельно
 * (рядом висит приглушённая иконка копирования).
 */
function CopyIdent({
  text,
  children,
  title = 'Нажмите, чтобы скопировать',
}: {
  text: string;
  children: ReactNode;
  title?: string;
}) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      title={copied ? 'Скопировано' : title}
      onClick={() => {
        void writeClipboard(text).then((ok) => {
          if (!ok) return;
          setCopied(true);
          window.setTimeout(() => setCopied(false), 1500);
        });
      }}
      className={`inline-flex min-w-0 items-center gap-1 truncate text-left transition-colors ${
        copied ? 'text-good' : 'hover:text-ink'
      }`}
    >
      <span className="truncate">{copied ? 'Скопировано' : children}</span>
      <CopyIcon className="size-3 shrink-0 text-ink-4" />
    </button>
  );
}

/**
 * Выпадашка у ника в шапке карточки: копирование ника и готовой
 * команды `AdminTeleportToPlayer <steam>` — RCON-телепорта
 * игрока к игроку в Squad нет, эта команда двигает админ-камеру,
 * поэтому она просто кладётся в буфер и вставляется в игровую консоль.
 *
 * Меню рисуется порталом в body (как `SquadMenu`): карточка живёт в
 * модалке, и абсолютная выпадашка резалась бы по её кромке.
 */
function PlayerNameMenu({ name, steamId }: { name: string; steamId: string | null }) {
  const [open, setOpen] = useState(false);
  // Какой пункт только что ушёл в буфер — меню остаётся открытым и
  // показывает «Скопировано» на месте нажатого, а не исчезает молча.
  const [copied, setCopied] = useState<string | null>(null);
  const rootRef = useRef<HTMLSpanElement>(null);
  const menuRef = useRef<HTMLSpanElement>(null);
  const [anchor, setAnchor] = useState<{ top: number; left: number } | null>(null);
  // Хост портала — ближайший <dialog>, если мы внутри модалки. Диалог
  // живёт в top layer браузера, и слой выше него — только его же
  // содержимое: меню, запорталенное в body, рисуется ПОД окном и
  // выглядит как «кликнули — ничего не выскочило».
  const [portalHost, setPortalHost] = useState<HTMLElement | null>(null);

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

  // Меню намеренно короткое — два действия: ник и команда телепорта.
  // Идентификаторы копируются из блока «Идентификация» ниже по карточке.
  const items = [
    { key: 'name', label: 'Скопировать ник', text: name },
    {
      key: 'tp',
      label: 'Телепорт к игроку',
      hint: 'команда копируется в буфер',
      text: steamId ? `AdminTeleportToPlayer ${steamId}` : `AdminTeleportToPlayer "${name}"`,
      teleport: true,
    },
  ];

  async function copy(key: string, text: string) {
    if (!(await writeClipboard(text))) return;
    setCopied(key);
    window.setTimeout(() => setCopied((current) => (current === key ? null : current)), 1500);
  }

  return (
    <span ref={rootRef} className="inline-flex min-w-0">
      <button
        type="button"
        className="inline-flex min-w-0 items-center gap-1.5 truncate text-left transition-colors hover:brightness-125"
        title="Действия с игроком"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => {
          const rect = rootRef.current?.getBoundingClientRect();
          if (rect) setAnchor({ top: rect.bottom + 4, left: rect.left });
          setPortalHost(rootRef.current?.closest('dialog') ?? document.body);
          setOpen((v) => !v);
        }}
      >
        <span className="truncate">{name}</span>
        {/* Стрелка — отдельная плашка с рамкой: голый шеврон на фоне текста
            выглядел как опечатка, а не как кликабельное меню. */}
        <span
          className={`grid size-5 shrink-0 place-items-center rounded-sm border transition-colors ${
            open
              ? 'border-accent bg-accent-dim text-accent-ink'
              : 'border-line-2 bg-raised text-ink-2'
          }`}
        >
          <ChevronDownIcon
            className={`size-3.5 transition-transform ${open ? 'rotate-180' : ''}`}
          />
        </span>
      </button>
      {open && anchor && portalHost
        ? createPortal(
            <span
              ref={menuRef}
              role="menu"
              aria-label={`Действия с ником: ${name}`}
              className="fixed z-[70] block w-64 rounded-card border border-line-2 bg-surface p-1 shadow-lg"
              style={{ top: anchor.top, left: anchor.left }}
            >
              {items.map((item) => (
                <button
                  key={item.key}
                  type="button"
                  role="menuitem"
                  className="flex w-full items-center gap-2 rounded-sm px-2.5 py-1.5 text-left text-sm text-ink-2 transition-colors hover:bg-raised"
                  onClick={() => void copy(item.key, item.text)}
                >
                  {item.teleport ? (
                    <CrosshairIcon className="size-3.5 shrink-0 text-ink-3" />
                  ) : (
                    <CopyIcon className="size-3.5 shrink-0 text-ink-3" />
                  )}
                  <span className="min-w-0 flex-1">
                    <span className="block truncate">
                      {copied === item.key ? 'Скопировано' : item.label}
                    </span>
                    {item.hint && copied !== item.key ? (
                      <span className="block truncate text-2xs text-ink-4">{item.hint}</span>
                    ) : null}
                  </span>
                </button>
              ))}
            </span>,
            portalHost,
          )
        : null}
    </span>
  );
}

export function PlayerActionCard({
  player,
  serverId,
  canChat,
  canForceTeamChange = false,
  abilities,
  panelPermissions = [],
  onClose,
  onQuickAction,
  onMessage,
  onRosterChanged,
}: {
  /** `null`, пока карточка закрыта. */
  player: RosterPlayer | null;
  /** Сервер, с ростера которого открыта карточка, — для приоритета бана этого сервера. */
  serverId: string;
  canChat: boolean;
  /** Squad-права `forceteamchange`: открывает кнопку переброски в другую команду. */
  canForceTeamChange?: boolean;
  abilities: ReturnType<typeof quickAbilities>;
  /**
   * Панельные ключи из `GET /api/v1/me` (`permissions`, без фильтра `mod:`):
   * редактор меток смотрит `player:set_flags`, вкладка чата — `events:view`.
   */
  panelPermissions?: readonly string[];
  onClose: () => void;
  onQuickAction: (request: QuickRequest) => void;
  onMessage: (player: RosterPlayer) => void;
  /** Состав изменился (смена команды) — владелец перечитывает ростер. */
  onRosterChanged?: () => void;
}) {
  const [extras, setExtras] = useState<CardExtras>(EMPTY_EXTRAS);
  // По клику на ник оператор ждёт сразу историю наказаний — она и открыта.
  const [tab, setTab] = useState<CardTab>('history');
  const [presenceRange, setPresenceRange] = useState<PresenceRange>('7');
  const [unbanOpen, setUnbanOpen] = useState(false);
  const [unbanReason, setUnbanReason] = useState('');
  const [unbanBusy, setUnbanBusy] = useState(false);
  const [unbanError, setUnbanError] = useState<string | null>(null);
  const [extendOpen, setExtendOpen] = useState(false);
  const [extendLength, setExtendLength] = useState('0');
  const [extendReason, setExtendReason] = useState('');
  const [extendBusy, setExtendBusy] = useState(false);
  const [extendError, setExtendError] = useState<string | null>(null);
  const [extendSent, setExtendSent] = useState(false);
  const extendLengthId = useId();
  const [teamOpen, setTeamOpen] = useState(false);
  const [teamBusy, setTeamBusy] = useState(false);
  const [teamError, setTeamError] = useState<string | null>(null);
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
      setExtras((current) => ({ ...current, marks: Array.isArray(body.items) ? body.items : [] }));
    } catch {
      // Метки — необязательная секция: без них карточка остаётся рабочей.
    }
  }, []);

  useEffect(() => {
    setTab('marks');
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
    // Свежий активный бан — показывает «Разбанить» только когда он реально есть.
    void safe<{
      actions?: Array<{
        id: string;
        action_type: string;
        reason: string | null;
        reverted_at: string | null;
        server: { id: string; name: string } | null;
      }>;
    }>(`/api/v1/players/${playerId}/moderation-actions?limit=50`, (body) => {
      const bans = (body.actions ?? []).filter(
        (a) => BAN_ACTION_TYPES.has(a.action_type) && !a.reverted_at,
      );
      const onThisServer = bans.find((a) => a.server?.id === serverId);
      const ban = onThisServer ?? bans[0];
      return {
        activeBan: ban
          ? {
              id: ban.id,
              action_type: ban.action_type,
              reason: ban.reason,
              server_name: ban.server?.name ?? null,
            }
          : null,
      };
    });
    void loadMarks(playerId, { cancelled: () => cancelled });
    return () => {
      cancelled = true;
    };
  }, [playerId, serverId, loadMarks]);

  // График активности грузится отдельным запросом на каждый диапазон:
  // переключатель 30/90/365 не должен перетягивать остальные секции.
  useEffect(() => {
    if (!playerId) return;
    let cancelled = false;
    void (async () => {
      try {
        const body = await cachedApiGet<{
          series?: Array<{ day: string; online_seconds: number; boost_seconds: number }>;
          live?: { online: boolean; since: string | null };
        }>(`/api/v1/players/${playerId}/presence/daily?range=${presenceRange}`);
        if (cancelled) return;
        setExtras((current) => ({
          ...current,
          presence: Array.isArray(body.series) ? body.series : [],
          liveSince: body.live?.online ? (body.live.since ?? null) : null,
        }));
      } catch {
        // График — необязательная секция, при ошибке остаётся пустым.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [playerId, presenceRange]);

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
  } = extras;
  const activeMarks = marks.filter((m) => m.active);
  const showUnban = canUnban && activeBan !== null;
  const canBanNick = panelPermissions.includes('mod:ban_temp');
  // Продление просит тот же, кто банит временно (mod:ban_temp) — но только
  // для обычного бана: name_ban/ip_ban — это правила, продлевать им нечего,
  // а после отправки заявки кнопка прячется за баннером-подтверждением.
  const canExtendBan =
    canBanNick && activeBan !== null && activeBan.action_type === 'ban' && !extendSent;
  // Переброска доступна и без профиля цели? Нет: API решает цель по
  // players-строке, без player_id команду девать некуда.
  const canMoveTeam = canForceTeamChange && player.player_id !== null;
  const hasActions =
    target !== null &&
    (abilities.warn ||
      abilities.kick ||
      abilities.ban ||
      canChat ||
      canMoveTeam ||
      showUnban ||
      canExtendBan);
  // Без сопоставленного профиля вкладки с данными досье бессмысленны.
  const visibleTabs = TABS.filter((t) => t.id !== 'chat' || canViewEvents);

  const reports = player.report_count ?? 0;
  const violations = player.violation_count ?? 0;
  const steamId = profile?.steam_id64 ?? player.steam_id64;
  const kd = skill?.kd ?? null;

  async function submitTeamChange() {
    if (teamBusy || !player?.player_id) return;
    setTeamBusy(true);
    setTeamError(null);
    try {
      await apiSend(`/api/v1/servers/${serverId}/players/${player.player_id}/team-change`, {
        method: 'POST',
      });
      invalidateReadCache();
      setTeamOpen(false);
      onRosterChanged?.();
    } catch (teamErr) {
      setTeamError((teamErr as Error).message);
    } finally {
      setTeamBusy(false);
    }
  }

  async function submitUnban() {
    if (!activeBan || unbanBusy) return;
    const trimmed = unbanReason.trim();
    if (!trimmed) {
      setUnbanError('Укажите причину разбана — она попадёт в журнал.');
      return;
    }
    setUnbanBusy(true);
    setUnbanError(null);
    try {
      await apiSend(`/api/v1/moderation-actions/${activeBan.id}/revert`, {
        method: 'POST',
        json: { reason: trimmed },
      });
      // Разбан меняет журнал и статус бана — сбрасываем закэшированные
      // чтения этого игрока, иначе вкладка «История» покажет старое.
      invalidateReadCache(`/api/v1/players/${playerId}`);
      setExtras((current) => ({ ...current, activeBan: null }));
      setUnbanOpen(false);
      setUnbanReason('');
    } catch (unbanErr) {
      setUnbanError((unbanErr as Error).message);
    } finally {
      setUnbanBusy(false);
    }
  }

  async function submitExtend() {
    if (!activeBan || extendBusy) return;
    const trimmed = extendReason.trim();
    if (!trimmed) {
      setExtendError('Укажите причину продления — она попадёт в заявку.');
      return;
    }
    if (!extendLength.trim()) {
      setExtendError('Укажите новый срок бана.');
      return;
    }
    setExtendBusy(true);
    setExtendError(null);
    const result = await apiResult<unknown>('/api/v1/ban-extensions', {
      method: 'POST',
      json: {
        moderation_action_id: activeBan.id,
        ban_length: extendLength,
        reason: trimmed,
      },
      discardBody: true,
    });
    setExtendBusy(false);
    if (!result.ok) {
      const code = result.error.codeOrStatus();
      setExtendError(
        EXTEND_ERROR_TEXT[String(code)] ?? `Ошибка отправки (HTTP ${result.error.status}).`,
      );
      return;
    }
    setExtendOpen(false);
    setExtendReason('');
    setExtendSent(true);
  }

  const steamProfileUrl = steamId ? `https://steamcommunity.com/profiles/${steamId}` : null;
  const identRows: Array<{ label: string; value: ReactNode; title?: string }> = [
    {
      label: 'Steam ID',
      // Клик по значению сразу кладёт ID в буфер — для банов и поиска
      // по досье руками его никогда не выделяют.
      value: steamId ? <CopyIdent text={steamId}>{steamId}</CopyIdent> : '—',
      title: steamId ?? undefined,
    },
    {
      label: 'Steam профиль',
      // Ссылка тоже копируется кликом (отправить в тикет/админам), а открыть
      // профиль можно кнопкой «Steam» в шапке карточки.
      value: steamProfileUrl ? (
        <CopyIdent text={steamProfileUrl}>{steamProfileUrl}</CopyIdent>
      ) : (
        '—'
      ),
      title: steamProfileUrl ?? undefined,
    },
    { label: 'EOS', value: player.eos_id, title: player.eos_id },
    {
      label: 'VAC',
      value:
        profile?.vac_banned == null ? (
          '—'
        ) : profile.vac_banned ? (
          <span className="font-semibold text-crit">
            да{profile.vac_ban_count ? ` ×${profile.vac_ban_count}` : ''}
          </span>
        ) : (
          'нет'
        ),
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
    // Центрированное окно пошире стандартного: недельный график, боевая
    // сводка и вкладки читаются в одну колонку без выезда справа.
    <Modal open onClose={onClose} size="3xl" title={player.name} closeLabel="Закрыть">
      <div className="space-y-3">
        {/* Шапка: аватар/кит, имя с кланом и ролью, статусы под ником. */}
        <div className="flex items-center gap-2.5 sm:gap-3">
          <span className="grid size-12 shrink-0 place-items-center overflow-hidden rounded-card border border-line bg-surface text-ink-2 sm:size-16">
            {profile?.avatar_url ? (
              // Аватар из Steam CDN: домен уже разрешён в next.config, но
              // img здесь проще, чем возня с sizes для 64px.
              // biome-ignore lint/performance/noImgElement: external avatar, small thumbnail
              <img
                src={profile.avatar_url}
                alt={player.name}
                width={64}
                height={64}
                className="size-12 object-cover sm:size-16"
              />
            ) : kitIconSrc(player.role) ? (
              // biome-ignore lint/performance/noImgElement: kit icon is a small static asset from public/
              <img
                src={kitIconSrc(player.role) ?? ''}
                alt={kit ?? player.role ?? ''}
                width={56}
                height={56}
                className="size-10 [filter:var(--kit-icon-filter)] sm:size-14"
              />
            ) : (
              <UserIcon className="size-6 sm:size-8" />
            )}
          </span>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-baseline gap-x-2">
              <h3 className="truncate text-lg font-semibold text-ink sm:text-xl">
                <PlayerNameMenu name={player.name} steamId={steamId} />
              </h3>
              {clanTag ? <span className="text-base text-ink-3">[{clanTag}]</span> : null}
              {player.panel_role ? (
                <span className="inline-flex items-center gap-1.5 text-sm font-medium">
                  <RoleIcon name={player.panel_role.name} color={player.panel_role.color} />
                  <RoleName name={player.panel_role.name} color={player.panel_role.color} />
                </span>
              ) : null}
            </div>
            <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-sm text-ink-3">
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
              <div className="mt-1 flex flex-wrap items-center gap-1.5 text-xs">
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
            {steamId ? (
              // Профиль Steam — тоже нативная <a>, но внешняя: открывается
              // в новой вкладке и с noopener, панель при этом не уходит.
              <a
                href={`https://steamcommunity.com/profiles/${steamId}`}
                target="_blank"
                rel="noreferrer noopener"
                className={PROFILE_LINK_CLASS}
              >
                Steam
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
                <WarningIcon className={ICON_WARN} />
                Предупредить
              </Button>
            ) : null}
            {abilities.kick ? (
              <Button
                fullWidth
                className={ACTION_BUTTON}
                onClick={() => onQuickAction({ action: 'kick', target })}
              >
                <LogoutIcon className={ICON_KICK} />
                Кикнуть
              </Button>
            ) : null}
            {canChat ? (
              <Button fullWidth className={ACTION_BUTTON} onClick={() => onMessage(player)}>
                <ChatIcon className="size-4 shrink-0" />
                Сообщение
              </Button>
            ) : null}
            {canMoveTeam ? (
              <Button
                fullWidth
                className={ACTION_BUTTON}
                onClick={() => {
                  setTeamError(null);
                  setTeamOpen(true);
                }}
              >
                <SwapIcon className="size-4 shrink-0" />В другую команду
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
            {canExtendBan ? (
              <Button
                fullWidth
                className={ACTION_BUTTON}
                onClick={() => {
                  setExtendError(null);
                  setExtendOpen(true);
                }}
              >
                <BanIcon className="size-4 shrink-0" />
                Запросить продление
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
        {activeBan ? (
          <InlineBanner
            tone="crit"
            // Штриховка берёт цвет из currentColor — text-crit красит и
            // заголовок, и диагонали фона в один тон с «Пермачом» в диалоге.
            className="hatch-dense text-crit"
            title={`Забанен${activeBan.server_name ? ` на «${activeBan.server_name}»` : ''}`}
            description={activeBan.reason ?? 'Причина не указана.'}
          />
        ) : null}

        {/* Заявка на продление ушла — баннер-подтверждение вместо кнопки. */}
        {extendSent ? (
          <InlineBanner
            tone="good"
            title="Заявка на продление отправлена"
            description="Решение примет модератор с правом на перманентный бан в разделе «Продления банов»."
          />
        ) : null}

        {/* Идентификация: две колонки «метка — значение». */}
        <dl className="grid grid-cols-1 gap-x-6 gap-y-1.5 rounded-card border border-line bg-raised/50 p-2.5 text-sm sm:grid-cols-2 sm:p-3.5">
          {identRows.map(({ label, value, title }) => (
            <div key={label} className="flex items-baseline gap-2">
              <dt className="w-28 shrink-0 text-ink-3">{label}</dt>
              <dd className="min-w-0 flex-1 truncate font-mono text-ink-2" title={title}>
                {value}
              </dd>
            </div>
          ))}
        </dl>

        {/* Плашки онлайна и график активности — по умолчанию за неделю. */}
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
            onRangeChange={(value) => setPresenceRange(value as PresenceRange)}
          />
        </div>

        {/* Боевая сводка — плитки в одну строку. */}
        {skill ? (
          <dl className="grid grid-cols-3 gap-2 sm:grid-cols-5">
            {(
              [
                [
                  'K/D',
                  kd === null ? '—' : kd.toFixed(2),
                  kd !== null && kd < 1 ? 'text-warn-ink' : 'text-ink',
                  'border-line bg-raised',
                ],
                ['Убийства', skill.kills, 'text-ink', 'border-line bg-raised'],
                ['Смерти', skill.deaths, 'text-ink', 'border-line bg-raised'],
                [
                  'ТК',
                  skill.teamkills,
                  skill.teamkills > 0 ? 'text-crit' : 'text-ink',
                  skill.teamkills > 0 ? 'border-crit/40 bg-crit/10' : 'border-line bg-raised',
                ],
                [
                  kit ?? 'Кит',
                  kitIconSrc(player.role) ? null : (kit ?? '—'),
                  'text-ink',
                  'border-line bg-raised',
                ],
              ] as const
            ).map(([label, value, tone, tile], i) => (
              <div key={label} className={`rounded-ctl border px-2.5 py-2 text-center ${tile}`}>
                <dd className={`text-xl font-semibold tabular-nums ${tone}`}>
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
                <dt className="text-xs text-ink-3">{label}</dt>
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
                    onClick={() => setTab(id)}
                    className={`-mb-px inline-flex shrink-0 items-center gap-1.5 border-b-2 px-3.5 py-2.5 text-sm font-medium transition ${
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
                <HistoryPanel playerId={playerId} />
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
      {/* Запрос на продление: сам модератор бан не продлевает — заявку
          решает держатель mod:ban_extend в очереди «Продления банов». */}
      <AlertDialog
        open={extendOpen && activeBan !== null}
        onClose={() => setExtendOpen(false)}
        title="Запросить продление бана"
        confirmLabel="Отправить заявку"
        cancelLabel="Отмена"
        tone="default"
        busy={extendBusy}
        onConfirm={submitExtend}
        body={
          <div className="space-y-3">
            <p>
              Бан {player.name}
              {activeBan?.server_name ? ` на «${activeBan.server_name}»` : ''} продлится после
              одобрения заявки модератором с правом на перманентный бан.
            </p>
            <BanLengthField
              id={extendLengthId}
              value={extendLength}
              onChange={setExtendLength}
              canBanTemp
              canBanPerm
            />
            <Textarea
              aria-label="Причина продления"
              value={extendReason}
              onChange={(e) => setExtendReason(e.target.value)}
              maxLength={300}
              rows={2}
              placeholder="Зачем продлевать бан"
              invalid={extendError !== null}
            />
            {extendError ? <p className="text-xs text-crit">{extendError}</p> : null}
          </div>
        }
      />
      {/* Переброска в другую команду — действие на живом сервере через RCON,
          поэтому подтверждение, а не мгновенный вызов. */}
      <AlertDialog
        open={teamOpen}
        onClose={() => setTeamOpen(false)}
        title="Переместить в другую команду"
        confirmLabel="Переместить"
        cancelLabel="Отмена"
        tone="default"
        busy={teamBusy}
        onConfirm={submitTeamChange}
        body={
          <div className="space-y-3">
            <p>
              {player.name} будет принудительно переведён в противоположную команду ({where} →
              вторая).
            </p>
            {teamError ? <p className="text-xs text-crit">{teamError}</p> : null}
          </div>
        }
      />
    </Modal>
  );
}

/** Маленькая плашка «значение + подпись» для блока онлайна. */
function StatPill({
  label,
  value,
  hint,
  tone = 'border-line bg-raised text-ink',
}: {
  label: string;
  value: string;
  hint?: string;
  tone?: string;
}) {
  return (
    <div className={`rounded-ctl border px-2.5 py-2 text-center ${tone}`}>
      <dd className="text-xl font-semibold tabular-nums">{value}</dd>
      <dt className="text-xs text-ink-3">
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
 * Синтетическая серия для предпросмотра графика: детерминированный шум,
 * недельная волна (в выходные больше), периодические буст-полосы — похоже на
 * реального активного игрока, но без запроса к API.
 */
function demoPresenceSeries(dayCount: number): PresenceDay[] {
  const out: PresenceDay[] = [];
  const today = new Date();
  for (let i = dayCount - 1; i >= 0; i--) {
    const d = new Date(today);
    d.setDate(d.getDate() - i);
    const weekday = d.getDay();
    const weekendBoost = weekday === 0 || weekday === 6 ? 1.6 : 1;
    // Псевдослучайная волна: синус дня + «шум» от синуса с большей частотой.
    const wave = 0.55 + 0.45 * Math.sin(i / 5.3) * Math.sin(i / 11.7 + 1);
    const base = 7200 * weekendBoost * Math.max(0.05, wave);
    const skipDay = (i * 7919) % 9 === 0; // примерно каждый девятый день — пропуск
    const online = skipDay ? 0 : Math.round(base + ((i * 104729) % 3600));
    const boost = online > 0 && i % 4 === 0 ? Math.round(online * 0.15) : 0;
    out.push({
      day: d.toISOString().slice(0, 10),
      online_seconds: online,
      boost_seconds: boost,
    });
  }
  return out;
}

/**
 * График активности: stacked-бары «онлайн + буст» по дням за выбранный
 * диапазон (30/90/365). Чистый SVG без зависимостей; ось Y — сетка по часам
 * (`niceHourMax` подбирает круглый максимум), наведение на столбец показывает
 * точные часы строкой над графиком — тот же паттерн, что в профиле игрока.
 * Сам график данные не тянет — серию грузит карточка.
 */
function PresenceChart({
  series,
  range,
  onRangeChange,
}: {
  series: PresenceDay[];
  range: PresenceRange;
  onRangeChange: (value: string) => void;
}) {
  const dayCount = Number(range);
  // Демо-режим: синтетические бары, чтобы посмотреть поведение графика, не
  // дожидаясь реальной истории игрока.
  const [demo, setDemo] = useState(false);
  const [metric, setMetric] = useState<PresenceMetric>('total');
  const [sort, setSort] = useState<PresenceSort>('date');
  const [hovered, setHovered] = useState<number | null>(null);
  // Позиция указателя внутри svg (px): тултип со статистикой идёт за
  // курсором, а не висит отдельной строкой над графиком.
  const [tipPos, setTipPos] = useState<{ x: number; y: number; w: number } | null>(null);
  const days = useMemo(() => {
    const byDay = new Map(series.map((d) => [d.day, d]));
    const out: PresenceDay[] = [];
    const today = new Date();
    for (let i = dayCount - 1; i >= 0; i--) {
      const d = new Date(today);
      d.setDate(d.getDate() - i);
      const key = d.toISOString().slice(0, 10);
      const row = byDay.get(key);
      out.push({
        day: key,
        online_seconds: row?.online_seconds ?? 0,
        boost_seconds: row?.boost_seconds ?? 0,
      });
    }
    return out;
  }, [series, dayCount]);

  const shown = useMemo(() => (demo ? demoPresenceSeries(dayCount) : days), [demo, dayCount, days]);

  // «По значению» переставляет бары по убыванию выбранной метрики: топ-дни
  // активности оказываются слева, а не размазаны по календарю.
  const ordered = useMemo(() => {
    if (sort === 'date') return shown;
    return [...shown].sort(
      (a, b) => presenceMetricSeconds(b, metric) - presenceMetricSeconds(a, metric),
    );
  }, [shown, sort, metric]);

  const maxSec = Math.max(1, ...ordered.map((d) => presenceMetricSeconds(d, metric)));
  const hourMax = niceHourMax(maxSec);
  const yMaxSec = hourMax * 3600;
  // Не более пяти линий сетки: при максимуме до 5ч шаг 1ч, дальше — кратный.
  const hourStep = Math.max(1, Math.ceil(hourMax / 5));
  const hourTicks: number[] = [];
  for (let h = 0; h <= hourMax; h += hourStep) hourTicks.push(h);

  const slot = CHART_INNER_W / ordered.length;
  const barWidth = Math.max(0.8, slot * 0.72);
  const labelStep = Math.max(1, Math.ceil(ordered.length / 6));
  const active = hovered !== null ? ordered[hovered] : null;

  const pickBar = (event: React.PointerEvent<SVGSVGElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    if (rect.width === 0) return;
    const viewBoxX = ((event.clientX - rect.left) / rect.width) * CHART_W;
    const plotX = viewBoxX - CHART_PAD.left;
    if (plotX < 0 || plotX > CHART_INNER_W) {
      setHovered(null);
      setTipPos(null);
      return;
    }
    setHovered(Math.min(ordered.length - 1, Math.max(0, Math.floor(plotX / slot))));
    setTipPos({ x: event.clientX - rect.left, y: event.clientY - rect.top, w: rect.width });
  };

  return (
    <figure className="flex flex-col rounded-card border border-line bg-raised/50 p-3">
      <figcaption className="mb-1 flex flex-wrap items-center justify-between gap-2 text-2xs text-ink-3">
        <span className="inline-flex flex-wrap items-center gap-x-3 gap-y-1">
          Активность
          <SegmentedControl
            items={PRESENCE_RANGES.map((r) => ({ value: r.value, label: r.label }))}
            value={range}
            onChange={onRangeChange}
            size="sm"
            ariaLabel="Диапазон графика активности"
          />
          <SegmentedControl
            items={PRESENCE_METRICS.map((m) => ({ value: m.value, label: m.label }))}
            value={metric}
            onChange={(value) => setMetric(value as PresenceMetric)}
            size="sm"
            ariaLabel="Метрика графика активности"
          />
          <SegmentedControl
            items={PRESENCE_SORTS.map((s) => ({ value: s.value, label: s.label }))}
            value={sort}
            onChange={(value) => setSort(value as PresenceSort)}
            size="sm"
            ariaLabel="Порядок баров активности"
          />
        </span>
        <span className="flex items-center gap-2">
          <button
            type="button"
            aria-pressed={demo}
            onClick={() => setDemo((v) => !v)}
            className={`rounded-sm border px-1.5 py-0.5 font-medium transition-colors duration-150 ${
              demo
                ? 'border-accent bg-accent-dim text-ink'
                : 'border-line bg-raised text-ink-3 hover:text-ink'
            }`}
          >
            демо
          </button>
          <span className="inline-flex items-center gap-1">
            <i className="inline-block size-2 rounded-[2px] bg-accent" /> онлайн
          </span>
          <span className="inline-flex items-center gap-1">
            <i className="inline-block size-2 rounded-[2px] bg-good" /> буст
          </span>
        </span>
      </figcaption>
      {/* Тултип идёт за курсором: значение читается там, куда смотрит
          оператор, а не в строке над графиком. Оверлей `pointer-events-none`,
          чтобы не перехватывать ховер столбцов. */}
      <div className="relative">
        {active && tipPos ? (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute z-10 whitespace-nowrap rounded-ctl border border-line-2 bg-surface px-2 py-1 text-2xs tabular-nums shadow-lg"
            style={{
              left: Math.min(Math.max(tipPos.x, 70), Math.max(70, tipPos.w - 70)),
              top: tipPos.y > 64 ? tipPos.y - 8 : tipPos.y + 14,
              transform: tipPos.y > 64 ? 'translate(-50%, -100%)' : 'translate(-50%, 0)',
            }}
          >
            <span className="text-ink-2">{active.day}</span>{' '}
            <span className="text-accent">{formatPlayedHours(active.online_seconds)}</span>
            {active.boost_seconds > 0 ? (
              <span className="text-good"> · буст {formatPlayedHours(active.boost_seconds)}</span>
            ) : null}
          </div>
        ) : null}
        <svg
          viewBox={`0 0 ${CHART_W} ${CHART_H}`}
          className="w-full touch-none"
          role="img"
          aria-label={`График ежедневной активности за ${dayCount} дней`}
          onPointerMove={pickBar}
          onPointerDown={pickBar}
          onPointerLeave={() => {
            setHovered(null);
            setTipPos(null);
          }}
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

          {ordered.map((d, i) => {
            const value = presenceMetricSeconds(d, metric);
            if (value <= 0) return null;
            const x = CHART_PAD.left + i * slot + (slot - barWidth) / 2;
            const onlineH = (d.online_seconds / yMaxSec) * CHART_INNER_H;
            const boostH = (d.boost_seconds / yMaxSec) * CHART_INNER_H;
            const singleH = (value / yMaxSec) * CHART_INNER_H;
            return (
              <g key={d.day}>
                <title>
                  {d.day}: онлайн {formatPlayedHours(d.online_seconds)}
                  {d.boost_seconds > 0 ? `, буст ${formatPlayedHours(d.boost_seconds)}` : ''}
                </title>
                {metric === 'total' ? (
                  <>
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
                  </>
                ) : (
                  <rect
                    x={x}
                    y={CHART_PAD.top + CHART_INNER_H - singleH}
                    width={barWidth}
                    height={Math.max(0.4, singleH)}
                    className={metric === 'boost' ? 'fill-good/80' : 'fill-accent/80'}
                    opacity={i === hovered ? 1 : 0.82}
                    pointerEvents="none"
                  />
                )}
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

          {ordered.map((d, i) =>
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
      </div>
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
          className="inline-flex min-w-0 items-center gap-1.5 text-left text-sm font-medium"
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
  canEdit,
  onChanged,
}: {
  playerId: string;
  marks: PlayerMark[];
  canEdit: boolean;
  onChanged: () => void;
}) {
  const [types, setTypes] = useState<MarkType[]>([]);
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
    let cancelled = false;
    apiFetch<MarkType[]>('/api/v1/mark-types')
      .then((rows) => {
        if (!cancelled) setTypes(Array.isArray(rows) ? rows.filter((t) => t.is_active) : []);
      })
      .catch(() => {
        if (!cancelled) setTypes([]);
      });
    return () => {
      cancelled = true;
    };
  }, [canEdit]);

  const activeMarks = marks.filter((m) => m.active);
  const clearedMarks = marks.filter((m) => !m.active);
  const activeTypeIds = new Set(activeMarks.map((m) => m.mark_type.id));
  const options = types.filter((t) => !activeTypeIds.has(t.id));

  async function add() {
    if (!typeId || busy) return;
    setBusy(true);
    setError(null);
    try {
      await apiSend(`/api/v1/players/${playerId}/marks`, {
        method: 'POST',
        json: { mark_type_id: typeId, comment: comment.trim() || undefined },
      });
      setTypeId(null);
      setComment('');
      onChanged();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function clear() {
    if (!clearTarget || clearBusy) return;
    setClearBusy(true);
    setError(null);
    try {
      await apiSend(`/api/v1/players/${playerId}/marks/${clearTarget.id}`, {
        method: 'DELETE',
        json: { clear_reason: clearReason.trim() || undefined },
      });
      setClearTarget(null);
      setClearReason('');
      onChanged();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setClearBusy(false);
    }
  }

  return (
    <section aria-label="Метки игрока" className="space-y-3">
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
      ) : (
        <p className="text-xs text-ink-3">Активных меток нет.</p>
      )}

      {canEdit ? (
        <div className="space-y-2 rounded-ctl border border-line bg-raised/50 p-3">
          <p className="text-2xs font-medium uppercase tracking-[0.08em] text-ink-3">
            Поставить метку
          </p>
          {options.length > 0 ? (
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
