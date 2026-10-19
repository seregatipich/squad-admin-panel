'use client';
import {
  ButtonLink,
  Card,
  EmptyState,
  formatRelative,
  InlineBanner,
  type RelativeLabels,
} from '@/components/ui';
import { useClock } from '@/lib/use-clock';

/** После этого срока копия считается устаревшей: таймер на хосте шлёт её раз в 2 минуты. */
export const SNAPSHOT_STALE_MS = 30 * 60 * 1000;

const TICK_MS = 30_000;

const RELATIVE_LABELS: RelativeLabels = {
  justNow: 'только что',
  secondsAgo: (n) => `${n} с назад`,
  minutesAgo: (n) => `${n} мин назад`,
  hoursAgo: (n) => `${n} ч назад`,
  daysAgo: (n) => `${n} д назад`,
};

function settingsHref(serverId: string): string {
  return `/servers/${serverId}/settings#config-snapshots`;
}

/**
 * Объяснение вместо списка файлов, пока игровой хост внешнего сервера не прислал ни одной копии
 * конфигов: что это за режим и где создать токен для таймера на хосте (issue #212).
 *
 * @param serverId Внешний сервер.
 */
export function NoSnapshotNotice({ serverId }: { serverId: string }) {
  return (
    <Card as="section">
      <EmptyState
        title="Копия конфигов ещё не приходила"
        description="Сервер внешний: панель не подключается к его хосту и показывает конфиги только для чтения, когда хост сам их присылает. Создайте токен в настройках сервера и установите на хосте таймер squad-config-push — первая копия придёт в течение двух минут."
        action={
          <ButtonLink href={settingsHref(serverId)} size="sm" variant="primary">
            Открыть настройки сервера
          </ButtonLink>
        }
      />
    </Card>
  );
}

/**
 * Полоса над редактором внешнего сервера: файлы — копия с игрового хоста, только для чтения, и
 * насколько она свежая. Когда последняя копия старше {@link SNAPSHOT_STALE_MS}, полоса становится
 * предупреждением: таймер на хосте, скорее всего, остановлен или токен отозван.
 *
 * @param serverId Внешний сервер.
 * @param snapshotAt Когда пришла последняя копия (ISO).
 */
export function SnapshotBanner({ serverId, snapshotAt }: { serverId: string; snapshotAt: string }) {
  const now = useClock(TICK_MS);
  const age = formatRelative(snapshotAt, now, RELATIVE_LABELS) ?? 'неизвестно когда';
  const stale = now - new Date(snapshotAt).getTime() > SNAPSHOT_STALE_MS;
  return (
    <div data-testid="snapshot-banner" className="space-y-3">
      <InlineBanner
        tone="info"
        title={`Только чтение: копия конфигов с игрового хоста, обновлена ${age}. Изменять файлы можно только на самом хосте.`}
      />
      {stale ? (
        <div data-testid="snapshot-stale">
          <InlineBanner
            tone="warn"
            title="Копия устарела: хост не присылал конфиги больше 30 минут"
            description="Файлы на хосте могли измениться. Проверьте таймер squad-config-push на хосте (journalctl -u 'squad-config-push@*') и токен в настройках сервера."
            action={
              <ButtonLink href={settingsHref(serverId)} size="sm">
                Настройки сервера
              </ButtonLink>
            }
          />
        </div>
      ) : null}
    </div>
  );
}
