'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { apiFetch } from '@/lib/api';
import { useLatestRequest } from '@/lib/use-latest-request';
import {
  type ConfigsUnavailable,
  configsUnavailableReason,
  describeConfigError,
  isHardFailure,
} from './config-model';
import type { FileItem } from './FileList';

/**
 * Whether the panel may write the server's files. An external server (`runtime='external'`) is
 * read-only: its list is built from the copies its game host pushes, and `snapshotAt` is when the
 * latest one arrived (`null` = never). Container servers are writable and have no snapshot.
 */
export type ConfigSource = { readOnly: false } | { readOnly: true; snapshotAt: string | null };

const WRITABLE: ConfigSource = { readOnly: false };

/**
 * How often a read-only server's list is re-read while the tab is visible. The game host pushes
 * every 2 minutes; without this poll a page left open would keep the old `snapshot_at` and warn
 * that the copy is stale while fresh copies keep arriving. The read is one database query.
 */
export const SNAPSHOT_LIST_POLL_MS = 60_000;

interface ConfigListResponse {
  items: FileItem[];
  /** Present (and `true`) only for an external server. */
  read_only?: boolean;
  snapshot_at?: string | null;
}

/**
 * The list of config files of one server.
 *
 * The list reads every allowlisted file through the bridge, so it is refreshed on mount,
 * after writes and when the tab comes back, not on a poll. A hard failure (the list route
 * 404s, or containerOnlyPreHandler answers 409 external_server for a server with no config
 * tree) repeats on every refresh, so the tab-return refresh stops instead of re-bannering.
 *
 * A read-only server (an external one, whose files are snapshots its game host pushes) is also
 * re-read every {@link SNAPSHOT_LIST_POLL_MS} while the tab is visible, so the age of the copy
 * stays true.
 *
 * An external server (409 `external_server`) or a caller without `config:view` (403) is not an
 * error to retry: it is reported as `unavailable` instead of through `onError`, so the page can
 * explain it once in place of the editor.
 *
 * @param serverId Server whose files are listed.
 * @param onError Receives the text of a failed refresh.
 * @returns The files, whether they are a read-only snapshot (`source`), why none can be shown
 *   (`unavailable`, `null` when they can) and `refreshFiles`, which reloads them now.
 */
export function useConfigFiles(serverId: string, onError: (message: string) => void) {
  const [files, setFiles] = useState<FileItem[]>([]);
  const [source, setSource] = useState<ConfigSource>(WRITABLE);
  const [unavailable, setUnavailable] = useState<ConfigsUnavailable | null>(null);
  const filesStoppedRef = useRef(false);
  const startRequest = useLatestRequest();

  const refreshFiles = useCallback(async () => {
    const request = startRequest();
    try {
      const j = await apiFetch<ConfigListResponse>(`/api/v1/servers/${serverId}/configs`, request);
      if (request.signal.aborted) return;
      setFiles(j.items);
      setSource(
        j.read_only === true ? { readOnly: true, snapshotAt: j.snapshot_at ?? null } : WRITABLE,
      );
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

  useEffect(() => {
    if (!source.readOnly) return;
    const timer = setInterval(() => {
      if (document.visibilityState !== 'visible' || filesStoppedRef.current) return;
      void refreshFiles();
    }, SNAPSHOT_LIST_POLL_MS);
    return () => clearInterval(timer);
  }, [source.readOnly, refreshFiles]);

  return { files, source, unavailable, refreshFiles };
}
