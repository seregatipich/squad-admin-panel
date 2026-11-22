import { rolesOfSoldierPawn } from '@squad/shared-config/soldier-kit';
import { resolveDateRange } from '@/lib/date-range';
import { type PeriodFilters, parsePeriod, setPeriodParams } from '@/lib/list-filters';
import { kitIconSrc, kitLabel } from '../servers/[id]/roster-format';

export const PAGE_LIMIT = 100;

export const COMBAT_FACETS = [
  'kills',
  'deaths',
  'wounds',
  'revives',
  'damage',
  'teamkills',
] as const;
export type CombatFacet = (typeof COMBAT_FACETS)[number];

type CombatEventType = 'death' | 'damage' | 'wound' | 'revive';

export type DatePreset =
  | 'today'
  | 'yesterday'
  | '24h'
  | 'week'
  | 'month'
  | '30days'
  | '60days'
  | '90days'
  | 'all'
  | 'custom';

export type SortDir = 'asc' | 'desc';

const FACET_LABELS: Record<CombatFacet, string> = {
  kills: 'Убийства',
  deaths: 'Смерти',
  wounds: 'Ранения',
  revives: 'Реанимации',
  damage: 'Урон',
  teamkills: 'Тимкиллы',
};

export function facetLabel(facet: CombatFacet): string {
  return FACET_LABELS[facet];
}

export interface FacetApiParams {
  type?: CombatEventType[];
  teamkillsOnly?: boolean;
  excludeTeamkills?: boolean;
}

export function facetToApiParams(facet: CombatFacet): FacetApiParams {
  switch (facet) {
    // Убийства — смерти без тимкиллов (у них свой фасет); «Смерти» — все смерти, чтобы переключатели не дублировались.
    case 'kills':
      return { type: ['death'], excludeTeamkills: true };
    case 'deaths':
      return { type: ['death'] };
    case 'wounds':
      return { type: ['wound'] };
    case 'revives':
      return { type: ['revive'] };
    case 'damage':
      return { type: ['damage'] };
    case 'teamkills':
      return { teamkillsOnly: true };
  }
}

export function showsDamageColumn(facet: CombatFacet): boolean {
  return facet === 'damage';
}

export interface EventTypeMeta {
  labelRu: string;
}

// Badge tone lives in CombatLog.tsx's EVENT_TONE table; this table only owns the Russian label.
const EVENT_TYPE_META: Record<CombatEventType, EventTypeMeta> = {
  death: { labelRu: 'Смерть' },
  damage: { labelRu: 'Урон' },
  wound: { labelRu: 'Ранение' },
  revive: { labelRu: 'Реанимация' },
};

function isEventType(value: string): value is CombatEventType {
  return value === 'death' || value === 'damage' || value === 'wound' || value === 'revive';
}

export function eventTypeMeta(eventType: string): EventTypeMeta {
  if (isEventType(eventType)) return EVENT_TYPE_META[eventType];
  return { labelRu: eventType };
}

export interface CombatFilters extends PeriodFilters<DatePreset> {
  facet: CombatFacet;
  attackerQuery: string;
  attackerPlayerId: string;
  victimQuery: string;
  victimPlayerId: string;
  weapon: string;
  serverIds: string[];
}

export const DATE_PRESETS: Array<{ value: DatePreset; label: string }> = [
  { value: 'today', label: 'Сегодня' },
  { value: 'yesterday', label: 'Вчера' },
  { value: '24h', label: '24ч' },
  { value: 'week', label: 'Неделя' },
  { value: 'month', label: 'Месяц' },
  { value: '30days', label: '30 дней' },
  { value: '60days', label: '60 дней' },
  { value: '90days', label: '90 дней' },
  { value: 'all', label: 'Всё время' },
  { value: 'custom', label: 'Произвольно' },
];

function isFacet(value: string | null): value is CombatFacet {
  return value !== null && (COMBAT_FACETS as readonly string[]).includes(value);
}

interface ParamsLike {
  get(key: string): string | null;
  getAll(key: string): string[];
}

export function defaultFilters(): CombatFilters {
  return {
    facet: 'kills',
    attackerQuery: '',
    attackerPlayerId: '',
    victimQuery: '',
    victimPlayerId: '',
    weapon: '',
    serverIds: [],
    preset: 'all',
    from: '',
    to: '',
  };
}

/** The API validates player and server ids as guids and answers 400 for the whole list otherwise. */
const GUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** API limit for the name and weapon text filters (apps/api/src/routes/combat-events.ts). */
const TEXT_FILTER_MAX_LENGTH = 128;

