'use client';

import type { ReactNode } from 'react';

/** Правая колонка пульта матча: на десктопе здесь только чат. */
export function OverviewRail({ children }: { children: ReactNode }) {
  return <div className="flex min-h-0 flex-1 flex-col">{children}</div>;
}
