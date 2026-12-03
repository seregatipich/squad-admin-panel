import type { SquadCrown } from '@squad/shared-types';
import { nameOrIdentity } from '@/lib/data/players';
import type { ServerStateResponse } from '@/lib/data/servers';

export interface RosterPlayer {
  player_id: string | null;
  rcon_id: number;
  eos_id: string;
  steam_id64: string | null;
  name: string;
  team_id: number | null;
  squad_id: number | null;
  is_leader: boolean;
  role: string | null;
  first_seen_at: string | null;
  panel_role?: { name: string; color: string };
  /**
   * Корона создателя отряда в текущем матче; отсутствует в ответах API старой сборки.
   */
  squad_crown?: SquadCrown | null;
  violation_count?: number;
  played_seconds?: number | null;
  /** The row is the operator themself: kick, warn and ban stay disabled. */
  is_self?: boolean;
}

export const NEW_PLAYER_HOURS = 50;

/** `undefined` — the roster carries no played time (`GET /servers/{id}/state`): no badge. */
export function isNewPlayer(playedSeconds: number | null | undefined): boolean {
  if (playedSeconds === undefined) return false;
  if (playedSeconds === null || playedSeconds <= 0) return true;
  return playedSeconds < NEW_PLAYER_HOURS * 3600;
}

/** A side of the match as `ListSquads` names it — «United States Army». */
export interface RosterTeamMeta {
  team_id: number;
  name: string;
}

/** The faction a side plays in the open match, from the match log — «Russian Ground Forces». */
export interface RosterTeamFaction {
  team_id: number;
  faction: string;
}

/** What `ListSquads` knows about a squad and `ListPlayers` does not: name, lock, declared size. */
export interface RosterSquadMeta {
  team_id: number;
  squad_id: number;
  name: string;
  size: number;
  locked: boolean;
  is_command_squad: boolean;
  /** EOS id of the squad's creator; with the name it tells the squad from a later one reusing the number. */
  creator_eos_id: string | null;
}

export interface RosterResponse {
  polled_at: string | null;
  players: RosterPlayer[];
  /**
   * Squad metadata is decoration: the worker's squads snapshot expires 90 s
   * after the last successful poll, so both lists may be missing or empty
   * while `players` is still fresh. Everything below renders without them.
   */
  teams?: RosterTeamMeta[];
  squads?: RosterSquadMeta[];
  /** Absent in an API response built before this field existed, and while no match is open. */
  team_factions?: RosterTeamFaction[];
}

/**
 * `GET /servers/{id}/state` in the roster shape the server page renders. The snapshot carries no
 * connect time, panel role, crown, violation count or played hours, so those stay empty; a player
 * without an EOS ID is keyed by SteamID64 (or position) so rows stay unique.
 */
export function stateToRoster(
  state: ServerStateResponse,
  selfPlayerId: string | null = null,
): RosterResponse {
  return {
    polled_at: null,
    players: state.players.map((row, index) => ({
      player_id: row.player_id === null ? null : String(row.player_id),
      rcon_id: index,
      eos_id: row.eos_id ?? row.steam_id ?? `row:${index}`,
      steam_id64: row.steam_id,
      name: nameOrIdentity(row.name, row.steam_id, row.eos_id, '—'),
      team_id: row.team_id,
      squad_id: row.squad_id,
      is_leader: row.is_squad_leader,
      role: row.kit,
      first_seen_at: null,
      ...(selfPlayerId !== null && row.player_id !== null && String(row.player_id) === selfPlayerId
        ? { is_self: true }
        : {}),
    })),
    // The snapshot names the faction only (no `ListSquads` unit name): it titles the column.
    teams: state.teams.map((team) => ({ team_id: team.team_id, name: team.faction })),
    squads: state.squads.map((squad) => ({
      team_id: squad.team_id,
      squad_id: squad.squad_id,
      name: squad.name,
      size: squad.size,
      locked: squad.locked,
      is_command_squad: false,
      creator_eos_id: null,
    })),
  };
}

export const SQUAD_MAX_SIZE = 9;

