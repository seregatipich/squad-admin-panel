'use client';

import {
  PlayerIdentity,
  PlayerMarks,
  PlayerQuickActions,
  PlayerSelectBox,
  type RosterRowsProps,
  type RosterTeam,
  rosterRowTint,
  SquadGroupBar,
  TeamRosterFrame,
  TimeOnServer,
} from './RosterTeams';
import type { SquadGroup } from './roster-format';

/**
 * Телефонный ростер: те же команды, отряды и действия, что в таблице, но
 * карточками. Таблица с фиксированными колонками на узком экране режет ник.
 */
export function RosterMobile({
  team,
  ...rowProps
}: RosterRowsProps & {
  team: RosterTeam;
}) {
  return (
    <TeamRosterFrame team={team}>
      {team.squads.length === 0 ? (
        <p className="px-3 py-4 text-center text-xs text-ink-3">В этой команде пока никого нет</p>
      ) : (
        <ul>
          {team.squads.map((group) => (
            <MobileSquad key={`${group.team_id}:${group.squad_id}`} group={group} {...rowProps} />
          ))}
        </ul>
      )}
    </TeamRosterFrame>
  );
}

function MobileSquad({
  group,
  ...rowProps
}: RosterRowsProps & {
  group: SquadGroup;
}) {
  return (
    <li className="border-b border-line last:border-b-0">
      <div className="bg-raised px-3 py-2.5 text-sm font-semibold text-ink-2">
        <SquadGroupBar group={group} {...rowProps} />
      </div>
      <ul>
        {group.players.map((player) => {
          const marks = player.player_id
            ? (rowProps.marksByPlayer.get(player.player_id) ?? [])
            : [];
          const tint = rosterRowTint(marks, player.violation_count);
          return (
            <li key={player.eos_id} className={`border-t border-line px-3 py-2 ${tint}`}>
              <div className="flex items-start gap-2">
                {rowProps.canBulk ? (
                  <PlayerSelectBox
                    player={player}
                    checked={player.player_id !== null && rowProps.selected.has(player.player_id)}
                    onToggleSelected={rowProps.onToggleSelected}
                  />
                ) : null}
                <div className="min-w-0 flex-1">
                  <PlayerIdentity
                    player={player}
                    onOpenPlayer={rowProps.onOpenPlayer}
                    onPrefetchPlayer={rowProps.onPrefetchPlayer}
                  />
                  <p className="mt-1 flex flex-wrap items-center gap-2 text-[13px] text-ink-3">
                    <span className="tabular-nums">
                      <TimeOnServer firstSeenAt={player.first_seen_at} />
                    </span>
                    <PlayerMarks marks={marks} />
                  </p>
                </div>
              </div>
              <div className="mt-2 flex flex-wrap items-center gap-1">
                <PlayerQuickActions
                  player={player}
                  serverId={rowProps.serverId}
                  serverName={rowProps.serverName}
                  canChat={rowProps.canChat}
                  abilities={rowProps.abilities}
                  onQuickAction={rowProps.onQuickAction}
                  marks={marks}
                  showMarks={false}
                  buttonSize="md"
                />
              </div>
            </li>
          );
        })}
      </ul>
    </li>
  );
}
