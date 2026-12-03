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
 * Операционный экран сервера. С 1024px это пульт: состав слева, чат на всю
 * высоту справа. Уже — отдельные вкладки «Игроки / Чат / Карта / Логи».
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

  const { server } = overview;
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

      {server.maintenance ? (
        <InlineBanner
          tone="warn"
          title={`Запланировано обслуживание: ${server.maintenance.mode === 'round_end' ? 'по окончании раунда' : 'сейчас'}`}
          description={`Рестарт принудительно в ${formatClock(server.maintenance.force_at) ?? '—'}. Причины: ${server.maintenance.reasons.join(', ') || '—'}.`}
        />
      ) : null}

      {overview.crashLoop ? (
        <InlineBanner
          tone="crit"
          title="Сервер упал"
          description="Проверьте журнал контейнера и запустите сервер вручную в «Настройках»."
        />
      ) : null}

      {desktop ? <OverviewDesktop model={overview} /> : <OverviewMobile model={overview} />}
    </PageContainer>
  );
}
