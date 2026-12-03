'use client';

import { useEffect, useMemo, useState } from 'react';
import { playerNames } from '@/lib/data/players';
import type { PlayerId } from '@/lib/ids';

/**
 * Nicknames of the given players through {@link playerNames}: each id is looked up once per page
 * load (`GET /players/{id}`, shared cache), never once per row. Unknown ids stay absent.
 */
export function usePlayerNames(ids: readonly PlayerId[]): ReadonlyMap<PlayerId, string | null> {
  const key = useMemo(() => [...new Set(ids)].sort((a, b) => a - b).join(','), [ids]);
  const [names, setNames] = useState<ReadonlyMap<PlayerId, string | null>>(new Map());
  useEffect(() => {
    if (key === '') return;
    let live = true;
    void playerNames(key.split(',').map(Number)).then((found) => {
      if (live) setNames(found);
    });
    return () => {
      live = false;
    };
  }, [key]);
  return names;
}
