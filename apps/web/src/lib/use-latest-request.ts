import { useCallback, useEffect, useRef } from 'react';
import { API_TIMEOUT_MS } from './api';

/** The options a loader hands to `apiFetch`/`apiResult`, from {@link useLatestRequest}. */
export interface LatestRequest {
  /** Aborted when a newer request starts or the component unmounts; never by the timeout. */
  signal: AbortSignal;
  /** Keeps the default read timeout: `apiFetch` drops it as soon as a caller passes a `signal`. */
  timeoutMs: number;
}

/**
 * For a loader that a hook cannot express (`usePolledResource` fits a page that only shows one
 * endpoint): every call of the returned function aborts the request the previous call started and
 * returns the options of a new one, to pass whole to `apiFetch`/`apiResult`. Because a response
 * can settle before the abort lands, the loader drops its answer when `request.signal.aborted`
 * is set; a timeout does not set it, so a hung read still fails and reports its error. The last
 * request is aborted on unmount.
 */
export function useLatestRequest(): () => LatestRequest {
  const inFlight = useRef<AbortController | null>(null);
  useEffect(
    () => () => {
      inFlight.current?.abort();
    },
    [],
  );
  return useCallback(() => {
    inFlight.current?.abort();
    const controller = new AbortController();
    inFlight.current = controller;
    return { signal: controller.signal, timeoutMs: API_TIMEOUT_MS };
  }, []);
}
