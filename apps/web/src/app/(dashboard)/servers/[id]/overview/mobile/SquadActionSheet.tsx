'use client';

import { BottomSheet, Button } from '@/components/ui';
import type { RosterRowsProps } from '../../RosterTeams';
import { type SquadGroup, squadLabel, teamLabel } from '../../roster-format';

/** Сообщение отряду и роспуск — из шапки отряда, а не отдельными иконками в каждой строке. */
export function SquadActionSheet({
  group,
  rowProps,
  onClose,
}: {
  group: SquadGroup | null;
  rowProps: RosterRowsProps;
  onClose: () => void;
}) {
  const messageable =
    group != null && rowProps.canChat && group.team_id != null && group.squad_id != null;
  const disbandable =
    group != null &&
    rowProps.canSquadActions &&
    group.team_id != null &&
    group.squad_id != null &&
    group.name !== null;
  const title =
    group == null
      ? 'Отряд'
      : group.squad_id == null
        ? 'Без отряда'
        : (group.name ?? `Отряд ${squadLabel(group.squad_id)}`);
  const label =
    group?.squad_id != null
      ? `Команда ${teamLabel(group.team_id)} · Отряд ${squadLabel(group.squad_id)}${
          group.name ? ` «${group.name}»` : ''
        }`
      : 'Отряд';

  return (
    <BottomSheet
      open={group !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={title}
    >
      {group ? (
        <div className="flex flex-col gap-2 pb-2">
          {messageable ? (
            <Button
              onClick={() => {
                onClose();
                rowProps.onMessageSquad({
                  serverId: rowProps.serverId,
                  serverName: rowProps.serverName ?? null,
                  teamId: group.team_id as number,
                  squadId: group.squad_id as number,
                  label,
                  leaderName: group.leader?.name ?? null,
                });
              }}
            >
              Сообщение отряду
            </Button>
          ) : null}
          {disbandable ? (
            <Button
              variant="destructive"
              onClick={() => {
                onClose();
                rowProps.onSquadAction({
                  kind: 'disband',
                  serverId: rowProps.serverId,
                  squad: {
                    teamId: group.team_id as number,
                    squadId: group.squad_id as number,
                    name: group.name as string,
                    creatorEosId: group.creator_eos_id,
                    memberCount: group.players.length,
                  },
                });
              }}
            >
              Распустить отряд
            </Button>
          ) : null}
          {!messageable && !disbandable ? (
            <p className="text-sm text-ink-3">Для этого отряда действий нет.</p>
          ) : null}
        </div>
      ) : null}
    </BottomSheet>
  );
}
