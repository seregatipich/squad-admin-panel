'use client';

import { Suspense } from 'react';
import { Card, PageContainer, PageHeader, Skeleton } from '@/components/ui';
import { CombatLog } from './CombatLog';

/**
 * `/combat-log` — общий боевой лог по всем серверам. `<h1>` принадлежит этому файлу, а не
 * {@link CombatLog}: тот же компонент встроен в `/servers/[id]/combat-log`, где заголовок даёт layout.
 */
export default function CombatLogPage() {
  return (
    <PageContainer>
      <PageHeader title="Боевой лог" />
      <Suspense
        fallback={
          <Card padding="sm">
            <Skeleton variant="row" count={10} label="Загрузка боевого лога" />
          </Card>
        }
      >
        <CombatLog />
      </Suspense>
    </PageContainer>
  );
}
