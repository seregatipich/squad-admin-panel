'use client';

import { MoreHorizontalIcon } from 'lucide-react';
import { useMemo, useState } from 'react';
import type { BulkModerationTarget } from '@/components/BulkModerationModal';
import { DirectMessageModal } from '@/components/DirectMessageModal';
import { BanIcon, ChatIcon, LogoutIcon, Menu, type MenuItem, WarningIcon } from '@/components/ui';
import type { QuickRequest, quickAbilities } from './QuickModerationDialog';
import { SELF_ACTION_HINT } from './quick-abilities';
import type { RosterPlayer } from './roster-format';

export function buildPlayerActionMenuItems({
  player,
  abilities,
  onQuickAction,
  onMessage,
}: {
  player: RosterPlayer;
  abilities: ReturnType<typeof quickAbilities>;
  onQuickAction: (request: QuickRequest) => void;
  onMessage: () => void;
}): MenuItem[] {
  const target: BulkModerationTarget | null = player.player_id
    ? { playerId: player.player_id, name: player.name }
    : null;
  if (!target) return [];

  const items: MenuItem[] = [];
  if (abilities.warn) {
    items.push({
      kind: 'action',
      label: 'Предупредить',
      ...(player.is_self ? { disabled: true, hint: SELF_ACTION_HINT } : {}),
      icon: <WarningIcon className="size-4" />,
      onSelect: () => onQuickAction({ action: 'warn', target }),
    });
  }
  if (abilities.kick) {
    items.push({
      kind: 'action',
      label: 'Кикнуть',
      ...(player.is_self ? { disabled: true, hint: SELF_ACTION_HINT } : {}),
      icon: <LogoutIcon className="size-4" />,
      onSelect: () => onQuickAction({ action: 'kick', target }),
    });
  }
  if (abilities.ban) {
    items.push({
      kind: 'action',
      label: 'Забанить',
      ...(player.is_self ? { disabled: true, hint: SELF_ACTION_HINT } : {}),
      tone: 'destructive',
      icon: <BanIcon className="size-4" />,
      onSelect: () => onQuickAction({ action: 'ban', target }),
    });
  }
  if (items.length > 0) {
    items.push({ kind: 'separator' });
  }
  items.push({
    kind: 'action',
    label: 'Сообщение',
    icon: <ChatIcon className="size-4" />,
    onSelect: onMessage,
  });
  return items;
}

/**
 * Компактное меню действий в строке таблицы ростера: «⋯» и то же меню по ПКМ на строке.
 */
export function PlayerRosterActionsMenu({
  player,
  serverId,
  serverName,
  canChat,
  abilities,
  onQuickAction,
  open,
  onOpenChange,
}: {
  player: RosterPlayer;
  serverId: string;
  serverName: string | undefined;
  canChat: boolean;
  abilities: ReturnType<typeof quickAbilities>;
  onQuickAction: (request: QuickRequest) => void;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const [dmOpen, setDmOpen] = useState(false);
  const items = useMemo(() => {
    const moderation = buildPlayerActionMenuItems({
      player,
      abilities,
      onQuickAction,
      onMessage: () => setDmOpen(true),
    });
    if (!canChat) {
      return moderation.filter((item) => item.kind !== 'action' || item.label !== 'Сообщение');
    }
    return moderation;
  }, [player, abilities, onQuickAction, canChat]);

  if (items.length === 0) return null;

  const menuLabel = `Действия: ${player.name}`;

  return (
    <>
      <Menu
        portal
        align="end"
        open={open}
        onOpenChange={onOpenChange}
        trigger={{
          className:
            'inline-flex size-7 shrink-0 items-center justify-center rounded-ctl text-ink-3 opacity-45 transition-opacity hover:bg-raised hover:text-ink group-hover:opacity-100 group-focus-within:opacity-100',
          label: <MoreHorizontalIcon className="size-4" aria-hidden="true" />,
          ariaLabel: menuLabel,
          title: menuLabel,
        }}
        items={items}
      />
      {player.player_id && canChat ? (
        <DirectMessageModal
          target={
            dmOpen
              ? {
                  serverId,
                  ...(serverName ? { serverName } : {}),
                  playerId: player.player_id,
                  playerName: player.name,
                }
              : null
          }
          onOpenChange={setDmOpen}
        />
      ) : null}
    </>
  );
}
