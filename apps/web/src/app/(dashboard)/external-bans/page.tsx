'use client';

import { Suspense } from 'react';
import { Card, PageContainer, PageHeader, SkeletonTable } from '@/components/ui';
import { ExternalBansBrowser } from './ExternalBansBrowser';

export default function ExternalBansPage() {
  return (
    <PageContainer>
      <PageHeader
        title="Внешние баны"
        subtitle="Баны, импортированные из подключённых внешних списков: новые сверху, только для чтения."
      />
      <Suspense
        fallback={
          <Card padding="none">
            <SkeletonTable rows={8} cols={6} label="Загружаем внешние баны" />
          </Card>
        }
      >
        <ExternalBansBrowser />
      </Suspense>
    </PageContainer>
  );
}
