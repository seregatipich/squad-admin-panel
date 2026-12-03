import { EVENT_TYPES, type EventRecord, type EventType } from '@/lib/data/dto';
import type { EventsQuery } from '@/lib/data/events';
import { type CommonDatePreset, resolveDateRange } from '@/lib/date-range';
import { GUID_RE, type ParamsLike, type PeriodFilters, splitCsv } from '@/lib/list-filters';

export const PAGE_LIMIT = 50;

/** Длина строки поиска игрока (ник, id, SteamID64 или EOS ID), которую имеет смысл отправлять. */
export const PLAYER_QUERY_MAX_LENGTH = 128;

/**
 * Пресеты периода журнала. Бэкенд без `from` отдаёт последние 24 часа и не принимает окно
 * длиннее 366 дней, поэтому «Всё время» нет; «24 часа» — значение по умолчанию (без параметров).
 */
export type EventsDatePreset = Exclude<CommonDatePreset, 'all'> | '24h';

export const EVENT_DATE_PRESETS: ReadonlyArray<{ value: EventsDatePreset; label: string }> = [
  { value: '24h', label: 'Последние 24 часа' },
  { value: 'today', label: 'Сегодня' },
  { value: 'yesterday', label: 'Вчера' },
  { value: 'week', label: 'Неделя' },
  { value: 'month', label: 'Месяц' },
  { value: '30days', label: '30 дней' },
  { value: 'custom', label: 'Произвольно' },
];

export interface EventFilters extends PeriodFilters<EventsDatePreset> {
  /** Один сервер (`server_id`); массив — ради совместимости ссылок `?servers=`, читается первый. */
  servers: string[];
  /** Значения {@link EVENT_TYPES}; в URL — `kinds`. */
  kinds: EventType[];
  /** Ник, `players.id`, SteamID64 или EOS ID; сводится к `players.id` через `resolvePlayerId`. */
  playerQuery: string;
}

const EVENT_TYPE_LABELS: Record<EventType, string> = {
  PLAYER_CONNECTED: 'Игрок подключился',
  PLAYER_DISCONNECTED: 'Игрок отключился',
  PLAYER_POSSESS: 'Игрок занял роль',
  PLAYER_UNPOSSESS: 'Игрок покинул роль',
  VEHICLE_SEAT_ENTERED: 'Сел в технику',
  VEHICLE_SEAT_EXITED: 'Вышел из техники',
  PLAYER_RESPAWN: 'Возрождение',
  PLAYER_TEAM_CHANGED: 'Смена команды',
  PLAYER_SQUAD_CHANGED: 'Смена отряда',
  PLAYER_ROLE_CHANGED: 'Смена кита',
  PLAYER_DAMAGED: 'Урон игроку',
  PLAYER_WOUNDED: 'Игрок ранен',
  PLAYER_DIED: 'Игрок погиб',
  PLAYER_REVIVED: 'Игрок поднят',
  VEHICLE_DAMAGED: 'Урон технике',
  VEHICLE_DESTROYED: 'Техника уничтожена',
  DEPLOYABLE_DAMAGED: 'Урон постройке',
  FOB_BUILT: 'FOB построен',
  FOB_DESTROYED: 'FOB уничтожен',
  RALLY_PLACED: 'Ралли поставлено',
  FLAG_CAPTURED: 'Точка захвачена',
  MARKER_PLACED: 'Метка на карте',
  SQUAD_CREATED: 'Отряд создан',
  SQUAD_UPDATED: 'Отряд изменён',
  SQUAD_DISBANDED: 'Отряд распущен',
  NEW_GAME: 'Новая игра',
  ROUND_ENDED: 'Раунд завершён',
  MATCH_RESULT: 'Итог матча',
  TICK_RATE: 'Тикрейт',
  CHAT_MESSAGE: 'Сообщение в чате',
  PLAYER_WARNED: 'Предупреждение игроку',
  PLAYER_KICKED: 'Кик игрока',
  PLAYER_BANNED: 'Бан игрока',
  ADMIN_BROADCAST: 'Объявление админа',
  ADMIN_ACTION: 'Действие админа',
  ADMIN_CAMERA: 'Админ-камера',
  EAC_ACTION: 'Действие EAC',
  RCON_COMMAND_EXECUTED: 'Команда RCON',
  UPDATED_ADMINS: 'Обновлён список админов',
  SNAPSHOT_PLAYERS: 'Снимок игроков',
  SNAPSHOT_SQUADS: 'Снимок отрядов',
  SNAPSHOT_TEAMS: 'Снимок команд',
  SNAPSHOT_SERVER_INFO: 'Снимок сервера',
  SERVER_INFO_UPDATED: 'Сведения о сервере',
  BRIDGE_STARTED: 'Мост запущен',
  BRIDGE_BACKFILL: 'Мост догружает историю',
  BRIDGE_GAP: 'Пропуск в потоке моста',
  SERVER_CREATED: 'Сервер создан',
  SERVER_UNIT: 'Состояние службы сервера',
  SERVER_CRASH_LOOP: 'Сервер падает по кругу',
  SERVER_MAINTENANCE: 'Обслуживание сервера',
  SERVER_BUILD: 'Сборка сервера',
  SERVER_MODS: 'Моды сервера',
  SERVER_CONFIG: 'Конфиг сервера',
  SERVER_REMOVED: 'Сервер удалён',
  PARSER_UNMATCHED: 'Нераспознанная строка лога',
};

/** Варианты фильтра «Тип события» — все типы бэкенда, по алфавиту подписи. */
export const EVENT_TYPE_OPTIONS: ReadonlyArray<{ value: EventType; label: string }> =
  EVENT_TYPES.map((value) => ({ value, label: EVENT_TYPE_LABELS[value] })).sort((a, b) =>
    a.label.localeCompare(b.label, 'ru'),
  );