function textParam(params: ParamsLike, key: string): string {
  return (params.get(key)?.trim() ?? '').slice(0, TEXT_FILTER_MAX_LENGTH);
}

function guidParam(params: ParamsLike, key: string): string {
  const value = params.get(key)?.trim() ?? '';
  return GUID_RE.test(value) ? value : '';
}

/**
 * Reads the filters from the page URL. Values the API would reject with a 400 (non-guid id,
 * over-long text) are dropped or cut, so a hand-edited or stale link still opens the log.
 */
export function parseFilters(params: ParamsLike): CombatFilters {
  const facetRaw = params.get('facet');
  return {
    facet: isFacet(facetRaw) ? facetRaw : 'kills',
    attackerQuery: textParam(params, 'attacker'),
    attackerPlayerId: guidParam(params, 'attackerPlayerId'),
    victimQuery: textParam(params, 'victim'),
    victimPlayerId: guidParam(params, 'victimPlayerId'),
    weapon: textParam(params, 'weapon'),
    serverIds: params.getAll('server').filter((id) => GUID_RE.test(id)),
    ...parsePeriod(params, DATE_PRESETS),
  };
}

export function buildQueryString(filters: CombatFilters): string {
  const params = new URLSearchParams();
  if (filters.facet !== 'kills') params.set('facet', filters.facet);
  if (filters.attackerQuery) params.set('attacker', filters.attackerQuery);
  if (filters.attackerPlayerId) params.set('attackerPlayerId', filters.attackerPlayerId);
  if (filters.victimQuery) params.set('victim', filters.victimQuery);
  if (filters.victimPlayerId) params.set('victimPlayerId', filters.victimPlayerId);
  if (filters.weapon) params.set('weapon', filters.weapon);
  for (const serverId of filters.serverIds) params.append('server', serverId);
  setPeriodParams(params, filters);
  return params.toString();
}

/**
 * Whether a filter other than the server filter narrows the log. A view limited to servers alone
 * stays a view of those servers' whole log, so an empty result there still points at their log
 * source.
 */
export function hasNonServerFilters(filters: CombatFilters): boolean {
  return (
    Boolean(filters.attackerQuery) ||
    Boolean(filters.attackerPlayerId) ||
    Boolean(filters.victimQuery) ||
    Boolean(filters.victimPlayerId) ||
    Boolean(filters.weapon) ||
    filters.preset !== 'all'
  );
}

export function hasActiveFilters(filters: CombatFilters): boolean {
  return hasNonServerFilters(filters) || filters.serverIds.length > 0;
}

export interface ApiQueryOptions {
  now?: Date;
  cursor?: string | null;
  limit?: number;
  lockedServerId?: string;
  /** Sorts the whole result set by damage on the server instead of by time. */
  damageSort?: SortDir;
}

function appendFilterParams(
  params: URLSearchParams,
  filters: CombatFilters,
  lockedServerId: string | undefined,
  now: Date,
): void {
  const facetParams = facetToApiParams(filters.facet);
  for (const type of facetParams.type ?? []) params.append('type', type);
  if (facetParams.teamkillsOnly) params.set('teamkillsOnly', 'true');
  if (facetParams.excludeTeamkills) params.set('excludeTeamkills', 'true');

  if (lockedServerId) {
    params.append('serverId', lockedServerId);
  } else {
    for (const id of filters.serverIds) params.append('serverId', id);
  }

  if (filters.attackerPlayerId) {
    params.set('attackerPlayerId', filters.attackerPlayerId);
  } else if (filters.attackerQuery) {
    params.set('attackerName', filters.attackerQuery);
  }
  if (filters.victimPlayerId) {
    params.set('victimPlayerId', filters.victimPlayerId);
  } else if (filters.victimQuery) {
    params.set('victimName', filters.victimQuery);
  }
  if (filters.weapon) params.set('weapon', filters.weapon);

  const range = resolveDateRange(filters, now);
  if (range.dateFrom) params.set('from', range.dateFrom.toISOString());
  if (range.dateTo) params.set('to', range.dateTo.toISOString());
}

export function buildListApiQuery(filters: CombatFilters, options: ApiQueryOptions = {}): string {
  const now = options.now ?? new Date();
  const params = new URLSearchParams();
  appendFilterParams(params, filters, options.lockedServerId, now);
  params.set('limit', String(options.limit ?? PAGE_LIMIT));
  if (options.damageSort) {
    params.set('sort', 'damage');
    params.set('dir', options.damageSort);
  }
  if (options.cursor) params.set('cursor', options.cursor);
  return params.toString();
}

