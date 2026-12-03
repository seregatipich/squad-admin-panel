'use client';

import { type ReactNode, useEffect, useState } from 'react';
import { isMockMode } from '@/lib/api-mode';

/**
 * Mock mode only (`NEXT_PUBLIC_API_MODE=mock`, dev): starts the MSW service
 * worker of `.local-mocks/` before the page's own effects fetch anything, so
 * browser requests reach the mock. In real mode it renders its children as is;
 * the release build inlines the check and drops the mock branch.
 */
export function MockBoot({ children }: { children: ReactNode }) {
  const mock = isMockMode();
  const [ready, setReady] = useState(!mock);
  useEffect(() => {
    if (!mock) return;
    let live = true;
    import('@local-mocks/browser')
      .then((mocks) => mocks.startMockWorker())
      .catch(() => {
        // No mock: requests go to the real API through the rewrite.
      })
      .finally(() => {
        if (live) setReady(true);
      });
    return () => {
      live = false;
    };
  }, [mock]);
  return ready ? children : null;
}
