'use client';

import { useEffect, useMemo, useState } from 'react';
import { FactionFlag } from '@/components/FactionFlag';
import { Badge, SearchField, SegmentedControl } from '@/components/ui';
import type { RosterMark } from '../../live-players';
import {
  KitBadge,
  PlayerMarks,
  type RosterRowsProps,
  type RosterTeam,
  rosterRowTint,
  TimeOnServer,
} from '../../RosterTeams';
import {
  isNewPlayer,
  kitLabel,
  type RosterPlayer,
  type SquadGroup,
  squadLabel,
  type TeamColumn,
} from '../../roster-format';
import { LeaderCrown, SquadCrown } from '../../squad-crown';
import { PlayerActionSheet } from './PlayerActionSheet';
import { SquadActionSheet } from './SquadActionSheet';

function shortTeamName(name: string | null, teamId: number | null): string {
  if (!name) return teamId == null ? 'Без команды' : `Команда ${teamId}`;
  const head = name.split(',')[0] ?? name;
  return head.length > 16 ? `${head.slice(0, 15)}…` : head;
}

function teamValue(team: RosterTeam): string {
  return team.team_id == null ? 'none' : String(team.team_id);
}

function matchesQuery(player: RosterPlayer, query: string): boolean {
  const needle = query.trim().toLowerCase();
  if (!needle) return true;
  return player.name.toLowerCase().includes(needle);
}

/**
 * Телефонный состав: одна команда на экране, поиск по нику и строки в одну
 * линию. Действия открываются листом, а не иконками под каждым ником.
 */
export function MobilePlayersTab({
  teams,
  unaffiliated,
  rowProps,
  onOpenCard,
}: {
  teams: readonly TeamColumn[];
  unaffiliated: readonly RosterPlayer[];
  rowProps: RosterRowsProps;
  onOpenCard: (player: RosterPlayer) => void;
}) {
  const columns = useMemo<RosterTeam[]>(
    () => [
      ...teams,
      ...(unaffiliated.length > 0
        ? [
            {
              team_id: null,
              name: 'Без команды',
              faction: null,
              squads: [
                {
                  team_id: null,
                  squad_id: null,
                  players: [...unaffiliated],
                  leader: null,
                  name: null,
                  locked: false,
                  is_command_squad: false,
                  creator_eos_id: null,
                },
              ],
              player_count: unaffiliated.length,
            } satisfies RosterTeam,
          ]
        : []),
    ],
    [teams, unaffiliated],
  );
  const [teamId, setTeamId] = useState(columns[0] ? teamValue(columns[0]) : 'none');
  const [query, setQuery] = useState('');
  const [player, setPlayer] = useState<RosterPlayer | null>(null);
  const [squad, setSquad] = useState<SquadGroup | null>(null);

  useEffect(() => {
    if (!columns.some((team) => teamValue(team) === teamId)) {
      setTeamId(columns[0] ? teamValue(columns[0]) : 'none');
    }
  }, [columns, teamId]);

  const selected = columns.find((team) => teamValue(team) === teamId) ?? columns[0] ?? null;
  const squads = useMemo(() => {
    if (!selected) return [];
    return selected.squads
      .map((group) => ({
        ...group,
        players: group.players.filter((entry) => matchesQuery(entry, query)),
      }))
      .filter((group) => group.players.length > 0);
  }, [selected, query]);

  return (
    <div className="space-y-3">
      {columns.length > 1 ? (
        <SegmentedControl
          ariaLabel="Команда"
          value={teamId}
          onChange={setTeamId}
          items={columns.map((team) => ({
            value: teamValue(team),
            label: (
              <span className="inline-flex items-center gap-1.5">
                {team.faction ? <FactionFlag faction={team.faction} className="h-3 w-5" /> : null}
                <span className="max-w-24 truncate" title={team.name ?? undefined}>
                  {shortTeamName(team.name, team.team_id)}
                </span>
                <span className="tabular-nums text-ink-3">{team.player_count}</span>
              </span>
            ),
          }))}
        />
      ) : null}
      <SearchField
        value={query}
        delay={0}
        onCommit={setQuery}
        label="Поиск игрока"
        placeholder="Ник"
        clearLabel="Очистить поиск"
      />
      <div className="max-h-[calc(100dvh-16rem)] overflow-y-auto rounded-ctl border border-line">
        {squads.length === 0 ? (
          <p className="px-3 py-6 text-center text-sm text-ink-3">
            {query.trim() ? 'Никого с таким ником нет' : 'В этой команде пока никого нет'}
          </p>
        ) : (
          squads.map((group) => (
            <section key={`${group.team_id}:${group.squad_id}`}>
              <div className="sticky top-0 z-10 flex items-center gap-2 border-b border-line bg-raised px-3 py-2 text-sm">
                <span className="min-w-0 flex-1 truncate font-medium text-ink-2">
                  {group.squad_id == null
                    ? 'Без отряда'
                    : `${group.name ?? `Отряд ${squadLabel(group.squad_id)}`} ${group.players.length}/9`}
                </span>
                <button
                  type="button"
                  // 40×40 на касании; отрицательный отступ держит высоту липкой шапки отряда.
                  className="rounded-ctl px-2 py-1 text-ink-2 pointer-coarse:-my-2 pointer-coarse:min-h-10 pointer-coarse:min-w-10"
                  aria-label={`Действия отряда: ${group.name ?? squadLabel(group.squad_id)}`}
                  onClick={() => setSquad(group)}
                >
                  ···
                </button>
              </div>
              <ul>
                {group.players.map((entry) => (
                  <PlayerLine
                    key={entry.eos_id}
                    player={entry}
                    marks={
                      entry.player_id ? (rowProps.marksByPlayer.get(entry.player_id) ?? []) : []
                    }
                    onOpen={() => setPlayer(entry)}
                  />
                ))}
              </ul>
            </section>
          ))
        )}
      </div>
      <PlayerActionSheet
        player={player}
        rowProps={rowProps}
        onClose={() => setPlayer(null)}
        onOpenCard={onOpenCard}
      />
      <SquadActionSheet group={squad} rowProps={rowProps} onClose={() => setSquad(null)} />
    </div>
  );
}

function PlayerLine({
  player,
  marks,
  onOpen,
}: {
  player: RosterPlayer;
  marks: readonly RosterMark[];
  onOpen: () => void;
}) {
  const tint = rosterRowTint(marks, player.violation_count);
  const kit = kitLabel(player.role);
  return (
    <li className={`border-b border-line last:border-b-0 ${tint}`}>
      <button
        type="button"
        onClick={onOpen}
        className="flex h-12 w-full items-center gap-2 px-3 text-left"
      >
        {player.is_leader ? (
          <LeaderCrown />
        ) : player.squad_crown ? (
          <SquadCrown crown={player.squad_crown} />
        ) : (
          <span className="w-4 shrink-0" />
        )}
        <KitBadge role={player.role} kit={kit} />
        <span
          className="min-w-0 flex-1 truncate text-sm font-medium text-ink"
          style={player.panel_role ? { color: player.panel_role.color } : undefined}
        >
          {player.name}
        </span>
        <PlayerMarks marks={marks} />
        {isNewPlayer(player.played_seconds) ? (
          <Badge tone="accent" size="sm">
            новичок
          </Badge>
        ) : null}
        <span className="shrink-0 text-xs tabular-nums text-ink-3">
          <TimeOnServer firstSeenAt={player.first_seen_at} />
        </span>
      </button>
    </li>
  );
}
