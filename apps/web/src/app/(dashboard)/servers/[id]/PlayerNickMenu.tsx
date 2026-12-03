'use client';

import { roleTextColor } from '@/components/RoleIcon';
import type { RosterPlayer } from './roster-format';

const NICK_CLASS =
  'min-w-[10rem] flex-1 text-left text-[17px] font-medium break-words text-ink transition-colors hover:brightness-125';

/** Кнопка-ник в строке ростера: открывает карточку игрока. */
export function PlayerNickMenu({
  player,
  identity,
  onOpenPlayer,
  onPrefetch,
}: {
  player: RosterPlayer;
  identity?: string;
  onOpenPlayer: (player: RosterPlayer) => void;
  onPrefetch?: () => void;
}) {
  const nameStyle = player.panel_role ? roleTextColor(player.panel_role.color) : undefined;

  return (
    <button
      type="button"
      className={NICK_CLASS}
      style={nameStyle}
      title={identity}
      onPointerEnter={onPrefetch}
      onFocus={onPrefetch}
      onClick={() => onOpenPlayer(player)}
    >
      {player.name}
    </button>
  );
}
