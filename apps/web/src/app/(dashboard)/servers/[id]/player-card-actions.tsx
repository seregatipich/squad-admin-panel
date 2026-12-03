'use client';
import { useState } from 'react';
import { BannedNameRuleModal } from '@/components/BannedNameRuleModal';
import type { BulkModerationTarget } from '@/components/BulkModerationModal';
import {
  BanIcon,
  Button,
  ChatIcon,
  InlineBanner,
  LogoutIcon,
  UsersIcon,
  WarningIcon,
} from '@/components/ui';
import type { QuickRequest, quickAbilities } from './QuickModerationDialog';
import { SELF_ACTION_HINT } from './quick-abilities';
import type { RosterPlayer } from './roster-format';
import type { SquadActionRequest } from './SquadActionDialog';

const ACTION_BUTTON =
  'h-auto min-h-11 min-w-0 justify-start gap-2.5 whitespace-normal! px-3 py-2 text-left text-sm';

/** Действия модерации — крупными кнопками сразу под шапкой. */
export function PlayerActions({
  player,
  serverId,
  abilities,
  canChat,
  canBanNick,
  canSquadActions,
  showUnban,
  onSquadAction,
  onQuickAction,
  onMessage,
  onUnban,
}: {
  player: RosterPlayer;
  serverId: string;
  abilities: ReturnType<typeof quickAbilities>;
  canChat: boolean;
  canBanNick: boolean;
  canSquadActions: boolean;
  showUnban: boolean;
  onSquadAction: ((request: SquadActionRequest) => void) | undefined;
  onQuickAction: (request: QuickRequest) => void;
  onMessage: (player: RosterPlayer) => void;
  onUnban: () => void;
}) {
  const target: BulkModerationTarget | null = player.player_id
    ? { playerId: player.player_id, name: player.name }
    : null;
  // Действие уходит с командой и отрядом, показанными на карточке; API откажет, если ростер уже другой.
  const teamId = player.team_id;
  const canMovePlayer = canSquadActions && onSquadAction !== undefined && teamId !== null;
  const hasActions =
    abilities.warn || abilities.kick || abilities.ban || canChat || showUnban || canMovePlayer;

  if (!target || !hasActions) return <NoActionsBanner hasTarget={target !== null} />;

  return (
    <div className="grid min-w-0 grid-cols-1 gap-2 min-[480px]:grid-cols-2">
      <ModerationButtons
        player={player}
        target={target}
        abilities={abilities}
        canChat={canChat}
        canBanNick={canBanNick}
        onQuickAction={onQuickAction}
        onMessage={onMessage}
      />
      {canMovePlayer ? (
        <SquadButtons
          player={player}
          serverId={serverId}
          teamId={teamId}
          onSquadAction={onSquadAction}
        />
      ) : null}
      {showUnban ? (
        <Button variant="success" fullWidth className={ACTION_BUTTON} onClick={onUnban}>
          <LogoutIcon className="size-4 shrink-0 rotate-180" />
          Разбанить
        </Button>
      ) : null}
    </div>
  );
}

function NoActionsBanner({ hasTarget }: { hasTarget: boolean }) {
  return (
    <InlineBanner
      tone="warn"
      title={hasTarget ? 'Нет доступных действий' : 'Действия недоступны'}
      description={
        hasTarget
          ? 'У вашей роли нет прав на действия с игроками.'
          : 'Игрок ещё не сопоставлен с профилем панели.'
      }
    />
  );
}

/** Предупреждение, кик, сообщение и баны: всё уходит выше в `QuickModerationDialog` и обратно в ростер. */
function ModerationButtons({
  player,
  target,
  abilities,
  canChat,
  canBanNick,
  onQuickAction,
  onMessage,
}: {
  player: RosterPlayer;
  target: BulkModerationTarget;
  abilities: ReturnType<typeof quickAbilities>;
  canChat: boolean;
  canBanNick: boolean;
  onQuickAction: (request: QuickRequest) => void;
  onMessage: (player: RosterPlayer) => void;
}) {
  // Бан ника — правило `POST /banned-names` (точное совпадение), а не бан игрока: в
  // `POST /moderation/bulk` банов по нику нет.
  const [nickBanOpen, setNickBanOpen] = useState(false);
  // Kick, warn, ban and a nick ban are not offered against the operator's own row (as in the roster
  // menu); a message to yourself stays available.
  const selfProps =
    player.is_self === true ? ({ disabled: true, title: SELF_ACTION_HINT } as const) : {};
  return (
    <>
      {abilities.warn ? (
        <Button
          fullWidth
          className={ACTION_BUTTON}
          {...selfProps}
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
          {...selfProps}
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
          {...selfProps}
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
          {...selfProps}
          onClick={() => setNickBanOpen(true)}
        >
          <BanIcon className="size-4 shrink-0" />
          Забанить по нику
        </Button>
      ) : null}
      {canBanNick ? (
        <BannedNameRuleModal
          open={nickBanOpen}
          initial={{ pattern: player.name, match_type: 'exact' }}
          onClose={() => setNickBanOpen(false)}
          onSaved={() => setNickBanOpen(false)}
        />
      ) : null}
    </>
  );
}

function SquadButtons({
  player,
  serverId,
  teamId,
  onSquadAction,
}: {
  player: RosterPlayer;
  serverId: string;
  teamId: number;
  onSquadAction: (request: SquadActionRequest) => void;
}) {
  const squadId = player.squad_id;
  return (
    <>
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
      {squadId !== null ? (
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
    </>
  );
}
