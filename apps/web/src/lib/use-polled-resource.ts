import { type SetStateAction, useCallback, useEffect, useRef, useState } from 'react';
import { apiFetch, describeHttpError } from './api';
import { isDeepEqual, shareEqualParts } from './deep-equal';
import { cachedApiGet } from './read-cache';

export interface PolledResourceOptions {
  /** Poll period in milliseconds. Omitted: the resource is fetched once per key. */
  intervalMs?: number;
  /**
   * `false` keeps the resource idle: no request and no timer, until it flips
   * back to `true`. Defaults to `true`.
   */
  enabled?: boolean;
  /**
   * Skip poll ticks while the tab is hidden and refetch as soon as it is
   * visible again. The mount fetch and explicit `refresh()` calls always run.
   * Defaults to `true` for a polled resource (`intervalMs` set), so a
   * background tab stops loading the API, and to `false` for a one-shot one,
   * which would otherwise refetch on every return to the tab. Pass `true`
   * without `intervalMs` to get exactly that refetch on return; pass `false`
   * to keep polling from a hidden tab.
   */
  pauseWhenHidden?: boolean;
  /**
   * Called with every fetch error; returning `true` stops the poll (a failure
   * that every later tick would repeat, such as a 404). A later `refresh()`
   * still fetches, and a successful fetch re-arms the poll.
   */
  stopPolling?: (error: unknown) => boolean;
  /**
   * A change of this value after mount refetches like `refresh()` (the page
   * reloads a section after a change made elsewhere). The mount value and a
   * `key` change do not count.
   */
  reloadToken?: unknown;
}

export interface PolledResource<T> {
  /**
   * Latest successful result; it survives a failed refetch and resets when `key` changes.
   * A refetch that returns the same JSON keeps this exact object and renders nothing;
   * one that changes part of it keeps the identity of the parts that stayed equal.
   */
  data: T | undefined;
  /** Error of the latest fetch, `null` once a later fetch succeeds. */
  error: Error | null;
  /** `describeHttpError` of `error`, ready for an error strip. */
  errorMessage: string | null;
  /** `true` until the first fetch for the current key settles (success or failure). */
  loading: boolean;
  /**
   * Fetches now, aborting a request that is still in flight, unless
   * `skipIfInFlight` is set: then a pending request is left alone and the call
   * does nothing (for a nudge that fires faster than the API answers, where
   * replacing the request each time would starve it). Never rejects: failures
   * land in `error`. Resolves once the request settled or was superseded.
   */
  refresh: (options?: { skipIfInFlight?: boolean }) => Promise<void>;
  /**
   * Replaces `data` locally, e.g. to apply a live-bus push; the next fetch overwrites it.
   * A request already in flight is aborted, so its older answer cannot overwrite the write.
   */
  setData: (next: SetStateAction<T | undefined>) => void;
}

interface State<T> {
  key: string | null;
  data: T | undefined;
  error: Error | null;
  settled: boolean;
}

/**
 * Upper bound for one `useApiResource` request. Poll ticks never overlap an
 * in-flight request, so a request that hangs forever would stall the poll for
 * good; the bound is generous enough not to cut off a slow bridge-backed read.
 */
const RESOURCE_TIMEOUT_MS = 30_000;

function toError(thrown: unknown): Error {
  return thrown instanceof Error ? thrown : new Error(String(thrown));
}

function isTabHidden(): boolean {
  return document.hidden || document.visibilityState === 'hidden';
}

/**
 * Loads a resource on mount, optionally keeps it fresh on an interval, and
 * owns everything that makes hand-rolled `useEffect` polling leak: the timer
 * is cleared and the in-flight request aborted on unmount, on a `key` change
 * and on every explicit refetch, and a response that lost the race never
 * reaches state.
 *
 * A poll tick never overlaps a request that is still in flight (a slow
 * response must not pile up behind the next tick); an explicit `refresh()`
 * replaces it.
 *
 * @param key Identity of the resource. A change refetches and drops the data
 *   of the previous key; `null` keeps the hook idle.
 * @param fetcher Loads the resource. It must honour `signal`. The latest
 *   function is always used, so it may close over fresh props and state
 *   without being memoised.
 * @param options See {@link PolledResourceOptions}.
 */
