import { useCallback, useSyncExternalStore } from 'react';

/**
 * Whether a CSS media query currently matches, following the viewport live.
 * For choosing which of two layouts to render at all, where hiding one with
 * CSS would still pay for building both.
 *
 * @param query A media query such as `(min-width: 768px)`; use a constant.
 * @param serverValue Answer where there is no `window`; defaults to `true`.
 */
export function useMediaQuery(query: string, serverValue = true): boolean {
  const subscribe = useCallback(
    (onChange: () => void) => {
      const list = window.matchMedia(query);
      list.addEventListener('change', onChange);
      return () => list.removeEventListener('change', onChange);
    },
    [query],
  );
  const getSnapshot = useCallback(() => window.matchMedia(query).matches, [query]);
  return useSyncExternalStore(subscribe, getSnapshot, () => serverValue);
}
