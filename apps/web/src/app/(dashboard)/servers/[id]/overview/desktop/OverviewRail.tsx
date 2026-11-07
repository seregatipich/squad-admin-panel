'use client';

import type { ReactNode } from 'react';

/** Карта, чат и объявление одной колонкой, которая на широком блоке прилипает к экрану. */
export function OverviewRail({
  map,
  chat,
  broadcast,
}: {
  map: ReactNode;
  chat: ReactNode;
  broadcast: ReactNode;
}) {
  return (
    <div className="flex min-h-0 flex-col gap-3">
      {map}
      <div className="min-h-0 flex-1">{chat}</div>
      {broadcast}
    </div>
  );
}
