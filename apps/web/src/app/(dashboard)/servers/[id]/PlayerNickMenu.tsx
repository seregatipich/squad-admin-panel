'use client';
import { useEffect, useState } from 'react';
import { roleTextColor } from '@/components/RoleIcon';
import { Menu, type MenuItem } from '@/components/ui';
import type { RosterPlayer } from './roster-format';

const NOTICE_VISIBLE_MS = 2500;

const NICK_CLASS =
  'min-w-[10rem] flex-1 text-left text-[17px] font-medium break-words text-ink transition-colors hover:brightness-125';

/** The Clipboard API exists only in secure contexts; elsewhere the nickname keeps opening the card. */
const canCopyToClipboard = () => typeof navigator.clipboard?.writeText === 'function';

/**
 * Nickname cell of a roster row.
 *
 * With a clipboard available the nickname opens a menu: copy the EOS ID, copy the Steam ID (when the
 * roster has one) and open the player card. The panel is portalled so the roster table cannot clip
 * it. Without a clipboard the nickname is the plain button it used to be and opens the card at once.
 * The outcome of a copy is announced in an `<output>` (a live `status` region) next to the nickname.
 *
 * @param player Roster entry of the row.
 * @param identity Tooltip text with the player's identifiers.
 * @param onOpenPlayer Opens the player card.
 * @param onPrefetch Warms the card's data on hover or focus.
 */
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
  const [open, setOpen] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    if (notice === null) return;
    const timer = setTimeout(() => setNotice(null), NOTICE_VISIBLE_MS);
    return () => clearTimeout(timer);
  }, [notice]);

  async function copy(label: string, text: string) {
    try {
      await navigator.clipboard.writeText(text);
      setNotice(`${label} скопирован`);
    } catch {
      setNotice('Не удалось скопировать: браузер не дал доступ к буферу обмена');
    }
  }

  const nameStyle = player.panel_role ? roleTextColor(player.panel_role.color) : undefined;

  if (!canCopyToClipboard()) {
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

  const steamId = player.steam_id64;
  const items: MenuItem[] = [
    {
      kind: 'action',
      label: 'Скопировать EOS ID',
      onSelect: () => void copy('EOS ID', player.eos_id),
    },
    ...(steamId
      ? [
          {
            kind: 'action' as const,
            label: 'Скопировать Steam ID',
            onSelect: () => void copy('Steam ID', steamId),
          },
        ]
      : []),
    { kind: 'action', label: 'Открыть карточку', onSelect: () => onOpenPlayer(player) },
  ];

  return (
    <>
      <Menu
        trigger={{
          label: player.name,
          className: NICK_CLASS,
          ...(nameStyle ? { style: nameStyle } : {}),
          ...(identity ? { title: identity } : {}),
          ...(onPrefetch ? { onPointerEnter: onPrefetch, onFocus: onPrefetch } : {}),
        }}
        items={items}
        open={open}
        onOpenChange={setOpen}
        portal
      />
      <output className="shrink-0 truncate text-2xs text-ink-3">{notice}</output>
    </>
  );
}
