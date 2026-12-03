import { useEffect, useMemo, useState } from 'react';
import { playerNames } from '@/lib/data/players';
import type { PlayerId } from '@/lib/ids';

const NO_NAMES: ReadonlyMap<PlayerId, string | null> = new Map();

/**
 * Nicknames for rows that carry only a `players.id` (`GET /matches/{id}/players` and `/combat`
 * have no names). Until a name is known — or when the lookup fails — `#id` is shown.
 *
 * @returns A function from a player id (or `null`) to the text to show.
 */
export function usePlayerLabels(
  ids: readonly (PlayerId | null)[],
): (id: PlayerId | null) => string {
  const [names, setNames] = useState<ReadonlyMap<PlayerId, string | null>>(NO_NAMES);
  const missingKey = useMemo(() => {
    const missing = new Set<PlayerId>();
    for (const id of ids) if (id !== null && !names.has(id)) missing.add(id);
    return [...missing].sort((a, b) => a - b).join(',');
  }, [ids, names]);
  useEffect(() => {
    if (!missingKey) return;
    let alive = true;
    const wanted = missingKey.split(',').map(Number);
    void playerNames(wanted).then((found) => {
      if (!alive) return;
      setNames((prev) => {
        const next = new Map(prev);
        for (const id of wanted) next.set(id, found.get(id) ?? null);
        return next;
      });
    });
    return () => {
      alive = false;
    };
  }, [missingKey]);
  return (id) => (id === null ? '—' : (names.get(id) ?? `#${id}`));
}
