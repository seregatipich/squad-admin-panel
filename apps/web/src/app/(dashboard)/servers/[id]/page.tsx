'use client';
import { use } from 'react';
import { AdminsCfgDriftBanner } from '@/components/AdminsCfgDriftBanner';
import {
  Button,
  formatClock,
  InlineBanner,
  PageContainer,
  Skeleton,
  SkeletonTable,
} from '@/components/ui';
import { useMediaQuery } from '@/lib/use-media-query';
import { OverviewDesktop } from './overview/desktop/OverviewDesktop';
import { OverviewMobile } from './overview/mobile/OverviewMobile';
import { OVERVIEW_DESKTOP_QUERY, useServerOverview } from './overview/use-server-overview';

/**
 * Операционный экран сервера. С 1024px это пульт: состав и закреплённые справа
 * карта с чатом. Уже — отдельные вкладки «Игроки / Чат / Карта / Логи».
 * Данные и права одни, деревья не монтируются вместе.
 *
 * `<h1>` с именем сервера принадлежит `layout.tsx`.
 */
export default function ServerDetail({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const overview = useServerOverview(id);
  const desktop = useMediaQuery(OVERVIEW_DESKTOP_QUERY);

  if (overview.phase === 'error') {
    return (
      <PageContainer>
        <InlineBanner
          tone="crit"
          title="Не удалось загрузить сервер"
          description={overview.message}
          action={
            <Button size="sm" onClick={() => void overview.refresh()}>
              Повторить
            </Button>
          }
        />
      </PageContainer>
    );
  }
  if (overview.phase === 'loading') {
    return (
      <PageContainer>
        <Skeleton variant="block" label="Загружается состояние сервера" />
        <SkeletonTable rows={6} cols={6} />
      </PageContainer>
    );
  }

  const { server, rconStatus } = overview;
  return (
    <PageContainer>
      {overview.err ? (
        <InlineBanner
          tone="crit"
          title="Данные на экране могли устареть"
          description={overview.err}
          action={
            <Button size="sm" onClick={() => void overview.refresh()}>
              Повторить
            </Button>
          }
        />
      ) : null}

      <AdminsCfgDriftBanner serverId={server.id} canSync={overview.canSyncAdminsCfg} />

      {rconStatus.state === 'paused' ? (
        <InlineBanner
          tone="warn"
          title={`RCON приостановлен${rconStatus.until ? ` до ${formatClock(rconStatus.until) ?? '—'}` : ''}${rconStatus.by_name ? ` (${rconStatus.by_name})` : ''}`}
          description={
            overview.resumeError ??
            'Панель не подключается к серверу: чат не архивируется, список игроков пуст, команды из панели не отправляются.'
          }
          action={
            overview.canResumeRcon ? (
              <Button size="sm" onClick={() => void overview.resumeRcon()}>
                Возобновить
              </Button>
            ) : undefined
          }
        />
      ) : null}

      {overview.crashLoop ? (
        <InlineBanner
          tone="crit"
          title="Сервер в цикле аварий — автоперезапуск отключён"
          description="Проверьте журнал контейнера и запустите сервер вручную в «Настройках»."
        />
      ) : null}

      {desktop ? <OverviewDesktop model={overview} /> : <OverviewMobile model={overview} />}
    </PageContainer>
  );
}
