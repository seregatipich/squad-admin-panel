'use client';

import { useRouter } from 'next/navigation';
import { useTransition } from 'react';
import { Button } from '@/components/ui';

/** Re-enters the panel: `/` runs the session check again and sends the operator on, or back here. */
export function RetryButton() {
  const router = useRouter();
  const [pending, start] = useTransition();
  return (
    <Button variant="primary" loading={pending} onClick={() => start(() => router.replace('/'))}>
      Повторить
    </Button>
  );
}