export function usePolledResource<T>(
  key: string | null,
  fetcher: (signal: AbortSignal) => Promise<T>,
  options: PolledResourceOptions = {},
): PolledResource<T> {
  const {
    intervalMs,
    enabled = true,
    // A falsy interval means no timer (see the effect below), i.e. one-shot.
    pauseWhenHidden = Boolean(intervalMs),
    stopPolling,
    reloadToken,
  } = options;
  const active = enabled && key !== null;

  const [state, setState] = useState<State<T>>({
    key,
    data: undefined,
    error: null,
    settled: false,
  });
  const fetcherRef = useRef(fetcher);
  const stopPollingRef = useRef(stopPolling);
  const stateRef = useRef(state);
  useEffect(() => {
    fetcherRef.current = fetcher;
    stopPollingRef.current = stopPolling;
    stateRef.current = state;
  });
  const inFlight = useRef<AbortController | null>(null);
  const stopped = useRef(false);

  const run = useCallback(async () => {
    inFlight.current?.abort();
    const controller = new AbortController();
    inFlight.current = controller;
    try {
      const value = await fetcherRef.current(controller.signal);
      if (controller.signal.aborted) return;
      stopped.current = false;
      // An answer equal to what is on screen changes nothing, so a poll that
      // found no news does not re-render its consumers. The check reads the
      // committed state through a ref: a `setState` that returns the same
      // object still renders the component once before React bails out.
      const shown = stateRef.current;
      if (
        shown.key === key &&
        shown.settled &&
        shown.error === null &&
        isDeepEqual(shown.data, value)
      ) {
        return;
      }
      // Parts of the answer that equal what is on screen keep their identity,
      // so memoized rows skip the entries a poll did not change.
      setState((prev) => ({
        key,
        data: prev.key === key ? shareEqualParts(prev.data, value) : value,
        error: null,
        settled: true,
      }));
    } catch (thrown) {
      if (controller.signal.aborted) return;
      if (stopPollingRef.current?.(thrown)) stopped.current = true;
      setState((prev) => ({
        key,
        data: prev.key === key ? prev.data : undefined,
        error: toError(thrown),
        settled: true,
      }));
    } finally {
      if (inFlight.current === controller) inFlight.current = null;
    }
  }, [key]);

  useEffect(() => {
    if (!active) return;
    stopped.current = false;
    const tick = () => {
      if (stopped.current || inFlight.current) return;
      if (pauseWhenHidden && isTabHidden()) return;
      void run();
    };
    const onVisibilityChange = () => {
      if (!isTabHidden()) tick();
    };
    void run();
    const timer = intervalMs ? setInterval(tick, intervalMs) : undefined;
    if (pauseWhenHidden) document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      if (timer !== undefined) clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      inFlight.current?.abort();
      inFlight.current = null;
    };
  }, [active, run, intervalMs, pauseWhenHidden]);

  // `refresh` keeps one identity and always reaches the latest key, so a
  // handler that captured it before a `key` change still reloads the current
  // resource instead of overwriting it with the old one.
  const refreshTarget = useRef({ active, run });
  useEffect(() => {
    refreshTarget.current = { active, run };
  });
  const refresh = useCallback(async (refreshOptions?: { skipIfInFlight?: boolean }) => {
    const target = refreshTarget.current;
    if (!target.active) return;
    if (refreshOptions?.skipIfInFlight === true && inFlight.current) return;
    await target.run();
  }, []);

  const seenReloadToken = useRef(reloadToken);
  useEffect(() => {
    if (Object.is(seenReloadToken.current, reloadToken)) return;
    seenReloadToken.current = reloadToken;
    void refresh();
  }, [reloadToken, refresh]);

  // Like `refresh`, `setData` keeps one identity and targets the latest key, so
  // a handler that outlives a `key` change never writes the old key into state.
  const latestKey = useRef(key);
  useEffect(() => {
    latestKey.current = key;
  });
  const setData = useCallback((next: SetStateAction<T | undefined>) => {
    const targetKey = latestKey.current;
    // A request started before this write describes an older state and would overwrite it.
    inFlight.current?.abort();
    inFlight.current = null;
    setState((prev) => {
      const base: State<T> =
        prev.key === targetKey
          ? prev
          : { key: targetKey, data: undefined, error: null, settled: false };
      const data =
        typeof next === 'function'
          ? (next as (previous: T | undefined) => T | undefined)(base.data)
          : next;
      return { ...base, data, settled: true };
    });
  }, []);

  const current = state.key === key ? state : null;
  const error = current?.error ?? null;
  return {
    data: current?.data,
    error,
    errorMessage: error ? describeHttpError(error) : null,
    loading: active && !current?.settled,
    refresh,
    setData,
  };
}

/** {@link PolledResourceOptions} plus the body check of {@link useApiResource}. */
export interface ApiResourceOptions<T> extends PolledResourceOptions {
  /**
   * Validates the decoded body and returns it typed, or `null` for a malformed
   * one, which fails the load with «Некорректный ответ сервера». Without it
   * the body is only asserted to be `T`.
   */
  parse?: (body: unknown) => T | null;
}

/**
 * {@link usePolledResource} for a plain JSON GET of an API path: the common
 * case of a page that shows one endpoint. `path` doubles as the resource key,
 * so a changed path refetches; `null` keeps the hook idle until the path is
 * known.
 *
 * @typeParam T Shape of the response body (asserted unless `options.parse` validates it).
 */
export function useApiResource<T>(
  path: string | null,
  { parse, ...options }: ApiResourceOptions<T> = {},
): PolledResource<T> {
  return usePolledResource<T>(
    path,
    async (signal) => {
      const body = await apiFetch<unknown>(path ?? '', { signal, timeoutMs: RESOURCE_TIMEOUT_MS });
      if (!parse) return body as T;
      const parsed = parse(body);
      if (parsed === null) throw new Error('Некорректный ответ сервера');
      return parsed;
    },
    options,
  );
}

/**
 * {@link usePolledResource} over {@link cachedApiGet}, for a read that other
 * code may have warmed (a hover prefetch) or that several sections share: the
 * request is deduplicated and a fresh answer comes from memory. A mutation
 * calls `invalidateReadCache(prefix)` before `refresh()` so the refetch is not
 * served stale. `path` doubles as the key; `null` keeps the hook idle.
 *
 * @typeParam T Shape of the response body (asserted, not validated).
 * @param options {@link PolledResourceOptions} plus `ttlMs`, how long the cache
 *   keeps the answer (the cache default when omitted).
 */
export function useCachedResource<T>(
  path: string | null,
  { ttlMs, ...options }: PolledResourceOptions & { ttlMs?: number } = {},
): PolledResource<T> {
  return usePolledResource<T>(path, () => cachedApiGet<T>(path ?? '', ttlMs), options);
}
