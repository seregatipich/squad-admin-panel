import { useEffect, useState } from 'react';
import { type PlayerRefResolution, resolvePlayerId } from '@/lib/data/players';

/** Фильтр игрока: `GET /events` принимает только `players.id`, ник и SteamID сводятся к нему. */
export type PlayerFilterState =
  | PlayerRefResolution
  | { readonly kind: 'resolving' }
  | { readonly kind: 'failed'; readonly error: unknown };

export function usePlayerId(query: string): PlayerFilterState {
  const [resolved, setResolved] = useState<{ query: string; state: PlayerFilterState } | null>(
    null,
  );
  useEffect(() => {
    if (!query) return;
    const controller = new AbortController();
    resolvePlayerId(query, { signal: controller.signal }).then(
      (state) => {
        if (!controller.signal.aborted) setResolved({ query, state });
      },
      (error: unknown) => {
        if (!controller.signal.aborted) setResolved({ query, state: { kind: 'failed', error } });
      },
    );
    return () => controller.abort();
  }, [query]);
  if (!query) return { kind: 'none' };
  return resolved?.query === query ? resolved.state : { kind: 'resolving' };
}