export function isEventType(value: string): value is EventType {
  return (EVENT_TYPES as readonly string[]).includes(value);
}

/** Подпись типа события; неизвестный тип показывается как есть. */
export function kindLabel(kind: string): string {
  return isEventType(kind) ? EVENT_TYPE_LABELS[kind] : kind;
}

export function defaultFilters(): EventFilters {
  return { servers: [], kinds: [], playerQuery: '', preset: '24h', from: '', to: '' };
}

/**
 * Читает фильтры из URL. Значения, на которые бэкенд ответил бы 400 на весь список
 * (не-UUID сервер, неизвестный тип), отбрасываются, так что старая ссылка всё равно открывает
 * журнал; устаревшие `preset=all`, `order`, `rule` игнорируются.
 */
export function parseFilters(params: ParamsLike): EventFilters {
  const preset = params.get('preset');
  const known = EVENT_DATE_PRESETS.find((entry) => entry.value === preset);
  const server = splitCsv(params.get('servers')).find((id) => GUID_RE.test(id));
  return {
    servers: server ? [server] : [],
    kinds: splitCsv(params.get('kinds')).filter(isEventType),
    playerQuery: (params.get('q')?.trim() ?? '').slice(0, PLAYER_QUERY_MAX_LENGTH),
    preset: known?.value ?? '24h',
    from: known?.value === 'custom' ? (params.get('from')?.trim() ?? '') : '',
    to: known?.value === 'custom' ? (params.get('to')?.trim() ?? '') : '',
  };
}

export function buildQueryString(filters: EventFilters): string {
  const params = new URLSearchParams();
  const server = filters.servers[0];
  if (server) params.set('servers', server);
  if (filters.kinds.length > 0) params.set('kinds', filters.kinds.join(','));
  if (filters.playerQuery) params.set('q', filters.playerQuery);
  if (filters.preset !== '24h') params.set('preset', filters.preset);
  if (filters.preset === 'custom') {
    if (filters.from) params.set('from', filters.from);
    if (filters.to) params.set('to', filters.to);
  }
  return params.toString();
}

export function hasActiveFilters(filters: EventFilters): boolean {
  return (
    filters.kinds.length > 0 ||
    filters.servers.length > 0 ||
    filters.playerQuery !== '' ||
    filters.preset !== '24h'
  );
}

export interface EventsQueryOptions {
  now?: Date;
  cursor?: string | null;
  limit?: number;
  lockedServerId?: string;
  /** `players.id`, уже сведённый из `playerQuery`. */
  playerId?: string;
}

/** Запрос `GET /events` из фильтров; «24 часа» — без `from`/`to` (умолчание бэкенда). */
export function eventsQuery(filters: EventFilters, options: EventsQueryOptions = {}): EventsQuery {
  const range =
    filters.preset === '24h' ? {} : resolveDateRange(filters, options.now ?? new Date());
  return {
    serverId: options.lockedServerId ?? filters.servers[0],
    playerId: options.playerId,
    types: filters.kinds,
    from: range.dateFrom?.toISOString(),
    to: range.dateTo?.toISOString(),
    cursor: options.cursor ?? null,
    limit: options.limit ?? PAGE_LIMIT,
  };
}

/** Строка журнала: `(server_id, id)` — идентичность события. */
export function eventKey(event: Pick<EventRecord, 'server_id' | 'id'>): string {
  return `${event.server_id}:${event.id}`;
}

function stringField(data: unknown, keys: readonly string[]): string | null {
  if (typeof data !== 'object' || data === null) return null;
  for (const key of keys) {
    const value = (data as Record<string, unknown>)[key];
    if (typeof value === 'string' && value.trim() !== '') return value;
  }
  return null;
}

/**
 * «Кто» для строки: имя из `payload.data` (у событий игрока — `name`/`player_name`, у боя —
 * `attacker_name`), иначе SteamID64 / EOS ID из `ctx`. Отдельного «актора» у `EventRecord` нет.
 */
export function eventActor(event: Pick<EventRecord, 'payload'>): string | null {
  return (
    stringField(event.payload.data, ['name', 'player_name', 'attacker_name', 'admin_name']) ??
    event.payload.ctx.steam_id ??
    event.payload.ctx.eos_id ??
    null
  );
}

/** Сжатое имя сервера: «Гарнизон | Narva» → «Narva». */
export function shortServerName(name: string): string {
  const tail = name.split('|').at(-1)?.trim();
  return tail || name;
}

/** Payload of the `server.events.appended` live frame. */
export interface EventsAppendedBatch {
  server_id: string | null;
  kinds: string[];
}

/**
 * Можно ли ждать новых строк вверху открытого списка после кадра `server.events.appended`.
 * Окна, которые уже закончились, и фильтры, исключающие сервер или все объявленные типы,
 * не трогаются — занятый сервер не заставляет перечитывать чужие списки.
 */
export function eventsBatchAffectsList(
  batch: EventsAppendedBatch,
  filters: EventFilters,
  lockedServerId?: string,
  now: Date = new Date(),
): boolean {
  if (filters.preset === 'yesterday') return false;
  if (filters.preset === 'custom') {
    const { dateTo } = resolveDateRange(filters, now);
    if (dateTo && dateTo.getTime() < now.getTime()) return false;
  }
  const server = lockedServerId ?? filters.servers[0];
  if (server && batch.server_id !== server) return false;
  if (
    filters.kinds.length > 0 &&
    !batch.kinds.some((kind) => (filters.kinds as string[]).includes(kind))
  ) {
    return false;
  }
  return true;
}
