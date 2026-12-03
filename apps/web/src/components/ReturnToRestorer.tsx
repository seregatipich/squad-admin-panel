'use client';

import { usePathname, useRouter } from 'next/navigation';
import { useEffect } from 'react';
import { consumeReturnTo } from '@/lib/return-to';

/**
 * After a Steam login the backend lands on `/` (no return parameter); the
 * dashboard shell then opens the page remembered before the login, if any.
 * `consumeReturnTo` only yields a validated same-origin path.
 */
export function ReturnToRestorer() {
  const router = useRouter();
  const pathname = usePathname();
  useEffect(() => {
    const target = consumeReturnTo();
    if (target && target !== pathname) router.replace(target);
    // Once per shell mount: the stored path is consumed on the first read.
  }, [router, pathname]);
  return null;
}
