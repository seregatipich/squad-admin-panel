'use client';

import { Suspense } from 'react';
import { Card, PageContainer, PageHeader, SkeletonTable } from '@/components/ui';
import { LeaderboardsBrowser } from './LeaderboardsBrowser';

export default function LeaderboardsPage() {
  return (
    <PageContainer>
      <PageHeader
        title="Лидерборды"
        subtitle="Сто лучших игроков по выбранному показателю за период: день, неделя, месяц, сезон или всё время."
      />
      <Suspense
        fallback={
          <Card padding="none">
            <SkeletonTable rows={10} cols={3} label="Загружаем таблицу лидеров" />
          </Card>
        }
      >
        <LeaderboardsBrowser />
      </Suspense>
    </PageContainer>
  );
}