export function buildExportApiQuery(filters: CombatFilters, options: ApiQueryOptions = {}): string {
  const now = options.now ?? new Date();
  const params = new URLSearchParams();
  appendFilterParams(params, filters, options.lockedServerId, now);
  params.set('format', 'csv');
  return params.toString();
}

export interface CombatPlayer {
  player_id: string;
  current_name: string | null;
}

export interface CombatApiRow {
  id: number;
  eventType: string;
  serverId: string;
  /** `matches.id` (uuid) the event happened in; null when unknown. */
  matchId: string | null;
  weapon: string | null;
  damage: string | null;
  /** Kit of the attacker: a role id (`RU_Medic_01`) or, when the role is not certain, the soldier pawn class. */
  attackerKit: string | null;
  /** Kit of the victim, as {@link attackerKit}. */
  victimKit: string | null;
  isTeamkill: boolean;
  occurredAt: string;
  attacker: CombatPlayer | null;
  victim: CombatPlayer | null;
}

export interface CombatListResponse {
  rows: CombatApiRow[];
  nextCursor: string | null;
  /** Counted for the first page only; cursor pages carry null. */
  approxTotal: number | null;
}

export function playerHref(player: CombatPlayer | null): string | null {
  if (!player || !player.player_id) return null;
  return `/all-players/${player.player_id}`;
}

export function playerLabel(player: CombatPlayer | null): string {
  if (!player) return '—';
  return player.current_name ?? player.player_id.slice(0, 8);
}

export function formatDamage(damage: string | null): string {
  if (damage === null) return '—';
  const value = Number(damage);
  if (Number.isNaN(value)) return damage;
  return String(Number(value.toFixed(2)));
}

