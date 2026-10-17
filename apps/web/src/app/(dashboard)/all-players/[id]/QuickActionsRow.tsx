'use client';

import { useEffect, useState } from 'react';
import { BanIcon, Button, LogoutIcon, WarningIcon } from '@/components/ui';
import { apiFetch } from '@/lib/api';
import { describeLoadError } from '@/lib/load-error';
import { invalidateReadCache } from '@/lib/read-cache';
import {
  QuickModerationDialog,
  type QuickRequest,
  quickAbilities,
} from '../../servers/[id]/QuickModerationDialog';

interface PresenceResponse {
  sessions?: Array<{
    server_id: string | null;
    server_name: string | null;
    disconnected_at: string | null;
  }>;
}

/**
 * Быстрые действия в шапке карточки игрока: предупредить, кикнуть, забанить, забанить ник.
 * Варн/кик/бан идут по RCON и привязаны к серверу, поэтому диалог открывается только при
 * открытой сессии (presence по `player:view`); для оффлайн-игрока — пояснение, а сбой самого
 * запроса presence отличается от «оффлайн» и предлагает повторить. Бан по нику серверу не
 * нужен и доступен при `squad_permissions: ban`.
 */
export function QuickActionsRow({
  playerId,
  name,
  permissions,
  canBanNick,
  onBanNick,
}: {
  playerId: string;
  name: string;
  /** Панельные ключи из `GET /api/v1/me` (`mod:warn`, `mod:kick`, `mod:ban_*`). */
  permissions: readonly string[];
  canBanNick: boolean;
  /** Открывает BannedNameRuleModal со свежим ником игрока. */
  onBanNick: () => void;
}) {
  const [dialog, setDialog] = useState<{
    request: QuickRequest;
    serverId: string;
    serverName: string | null;
  } | null>(null);
  const [offlineNote, setOfflineNote] = useState(false);
  const [presenceError, setPresenceError] = useState<{
    text: string;
    retry: () => void;
  } | null>(null);
  const abilities = quickAbilities(permissions);

  // Пояснение «игрок оффлайн» гаснет само — иначе висит в шапке вечно.
  useEffect(() => {
    if (!offlineNote) return;
    const timer = setTimeout(() => setOfflineNote(false), 4000);
    return () => clearTimeout(timer);
  }, [offlineNote]);

  /** Сервер открытой сессии — единственное место, куда можно отправить варн/кик/бан по RCON. */
  async function openAction(action: QuickRequest['action'], banSubject?: 'nick') {
    setOfflineNote(false);
    setPresenceError(null);
    let presence: PresenceResponse;
    try {
      presence = await apiFetch<PresenceResponse>(`/api/v1/players/${playerId}/presence`);
    } catch (err) {
      setPresenceError({
        text: `Не удалось определить, на сервере ли игрок. ${describeLoadError(err)}`,
        retry: () => void openAction(action, banSubject),
      });
      return;
    }
    const openSession = presence.sessions?.find((s) => s.disconnected_at === null);
    const serverId = openSession?.server_id;
    if (!openSession || !serverId) {
      // Бан по нику живёт как name-ban-правило и без сессии; пояснение только для действий, которым нужен сервер.
      if (action === 'ban' && banSubject === 'nick' && canBanNick) {
        onBanNick();
        return;
      }
      setOfflineNote(true);
      return;
    }
    setDialog({
      request: { action, target: { playerId, name }, ...(banSubject ? { banSubject } : {}) },
      serverId,
      serverName: openSession.server_name,
    });
  }

  const hasActions = abilities.warn || abilities.kick || abilities.ban || canBanNick;
  if (!hasActions) return null;

  return (
    <>
      <span className="contents">
        {abilities.warn ? (
          <Button size="lg" variant="warning" onClick={() => void openAction('warn')}>
            <WarningIcon className="size-4" />
            Предупредить
          </Button>
        ) : null}
        {abilities.kick ? (
          <Button
            size="lg"
            variant="secondary"
            className="border-warn/70 text-warn-ink hover:bg-warn/15"
            onClick={() => void openAction('kick')}
          >
            <LogoutIcon className="size-4" />
            Кикнуть
          </Button>
        ) : null}
        {abilities.ban ? (
          <Button size="lg" variant="dangerSolid" onClick={() => void openAction('ban')}>
            <BanIcon className="size-4" />
            Забанить
          </Button>
        ) : null}
        {canBanNick ? (
          <Button
            size="lg"
            variant="destructive"
            onClick={() => (abilities.ban ? void openAction('ban', 'nick') : onBanNick())}
          >
            <BanIcon className="size-4" />
            Забанить ник
          </Button>
        ) : null}
      </span>
      {offlineNote ? (
        <span className="col-span-full text-xs text-warn-ink">
          Игрок сейчас оффлайн — действие через RCON недоступно.
        </span>
      ) : null}
      {presenceError ? (
        <span className="col-span-full flex items-center gap-2 text-xs text-crit">
          {presenceError.text}
          <Button size="sm" onClick={presenceError.retry}>
            Повторить
          </Button>
        </span>
      ) : null}
      {dialog ? (
        <QuickModerationDialog
          serverId={dialog.serverId}
          {...(dialog.serverName ? { serverName: dialog.serverName } : {})}
          request={dialog.request}
          permissions={permissions}
          onClose={() => setDialog(null)}
          onApplied={() => {
            // Действие дописывает журнал модерации игрока — убираем его из кэша чтений.
            invalidateReadCache(`/api/v1/players/${playerId}`);
            setDialog(null);
          }}
        />
      ) : null}
    </>
  );
}
