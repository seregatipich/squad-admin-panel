'use client';

import { DirectMessageButton } from '@/components/DirectMessageModal';
import { BottomSheet, Button } from '@/components/ui';
import type { QuickRequest } from '../../QuickModerationDialog';
import { SELF_ACTION_HINT } from '../../quick-abilities';
import type { RosterRowsProps } from '../../RosterTeams';
import { TimeOnServer } from '../../RosterTeams';
import type { RosterPlayer } from '../../roster-format';
import { kitLabel, squadLabel, teamLabel } from '../../roster-format';
import type { SquadActionRequest } from '../../SquadActionDialog';

async function copyText(value: string) {
  try {
    await navigator.clipboard.writeText(value);
  } catch {
    // Буфер обмена может быть закрыт вне жеста или в небезопасном контексте.
  }
}

/**
 * Действия над игроком на телефоне. Строка состава остаётся в одну линию,
 * а предупреждение, кик и бан живут здесь, крупными кнопками.
 */
export function PlayerActionSheet({
  player,
  rowProps,
  onClose,
  onOpenCard,
}: {
  player: RosterPlayer | null;
  rowProps: RosterRowsProps;
  onClose: () => void;
  onOpenCard: (player: RosterPlayer) => void;
}) {
  const target = player?.player_id ? { playerId: player.player_id, name: player.name } : null;
  const teamId = player?.team_id ?? null;
  const squadId = player?.squad_id ?? null;
  const canMove = rowProps.canSquadActions && teamId !== null;
  const role = player ? kitLabel(player.role) : null;

  function act(request: QuickRequest) {
    onClose();
    rowProps.onQuickAction(request);
  }

  function squad(request: SquadActionRequest) {
    onClose();
    rowProps.onSquadAction(request);
  }

  return (
    <BottomSheet
      open={player !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={player?.name ?? 'Игрок'}
      description={
        player
          ? [
              role,
              teamId != null ? `Команда ${teamLabel(teamId)}` : null,
              squadId != null ? `Отряд ${squadLabel(squadId)}` : null,
            ]
              .filter((part) => part != null)
              .join(' · ')
          : undefined
      }
    >
      {player ? (
        <div className="space-y-3 pb-2">
          <p className="text-sm text-ink-3">
            На сервере <TimeOnServer firstSeenAt={player.first_seen_at} />
          </p>
          <div className="grid grid-cols-2 gap-2">
            {target && rowProps.abilities.warn ? (
              <Button
                className="whitespace-normal!"
                disabled={player.is_self === true}
                title={player.is_self ? SELF_ACTION_HINT : undefined}
                onClick={() => act({ action: 'warn', target })}
              >
                Предупредить
              </Button>
            ) : null}
            {target && rowProps.abilities.kick ? (
              <Button
                className="whitespace-normal!"
                disabled={player.is_self === true}
                title={player.is_self ? SELF_ACTION_HINT : undefined}
                onClick={() => act({ action: 'kick', target })}
              >
                Кикнуть
              </Button>
            ) : null}
            {target && rowProps.abilities.ban ? (
              <Button
                variant="destructive"
                className="whitespace-normal!"
                disabled={player.is_self === true}
                title={player.is_self ? SELF_ACTION_HINT : undefined}
                onClick={() => act({ action: 'ban', target })}
              >
                Забанить
              </Button>
            ) : null}
            {canMove ? (
              <Button
                className="whitespace-normal!"
                onClick={() =>
                  squad({
                    kind: 'team-change',
                    serverId: rowProps.serverId,
                    player: { eosId: player.eos_id, name: player.name, teamId: teamId },
                  })
                }
              >
                Перекинуть
              </Button>
            ) : null}
            {canMove && squadId !== null ? (
              <Button
                className="whitespace-normal!"
                onClick={() =>
                  squad({
                    kind: 'remove-from-squad',
                    serverId: rowProps.serverId,
                    player: {
                      eosId: player.eos_id,
                      name: player.name,
                      teamId: teamId,
                      squadId,
                    },
                  })
                }
              >
                Убрать из отряда
              </Button>
            ) : null}
            <DirectMessageButton
              playerId={player.player_id}
              name={player.name}
              canChat={rowProps.canChat}
              serverId={rowProps.serverId}
              {...(rowProps.serverName ? { serverName: rowProps.serverName } : {})}
              buttonSize="md"
            />
          </div>
          <div className="flex flex-col gap-1">
            <Button
              variant="ghost"
              onClick={() => {
                onClose();
                onOpenCard(player);
              }}
            >
              Открыть карточку
            </Button>
            {player.steam_id64 ? (
              <Button variant="ghost" onClick={() => void copyText(player.steam_id64 as string)}>
                Скопировать Steam ID
              </Button>
            ) : null}
            {player.eos_id ? (
              <Button variant="ghost" onClick={() => void copyText(player.eos_id)}>
                Скопировать EOS ID
              </Button>
            ) : null}
          </div>
        </div>
      ) : null}
    </BottomSheet>
  );
}
