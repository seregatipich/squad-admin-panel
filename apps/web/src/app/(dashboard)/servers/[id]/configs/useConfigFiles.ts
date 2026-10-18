'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { apiFetch } from '@/lib/api';
import {
  type ConfigsUnavailable,
  configsUnavailableReason,
  describeConfigError,
  isHardFailure,
} from './config-model';
import type { FileItem } from './FileList';

/**
 * The list of config files of one server.
 *
 * The list reads every allowlisted file through the bridge, so it is refreshed on mount,
 * after writes and when the tab comes back, not on a poll. A hard failure (the list route
 * 404s, or containerOnlyPreHandler answers 409 external_server for a server with no config
 * tree) repeats on every refresh, so the tab-return refresh stops instead of re-bannering.
 *
 * An external server (409 `external_server`) or a caller without `config:view` (403) is not an
 * error to retry: it is reported as `unavailable` instead of through `onError`, so the page can
 * explain it once in place of the editor.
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

  const refreshFiles = useCallback(async () => {
    try {
      const j = await apiFetch<{ items: FileItem[] }>(`/api/v1/servers/${serverId}/configs`);
      setFiles(j.items);
      setUnavailable(null);
    } catch (e) {
      if (isHardFailure(e)) filesStoppedRef.current = true;
      const reason = configsUnavailableReason(e);
      if (reason) {
        setUnavailable(reason);
        return;
      }
      onError(describeConfigError(e));
    }
  }, [serverId, onError]);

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