export function formatTimeOnServer(firstSeenAt: string | null, now: number): string {
  if (!firstSeenAt) return '—';
  const startedMs = new Date(firstSeenAt).getTime();
  if (Number.isNaN(startedMs)) return '—';
  const totalSeconds = Math.max(0, Math.floor((now - startedMs) / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  if (hours > 0) return `${hours}ч ${pad(minutes)}м`;
  if (minutes > 0) return `${minutes}м ${pad(seconds)}с`;
  return `${seconds}с`;
}

export function teamLabel(teamId: number | null): string {
  return teamId == null ? '—' : String(teamId);
}

export function squadLabel(squadId: number | null): string {
  return squadId == null ? '—' : String(squadId);
}

/**
 * Short kit names shown in the roster badge. Squad's role id may be
 * `CAF_SL_01`, `USA_SquadLeader_01` or the plain string «Squad Leader».
 */
const KIT_SHORT_LABELS: Record<string, string> = {
  leadcrewman: 'SL',
  leadpilot: 'SL',
  sl: 'SL',
  slcrewman: 'SL',
  slpilot: 'SL',
  squadleader: 'SL',
};

/**
 * The kit a player runs, cut out of Squad's role id: `USA_Rifleman_01` →
 * «Rifleman», `CAF_SL_01` / `USA_SquadLeader_01` / «Squad Leader» → «SL».
 * The leading faction and the trailing variant number carry nothing the row
 * does not already show.
 */
export function kitLabel(role: string | null): string | null {
  const parts = kitNameParts(role);
  if (parts === null) return null;
  const slug = parts.join('').toLowerCase();
  return KIT_SHORT_LABELS[slug] ?? parts.join(' ');
}

function kitNameParts(role: string | null): string[] | null {
  if (!role) return null;
  const parts = (role.includes('_') ? role.split('_') : role.trim().split(/\s+/)).filter(
    (part) => part.length > 0,
  );
  if (parts.length === 0) return null;
  if (role.includes('_') && parts.length > 1) parts.shift();
  if (parts.length > 1 && /^\d+$/.test(parts[parts.length - 1] ?? '')) parts.pop();
  return parts.length === 0 ? null : parts;
}

/**
 * Ассеты ролей из репозитория daeks-archive/squad-assets (`roles/128x128`) и из
 * клиента игры (сборка 26005399, `UI/HUD/Roles`), лежат в `apps/web/public/kits`.
 * Ключ — нормализованное имя кита (нижний регистр, без пробелов и подчёркиваний).
 * Имена `sl`, `slcrewman`, `slpilot`, `ar` и `sniper` взяты из таблиц ролей игры
 * (`Settings/Roles/<фракция>/RoleTable_*`, поле `UI_Icon`): docs/components/web/game-assets.md.
 */
const KIT_ICONS: Record<string, string> = {
  antiair: 'antiair',
  ar: 'automaticrifleman',
  automaticrifleman: 'automaticrifleman',
  breacher: 'breacher',
  cellleader: 'cellleader',
  combateengineer: 'engineer',
  combatengineer: 'engineer',
  commander: 'cellleader',
  crewman: 'crewman',
  engineer: 'engineer',
  fighter: 'fighter',
  grenadier: 'grenadier',
  heavyantitank: 'heavyantitank',
  hat: 'heavyantitank',
  infiltrator: 'scout',
  jandarma: 'fighter',
  lat: 'lightantitank',
  leadcrewman: 'crewman_squadleader',
  leadpilot: 'pilot_squadleader',
  lightantitank: 'lightantitank',
  machinegunner: 'machinegunner',
  marksman: 'designatedmarksman',
  medic: 'medic',
  pilot: 'pilot',
  raider: 'raider',
  recon: 'recon',
  recruit: 'recruit',
  rifleman: 'rifleman',
  sapper: 'sapper',
  scout: 'scout',
  sl: 'squadleader',
  slcrewman: 'crewman_squadleader',
  slpilot: 'pilot_squadleader',
  sniper: 'sniper',
  squadleader: 'squadleader',
  unarmed: 'unarmed',
};

/**
 * Роли, чья иконка в игре не совпадает с иконкой их кита (`T_role_rifleman_scoped`,
 * `T_role_automaticrifleman_optic`): точный id роли из `ListPlayers` → файл в `public/kits`.
 * Источник — поле `UI_Icon` строк `RoleTable_*` клиента игры (сборка 26005399).
 */
const ROLE_ICON_OVERRIDES: ReadonlyMap<string, string> = new Map(
  Object.entries({
    PLA_AR_02: 'automaticrifleman_optic',
    PLAAGF_AR_02: 'automaticrifleman_optic',
    PLANMC_AR_02: 'automaticrifleman_optic',
    PLANMC_95_AR_02: 'automaticrifleman_optic',
    PLA_Rifleman_03: 'rifleman_scoped',
    PLA_Rifleman_04: 'rifleman_scoped',
    PLA_Rifleman_05: 'rifleman_scoped',
    PLA_Rifleman_06: 'rifleman_scoped',
    PLAAGF_Rifleman_03: 'rifleman_scoped',
    PLAAGF_Rifleman_04: 'rifleman_scoped',
    PLANMC_Rifleman_03: 'rifleman_scoped',
    PLANMC_Rifleman_04: 'rifleman_scoped',
    PLANMC_Rifleman_05: 'rifleman_scoped',
    PLANMC_Rifleman_06: 'rifleman_scoped',
    PLANMC_95_Rifleman_03: 'rifleman_scoped',
    PLANMC_95_Rifleman_04: 'rifleman_scoped',
    TLF_Rifleman_04: 'rifleman_scoped',
  }).map(([roleId, file]) => [roleId.toLowerCase(), file]),
);

/**
 * Путь к иконке кита для значения `role` из `ListPlayers`, например
 * `US_SquadLeader_01` → `/kits/squadleader.png`. `null` — кита нет в
 * ассетах, тогда рядом остаётся текстовая подпись. Перед именем кита
 * отбрасываются фракция и номер модели (`PLANMC_95_AR_01` → `ar`).
 */
export function kitIconSrc(role: string | null): string | null {
  if (!role) return null;
  const override = ROLE_ICON_OVERRIDES.get(role.toLowerCase());
  if (override) return `/kits/${override}.png`;
  const parts = role.split('_').filter((part) => part.length > 0);
  if (parts.length === 0) return null;
  if (parts.length > 1) parts.shift();
  if (parts.length > 1 && /^\d+$/.test(parts[0] ?? '')) parts.shift();
  if (parts.length > 1 && /^\d+$/.test(parts[parts.length - 1] ?? '')) parts.pop();
  const slug = parts.join('').toLowerCase();
  const file = KIT_ICONS[slug];
  return file ? `/kits/${file}.png` : null;
}

export interface SquadGroup {
  team_id: number | null;
  squad_id: number | null;
  players: RosterPlayer[];
  leader: RosterPlayer | null;
  /** From the squads snapshot; `null` for the unassigned pool or when the snapshot is stale. */
  name: string | null;
  locked: boolean;
  is_command_squad: boolean;
  /** From the squads snapshot, like `name`; `null` when the game names no creator or there is no snapshot row. */
  creator_eos_id: string | null;
}

/**
 * Groups a (sorted) roster into per-(team, squad) blocks. Players with no squad are grouped
 * together per team but never get a messaging target: Squad has no "message the unassigned
 * pool" RCON command. Call {@link sortRoster} first for a stable order.
 *
 * `squads` (the `ListSquads` snapshot) only decorates the groups with a name and lock state; a
 * squad that has players but no snapshot row still shows up.
 */
export function groupRosterBySquad(
  list: RosterPlayer[],
  squads: readonly RosterSquadMeta[] = [],
): SquadGroup[] {
  const groups: SquadGroup[] = [];
  const indexByKey = new Map<string, number>();
  const metaByKey = new Map<string, RosterSquadMeta>();
  for (const squad of squads) metaByKey.set(`${squad.team_id}:${squad.squad_id}`, squad);
  for (const player of list) {
    const key = `${player.team_id}:${player.squad_id}`;
    let idx = indexByKey.get(key);
    if (idx === undefined) {
      idx = groups.length;
      indexByKey.set(key, idx);
      const meta = player.squad_id == null ? undefined : metaByKey.get(key);
      groups.push({
        team_id: player.team_id,
        squad_id: player.squad_id,
        players: [],
        leader: null,
        name: meta?.name ?? null,
        locked: meta?.locked ?? false,
        is_command_squad: meta?.is_command_squad ?? false,
        creator_eos_id: meta?.creator_eos_id ?? null,
      });
    }
    const group = groups[idx];
    if (!group) continue;
    group.players.push(player);
    if (player.is_leader) group.leader = player;
  }
  return groups;
}

export interface TeamColumn {
  team_id: number;
  /** Unit name from the squads snapshot («58th Motorized Brigade»); `null` when unknown — show «Команда N». */
  name: string | null;
  /** Faction of the open match («Russian Ground Forces»); `null` when the match log has not named it. */
  faction: string | null;
  squads: SquadGroup[];
  player_count: number;
}

export interface RosterByTeam {
  teams: TeamColumn[];
  unaffiliated: RosterPlayer[];
}

const MATCH_TEAM_IDS = [1, 2] as const;

/**
 * Splits a (sorted) roster into one column per team, the way the squad
 * screen in game lays it out: the Command Squad on top, then squads by
 * number, unassigned players at the bottom. Both match teams are always
 * present so the two-column layout does not collapse while one side is
 * still empty during seeding.
 */
export function groupRosterByTeam(
  list: RosterPlayer[],
  meta: {
    teams?: readonly RosterTeamMeta[];
    squads?: readonly RosterSquadMeta[];
    teamFactions?: readonly RosterTeamFaction[];
  } = {},
): RosterByTeam {
  const nameByTeam = new Map<number, string>();
  for (const team of meta.teams ?? []) {
    if (team.name.trim().length > 0) nameByTeam.set(team.team_id, team.name);
  }

  const factionByTeam = new Map<number, string>();
  for (const entry of meta.teamFactions ?? []) {
    if (entry.faction.trim().length > 0) factionByTeam.set(entry.team_id, entry.faction);
  }

  const teamIds = new Set<number>(MATCH_TEAM_IDS);
  for (const player of list) if (player.team_id != null) teamIds.add(player.team_id);

  const groups = groupRosterBySquad(list, meta.squads ?? []);
  const teams: TeamColumn[] = [...teamIds]
    .sort((left, right) => left - right)
    .map((teamId) => {
      const squads = groups
        .filter((group) => group.team_id === teamId)
        .sort((left, right) => {
          if (left.squad_id == null) return right.squad_id == null ? 0 : 1;
          if (right.squad_id == null) return -1;
          if (left.is_command_squad !== right.is_command_squad) {
            return left.is_command_squad ? -1 : 1;
          }
          return left.squad_id - right.squad_id;
        });
      return {
        team_id: teamId,
        name: nameByTeam.get(teamId) ?? null,
        faction: factionByTeam.get(teamId) ?? null,
        squads,
        player_count: squads.reduce((sum, group) => sum + group.players.length, 0),
      };
    });

  return { teams, unaffiliated: list.filter((player) => player.team_id == null) };
}

/**
 * Team, then squad, then the squad leader ahead of everyone else, then name.
 * The leader always heads their squad, as on the in-game squad screen.
 */
export function sortRoster(list: RosterPlayer[]): RosterPlayer[] {
  return [...list].sort((left, right) => {
    const leftTeam = left.team_id ?? Number.MAX_SAFE_INTEGER;
    const rightTeam = right.team_id ?? Number.MAX_SAFE_INTEGER;
    if (leftTeam !== rightTeam) return leftTeam - rightTeam;
    const leftSquad = left.squad_id ?? Number.MAX_SAFE_INTEGER;
    const rightSquad = right.squad_id ?? Number.MAX_SAFE_INTEGER;
    if (leftSquad !== rightSquad) return leftSquad - rightSquad;
    if (left.is_leader !== right.is_leader) return left.is_leader ? -1 : 1;
    return left.name.localeCompare(right.name);
  });
}

function pad(value: number): string {
  return value < 10 ? `0${value}` : String(value);
}

export function formatClock(iso: string): string {
  return new Date(iso).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
}

/**
 * Подсказка короны: одна строка на каждый отряд, созданный игроком в этом
 * матче. Сначала время создания (если воркер его видел), затем передачи
 * командования товарищам по отряду, в конце уход с поста командира.
 *
 * @param formatTime - Форматирует ISO-время; в тестах подставляется UTC.
 */
export function crownTooltipLines(
  crown: SquadCrown,
  formatTime: (iso: string) => string = formatClock,
): string[] {
  return crown.squads.map((squad) => {
    let line = `Создал отряд "${squad.squad_name}"`;
    if (squad.created_at) line += ` в ${formatTime(squad.created_at)}`;
    const passed = squad.handoffs.filter((handoff) => handoff.reason === 'passed');
    if (passed.length > 0) {
      const list = passed.map((handoff) => `${handoff.to_name} (${formatTime(handoff.at)})`);
      line += `, передал командование: ${list.join(', ')}`;
    }
    if (squad.abandoned_at) {
      line += ` и покинул его, будучи командиром (${formatTime(squad.abandoned_at)})`;
    }
    return line;
  });
}
