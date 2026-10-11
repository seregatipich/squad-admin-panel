'use client';

import { useCallback, useState } from 'react';
import { Card, CloseIcon, IconButton } from '@/components/ui';
import type { LiveEvent } from '@/lib/live-bus';
import { useLiveSubscription } from '@/lib/use-live-bus';

type AlertTriggeredEvent = Extract<LiveEvent, { type: 'alert.triggered' }>;

interface SeedNotification {
  /** Один и тот же сервер и вид события — одна карточка: повтор заменяет прежнюю. */
  key: string;
  message: string;
  serverName: string;
  joinLink: string;
}

/** Сколько карточек живёт одновременно; при переполнении уходит самая старая. */
const MAX_NOTIFICATIONS = 5;

const STEAM_JOIN_LINK = /^steam:\/\/connect\/\S+:\d{1,5}$/;

function readSeedNotification(event: AlertTriggeredEvent): SeedNotification | null {
  const { data } = event;
  if (data.channel !== 'webpush') return null;
  if (data.event_kind !== 'seed.call_sent' && data.event_kind !== 'server.seeding_started') {
    return null;
  }
  if (typeof data.server_name !== 'string' || data.server_name.length === 0) return null;
  if (typeof data.join_link !== 'string' || !STEAM_JOIN_LINK.test(data.join_link)) return null;

  return {
    key: `${data.event_kind}:${data.server_name}`,
    message:
      typeof data.message === 'string' && data.message.length > 0 ? data.message : 'Нужен сид',
    serverName: data.server_name,
    joinLink: data.join_link,
  };
}

/**
 * Shows recipient-scoped seed alerts delivered over the panel live bus.
 * Несколько тревог подряд ложатся стопкой (не больше {@link MAX_NOTIFICATIONS}),
 * повторная тревога по тому же серверу заменяет свою карточку, а не плодит новую.
 *
 * Позицию задаёт общая область `ToastRegion` в layout панели; уведомление
 * возвращает себе перехват указателя через `pointer-events-auto`.
 */
export function SeedNotificationToast() {
  const [notifications, setNotifications] = useState<SeedNotification[]>([]);

  const onAlert = useCallback((event: AlertTriggeredEvent) => {
    const next = readSeedNotification(event);
    if (!next) return;
    setNotifications((prev) =>
      [...prev.filter((entry) => entry.key !== next.key), next].slice(-MAX_NOTIFICATIONS),
    );
  }, []);
  useLiveSubscription('alert.triggered', onAlert);

  return notifications.map((notification) => (
    <output key={notification.key} className="pointer-events-auto block w-80">
      <Card>
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="text-[13px] font-semibold text-ink">{notification.message}</p>
            <p className="mt-1 text-xs text-ink-3">{notification.serverName}</p>
          </div>
          <IconButton
            icon={<CloseIcon />}
            label="Закрыть уведомление"
            onClick={() =>
              setNotifications((prev) => prev.filter((entry) => entry.key !== notification.key))
            }
            className="-mr-1 -mt-1 shrink-0"
          />
        </div>
        {/* Не `ButtonLink`: `steam://` — передача адреса игре, а не навигация
            внутри панели, и маршрутизатору Next такой адрес отдавать нечего. */}
        <a
          href={notification.joinLink}
          className="mt-3 inline-flex h-8 items-center justify-center rounded-ctl bg-accent px-3 text-xs font-medium text-bg no-underline transition-colors duration-150 hover:brightness-110"
        >
          Подключиться
        </a>
      </Card>
    </output>
  ));
}
