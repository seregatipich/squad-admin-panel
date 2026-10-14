'use client';

import { useCallback } from 'react';
import { apiResult } from '@/lib/api';
import type { LiveEvent } from '@/lib/live-bus';
import { invalidateReadCache } from '@/lib/read-cache';
import { useLiveSubscription } from '@/lib/use-live-bus';
import { handleForcedLogout } from './forcedLogoutHandler';

type SessionRevokedEvent = Extract<LiveEvent, { type: 'session.revoked' }>;

/**
 * Global forced-logout listener, mounted once in the dashboard layout: a server-side session revoke pushed over the live bus logs
 * this tab out within ≤5 s instead of waiting for the next request or the 30 s account-page poll.
 */
export function ForcedLogout() {
  const onRevoked = useCallback((_event: SessionRevokedEvent) => {
    void handleForcedLogout({
      fetchMe: async () => {
        const probe = await apiResult<unknown>('/api/v1/me', { discardBody: true });
        return { status: probe.ok ? 200 : probe.error.status };
      },
      redirect: () => {
        invalidateReadCache();
        window.location.href = '/login';
      },
    });
  }, []);
  useLiveSubscription('session.revoked', onRevoked);

  return null;
}
