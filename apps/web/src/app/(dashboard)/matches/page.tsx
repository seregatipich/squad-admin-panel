'use client';

import { Suspense } from 'react';
import { Card, PageContainer, PageHeader, SkeletonTable } from '@/components/ui';
import { MatchesBrowser } from './MatchesBrowser';

export default function MatchesPage() {
  return (
    <PageContainer>
      <PageHeader
        title="Матчи"
        subtitle="Матчи серверов, новые сверху: фильтры по серверу, карте, игроку и периоду."
      />
      <Suspense
        fallback={
          <Card padding="none">
            <SkeletonTable rows={8} cols={6} label="Загружаем список матчей" />
          </Card>
        }
      >
        <MatchesBrowser />
      </Suspense>
    </PageContainer>
  );
}
