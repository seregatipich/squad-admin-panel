'use client';

import { useState } from 'react';
import { describeMutationError } from '@/lib/mutation-error';
import { SERVER_ERRORS } from './helpers';

/**
 * Runs one mutation of the settings page at a time: `busy` while it runs, `error` / `notice` for the
 * banners, and `rejected` once the API answered 401/403 so the screen can drop its controls.
 */
export function useServerAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [rejected, setRejected] = useState(false);

  /** Resolves to whether the action succeeded. */
  async function run(action: () => Promise<unknown>, done: string): Promise<boolean> {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await action();
    } catch (thrown) {
      const described = describeMutationError(thrown, SERVER_ERRORS);
      if (described.rejected) setRejected(true);
      setError(described.message);
      return false;
    } finally {
      setBusy(false);
    }
    setNotice(done);
    return true;
  }

  return { busy, error, notice, rejected, run, setError };
}
