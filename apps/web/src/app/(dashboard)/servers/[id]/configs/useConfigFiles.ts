'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useLatestRequest } from '@/lib/use-latest-request';
import { fetchConfigFiles, toFileItem } from './config-api';
import {
  type ConfigsUnavailable,
  configsUnavailableReason,
  describeConfigError,
  isHardFailure,
} from './config-model';
import type { FileItem } from './FileList';

/**
 * The list of config files of one server (`GET /servers/{id}/config`).
 *
 * The list reads every file through the host agent, so it is refreshed on mount, after writes
 * and when the tab comes back, not on a poll. A hard failure (403/404/409) repeats on every
 * refresh, so the tab-return refresh stops instead of re-bannering.
 *
 * A caller without read access (403) is not an error to retry: it is reported as `unavailable`
 * instead of through `onError`, so the page can explain it once in place of the editor.
 *
 * @param serverId Server whose files are listed.
 * @param onError Receives the text of a failed refresh.
 * @returns The files, why none can be shown (`unavailable`, `null` when they can) and
 *   `refreshFiles`, which reloads them now.
 */
export function useConfigFiles(serverId: string, onError: (message: string) => void) {
  const [files, setFiles] = useState<FileItem[]>([]);
  const [unavailable, setUnavailable] = useState<ConfigsUnavailable | null>(null);
  const filesStoppedRef = useRef(false);
  const startRequest = useLatestRequest();

  const refreshFiles = useCallback(async () => {
    const request = startRequest();
    try {
      const items = await fetchConfigFiles(serverId, request);
      if (request.signal.aborted) return;
      setFiles(items.map(toFileItem));
      setUnavailable(null);
    } catch (e) {
      if (request.signal.aborted) return;
      if (isHardFailure(e)) filesStoppedRef.current = true;
      const reason = configsUnavailableReason(e);
      if (reason) {
        setUnavailable(reason);
        return;
      }
      onError(describeConfigError(e));
    }
  }, [serverId, onError, startRequest]);

  useEffect(() => {
    filesStoppedRef.current = false;
    void refreshFiles();
    const onVisible = () => {
      if (document.visibilityState !== 'visible' || filesStoppedRef.current) return;
      void refreshFiles();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [refreshFiles]);

  return { files, unavailable, refreshFiles };
}
