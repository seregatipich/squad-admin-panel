import { useState } from 'react';
import {
  Button,
  formatClock,
  GroupedList,
  GroupedRow,
  InlineBanner,
  Select,
} from '@/components/ui';
import { apiFetch } from '@/lib/api';
import { hasPermission, useMe } from '@/lib/me-context';
import { describeSettingsError } from './helpers';

/** Длительности паузы: до 4 часов, как жёсткий предел API (`RCON_PAUSE_MAX_MINUTES`). */
const PAUSE_OPTIONS: ReadonlyArray<{ minutes: number; label: string }> = [
  { minutes: 15, label: '15 минут' },
  { minutes: 30, label: '30 минут' },
  { minutes: 60, label: '1 час' },
  { minutes: 120, label: '2 часа' },
  { minutes: 240, label: '4 часа' },
];

const DEFAULT_MINUTES = 30;

/**
 * Пауза RCON-подключения панели к серверу. Нужна, когда на хосте разрешено одно RCON-соединение,
 * а ему нужен другой клиент: пока пауза идёт, панель не подключается и не вытесняет его. Возобновить
 * можно в любой момент кнопкой на странице сервера. Привязана к праву `manageserver` и
 * панельному `server:rcon_pause` и скрыта без них.
 */
export function RconPauseSection({ serverId }: { serverId: string }) {
  const { me } = useMe();
  const allowed =
    (me?.squad_permissions?.includes('manageserver') ?? false) &&
    hasPermission(me, 'server:rcon_pause');
  const [minutes, setMinutes] = useState(DEFAULT_MINUTES);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pausedUntil, setPausedUntil] = useState<string | null>(null);

  async function pause() {
    setBusy(true);
    setError(null);
    try {
      const stored = await apiFetch<{ until: string }>(`/api/v1/servers/${serverId}/rcon-pause`, {
        method: 'PUT',
        json: { minutes },
      });
      setPausedUntil(stored.until);
    } catch (e) {
      setError(describeSettingsError(e));
    } finally {
      setBusy(false);
    }
  }

  if (!allowed) return null;

  return (
    <div className="space-y-3">
      {error ? <InlineBanner tone="crit" title={error} /> : null}
      {pausedUntil ? (
        <InlineBanner
          tone="warn"
          title={`RCON приостановлен до ${formatClock(pausedUntil) ?? '—'}`}
          description="Возобновить можно на странице сервера."
        />
      ) : null}
      <GroupedList
        title="Пауза RCON"
        footnote="Панель отключается от сервера и не подключается заново до конца паузы. Чат за это время не архивируется, список игроков пуст, команды из панели не отправляются."
      >
        <GroupedRow
          label="Приостановить на"
          control={
            <div className="flex items-center gap-2">
              <Select
                aria-label="Длительность паузы RCON"
                value={String(minutes)}
                onChange={(e) => setMinutes(Number(e.target.value))}
              >
                {PAUSE_OPTIONS.map((option) => (
                  <option key={option.minutes} value={option.minutes}>
                    {option.label}
                  </option>
                ))}
              </Select>
              <Button variant="primary" loading={busy} onClick={() => void pause()}>
                Приостановить RCON
              </Button>
            </div>
          }
        />
      </GroupedList>
    </div>
  );
}
