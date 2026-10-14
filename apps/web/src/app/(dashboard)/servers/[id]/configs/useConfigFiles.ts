'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { apiFetch } from '@/lib/api';
import { describeConfigError, isHardFailure } from './config-model';
import type { FileItem } from './FileList';

/**
 * The list of config files of one server.
 *
 * The list reads every allowlisted file through the bridge, so it is refreshed on mount,
 * after writes and when the tab comes back, not on a poll. A hard failure (the list route
 * 404s, or containerOnlyPreHandler answers 409 external_server for a server with no config
 * tree) repeats on every refresh, so the tab-return refresh stops instead of re-bannering.
 *
 * @param serverId Server whose files are listed.
 * @param onError Receives the text of a failed refresh.
 * @returns The files and `refreshFiles`, which reloads them now.
 */
export function useConfigFiles(serverId: string, onError: (message: string) => void) {
  const [files, setFiles] = useState<FileItem[]>([]);
  const filesStoppedRef = useRef(false);

  const refreshFiles = useCallback(async () => {
    try {
      const j = await apiFetch<{ items: FileItem[] }>(`/api/v1/servers/${serverId}/configs`);
      setFiles(j.items);
    } catch (e) {
      if (isHardFailure(e)) filesStoppedRef.current = true;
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

  return { files, refreshFiles };
}
