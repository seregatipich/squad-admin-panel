'use client';

import { Suspense } from 'react';
import { PageContainer, Skeleton } from '@/components/ui';
import { BanExtensionsBrowser } from './BanExtensionsBrowser';

export default function BanExtensionsPage() {
  return (
    <Suspense
      fallback={
        <PageContainer width="wide">
          <Skeleton variant="block" label="Загрузка заявок на продление" />
          <Skeleton variant="card" count={3} />
        </PageContainer>
      }
    >
      <BanExtensionsBrowser />
    </Suspense>
  );
}