export function formatEventTime(iso: string): string {
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return '—';
  return parsed.toLocaleString('ru-RU', {
    day: '2-digit',
    month: '2-digit',
    year: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

export function sortRowsByDamage(rows: CombatApiRow[], dir: SortDir): CombatApiRow[] {
  const factor = dir === 'asc' ? 1 : -1;
  return [...rows].sort((left, right) => {
    const leftDamage = left.damage === null ? null : Number(left.damage);
    const rightDamage = right.damage === null ? null : Number(right.damage);
    if (leftDamage === null && rightDamage === null) return 0;
    if (leftDamage === null) return 1;
    if (rightDamage === null) return -1;
    return (leftDamage - rightDamage) * factor;
  });
}

export function shortServerLabel(serverNames: Map<string, string>, serverId: string): string {
  return serverNames.get(serverId) ?? `${serverId.slice(0, 8)}…`;
}

export const LIVE_CAP = 200;

type CombatLiveEventKind = 'combat_damage' | 'combat_wound' | 'combat_death' | 'combat_revive';

export interface CombatLiveEventData {
  server_id: string;
  match_id: string | null;
  kind: CombatLiveEventKind;
  attacker_player_id: string | null;
  victim_player_id: string | null;
  weapon: string | null;
  damage: number | null;
  /** Absent in frames published before the kits were recorded. */
  attacker_kit?: string | null;
  victim_kit?: string | null;
  is_teamkill: boolean;
  is_suicide: boolean;
  occurred_at: string;
}

const LIVE_KIND_TO_EVENT_TYPE: Record<CombatLiveEventKind, CombatEventType> = {
  combat_damage: 'damage',
  combat_wound: 'wound',
  combat_death: 'death',
  combat_revive: 'revive',
};

/**
 * Deterministic negative id for a live combat.event frame: the payload carries no
 * `combat_events.id`, so one is derived from the event's fields. Negative so it never collides
 * with a real bigserial id, stable so a duplicate publish dedupes to one row.
 */
function liveRowId(data: CombatLiveEventData): number {
  const key = `${data.server_id}|${data.kind}|${data.occurred_at}|${data.attacker_player_id ?? ''}|${data.victim_player_id ?? ''}|${data.weapon ?? ''}|${data.damage ?? ''}`;
  let hash = 5381;
  for (let i = 0; i < key.length; i++) {
    hash = (hash * 33 + key.charCodeAt(i)) | 0;
  }
  return -Math.abs(hash);
}

/**
 * Maps a `combat.event` live-bus payload to the row shape of `/api/v1/combat-events`, so live
 * rows prepend onto the paginated table. Player names are unavailable (ids only), so they are
 * `null`; the caller resolves them lazily via the player link.
 */
export function combatEventToRow(data: CombatLiveEventData): CombatApiRow {
  return {
    id: liveRowId(data),
    eventType: LIVE_KIND_TO_EVENT_TYPE[data.kind],
    serverId: data.server_id,
    matchId: null,
    weapon: data.weapon,
    damage: data.damage === null ? null : String(data.damage),
    attackerKit: data.attacker_kit ?? null,
    victimKit: data.victim_kit ?? null,
    isTeamkill: data.is_teamkill,
    occurredAt: data.occurred_at,
    attacker: data.attacker_player_id
      ? { player_id: data.attacker_player_id, current_name: null }
      : null,
    victim: data.victim_player_id ? { player_id: data.victim_player_id, current_name: null } : null,
  };
}

/**
 * Whether a live `combat.event` row belongs under the selected facet/filters, so enabling Live
 * under a narrow facet (e.g. «Тимкиллы») does not flood the table with every other event.
 *
 * Weapon and name-text filters cannot be checked against the live payload (ids only), so a row is
 * excluded whenever one is active. A `custom`/`yesterday` period has a past upper bound that a
 * live row can never fall inside, so none match under those presets.
 */
export function matchesLiveFilters(
  row: CombatApiRow,
  filters: CombatFilters,
  lockedServerId: string | undefined,
): boolean {
  if (filters.preset === 'custom' || filters.preset === 'yesterday') return false;

  const facetParams = facetToApiParams(filters.facet);
  if (facetParams.type && !(facetParams.type as string[]).includes(row.eventType)) {
    return false;
  }
  if (facetParams.teamkillsOnly && !row.isTeamkill) return false;
  if (facetParams.excludeTeamkills && row.isTeamkill) return false;

  if (lockedServerId) {
    if (row.serverId !== lockedServerId) return false;
  } else if (filters.serverIds.length > 0 && !filters.serverIds.includes(row.serverId)) {
    return false;
  }

  if (filters.attackerPlayerId && row.attacker?.player_id !== filters.attackerPlayerId) {
    return false;
  }
  if (filters.victimPlayerId && row.victim?.player_id !== filters.victimPlayerId) {
    return false;
  }
  return !liveFeedBlockedByFilters(filters);
}

/**
 * Whether live rows are dropped under these filters: the payload carries ids only, so a weapon or
 * unresolved player-name filter cannot be checked (see {@link matchesLiveFilters}).
 */
export function liveFeedBlockedByFilters(filters: CombatFilters): boolean {
  return (
    filters.weapon !== '' ||
    (!filters.attackerPlayerId && filters.attackerQuery !== '') ||
    (!filters.victimPlayerId && filters.victimQuery !== '')
  );
}

/**
 * Prepends a live combat row to the currently rendered list, deduping by id
 * and capping the list so an unattended Live view doesn't grow unbounded.
 */
export function prependLiveRow(
  current: CombatApiRow[],
  incoming: CombatApiRow,
  cap: number = LIVE_CAP,
): CombatApiRow[] {
  if (current.some((row) => row.id === incoming.id)) return current;
  const next = [incoming, ...current];
  return next.length > cap ? next.slice(0, cap) : next;
}

/** How a stored kit is shown: the label, the icon when every candidate role shares one, the role ids. */
export interface KitDisplay {
  label: string;
  iconSrc: string | null;
  /** The role ids behind the label, for the tooltip. */
  title: string;
}

/**
 * Turns `combat_events.attacker_kit` / `victim_kit` into what the kill feed shows. A role id
 * (`RU_Medic_01`) is one kit; a soldier pawn class (`BP_Soldier_ADF_MachineGunner`), stored when the
 * log did not settle which of the pawn's roles the player had, shows every candidate («MachineGunner / Raider»)
 * and an icon only when they all share it. `null` for a row without a kit (rows before the kits were
 * recorded, vehicles, bleed-outs of an unknown player).
 */
export function kitDisplay(kit: string | null): KitDisplay | null {
  if (!kit) return null;
  const pawnRoles = rolesOfSoldierPawn(kit);
  const roles = pawnRoles.length > 0 ? pawnRoles : [kit];
  const labels = [...new Set(roles.map((role) => kitLabel(role) ?? role))];
  const icons = new Set(roles.map(kitIconSrc));
  const [icon] = icons;
  return {
    label: labels.join(' / '),
    iconSrc: icons.size === 1 ? (icon ?? null) : null,
    title: roles.join(', '),
  };
}
