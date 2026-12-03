'use client';

import type { Permission } from '@squad/api-client';
import type { PermissionKey } from '@squad/shared-config/permissions';
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { Me } from './dal';
import { isDeepEqual } from './deep-equal';
import { loadMe } from './load-me';
import { useLatestRequest } from './use-latest-request';
import { usePolledResource } from './use-polled-resource';

/** A return to the tab or window refetches `/me` at most this often. */
const REVALIDATE_MIN_INTERVAL_MS = 30_000;

/** Bound of the provider-less read, as `useApiResource` used to apply. */
const ME_TIMEOUT_MS = 30_000;

/** Current operator as the hooks below expose it. */
export interface MeState {
  /** `null` until the first answer when there is no provider, never `null` under one. */
  me: Me | null;
  /** `true` only without a provider, until the first `/api/v1/me` answer settles. */
  loading: boolean;
  /** Refetches `/api/v1/me` now; never rejects. */
  refresh: () => Promise<void>;
}

const MeContext = createContext<MeState | null>(null);

/**
 * Hands the operator that the dashboard layout already resolved on the server
 * to every client page below it, so a page does not fetch `/api/v1/me` on
 * mount and gated controls do not pop in after a second round trip.
 *
 * The layout renders once per session visit and stays mounted across client
 * navigations, so `initialMe` alone would freeze permissions until a reload.
 * The provider therefore revalidates in the background when the tab becomes
 * visible again or the window regains focus (at most every
 * {@link REVALIDATE_MIN_INTERVAL_MS}); an answer equal to the current value
 * changes nothing and renders nothing.
 *
 * @param initialMe The session the server layout resolved through `requireSession()`.
 */
export function MeProvider({ initialMe, children }: { initialMe: Me; children: ReactNode }) {
  const [me, setMe] = useState<Me>(initialMe);
  const lastRevalidatedAt = useRef(Date.now());

  const startRequest = useLatestRequest();

  const refresh = useCallback(async () => {
    lastRevalidatedAt.current = Date.now();
    const request = startRequest();
    try {
      const fresh = await loadMe(request);
      if (request.signal.aborted) return;
      setMe((current) => (isDeepEqual(current, fresh) ? current : fresh));
    } catch {
      // A failed revalidation keeps the permissions already on screen; an
      // expired session is handled by the live bus (WS close 4003 / session probe) and the connection banner.
    }
  }, [startRequest]);

  useEffect(() => {
    const revalidateIfDue = () => {
      if (document.visibilityState === 'hidden') return;
      if (Date.now() - lastRevalidatedAt.current < REVALIDATE_MIN_INTERVAL_MS) return;
      void refresh();
    };
    document.addEventListener('visibilitychange', revalidateIfDue);
    window.addEventListener('focus', revalidateIfDue);
    return () => {
      document.removeEventListener('visibilitychange', revalidateIfDue);
      window.removeEventListener('focus', revalidateIfDue);
    };
  }, [refresh]);

  const value = useMemo<MeState>(() => ({ me, loading: false, refresh }), [me, refresh]);
  return <MeContext.Provider value={value}>{children}</MeContext.Provider>;
}

/**
 * The current operator: the layout's session under a {@link MeProvider}, or,
 * where there is none (public pages, isolated component renders), a one-shot
 * `GET /api/v1/me` of its own.
 *
 * Pass `enabled: false` to skip that own request when the caller does not
 * need the answer; it never affects the provider path.
 */
export function useMe(options: { enabled?: boolean } = {}): MeState {
  const provided = useContext(MeContext);
  const resource = usePolledResource<Me>(
    provided || options.enabled === false ? null : '/api/v1/me',
    (signal) => loadMe({ signal, timeoutMs: ME_TIMEOUT_MS }),
  );
  const { refresh: refreshResource } = resource;
  const refreshOwn = useCallback(() => refreshResource(), [refreshResource]);
  return useMemo(
    () => provided ?? { me: resource.data ?? null, loading: resource.loading, refresh: refreshOwn },
    [provided, resource.data, resource.loading, refreshOwn],
  );
}

/**
 * Whether `me` holds `permission`. `false` while there is no answer yet, so
 * gated controls never flash for someone who lacks the right. For a component
 * that checks several keys from one `useMe()` result.
 *
 * @param me The operator from {@link useMe}, or `null` before the answer.
 * @param permission A key of the permission catalogue (`@squad/shared-config`).
 */
export function hasPermission(
  me: Pick<Me, 'permissions'> | null,
  permission: PermissionKey,
): boolean {
  return me?.permissions?.includes(permission) ?? false;
}

/**
 * Whether `me` may ban a nick: Squad `ban` plus `mod:ban_perm`, because a nick rule never
 * expires. Mirrors the API gate of `POST /api/v1/banned-names` (`apps/api/src/lib/ban-rules.ts`).
 * `false` while there is no answer yet.
 *
 * @param me The operator from {@link useMe}, or `null` before the answer.
 */
export function canBanNick(me: Pick<Me, 'permissions' | 'squad_permissions'> | null): boolean {
  return (me?.squad_permissions?.includes('ban') ?? false) && hasPermission(me, 'mod:ban_perm');
}

/**
 * {@link hasPermission} for the current operator, for a component that checks
 * one key. A component checking several calls {@link useMe} once instead:
 * outside a provider every `useMe()` makes its own request.
 */
export function useCan(permission: PermissionKey): boolean {
  return hasPermission(useMe().me, permission);
}

/**
 * Whether the operator holds a real backend permission code (`stats:manage`, `bans:read`, …) on at
 * least one server or globally. `false` while there is no answer yet. The API stays the judge:
 * a 403 still hides the controls.
 */
export function useHolds(permission: Permission): boolean {
  return useMe().me?.permissions?.includes(permission) ?? false;
}
