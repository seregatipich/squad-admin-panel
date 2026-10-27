'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { apiFetch } from '@/lib/api';
import {
  type BlameResponse,
  decodeFile,
  describeConfigError,
  type Tab,
  type Version,
} from './config-model';

/**
 * Version history, blame and the version-versus-current diff of the open file.
 * History and blame load when their tab is opened. A version opened for the diff is decoded
 * like the editor text (`decodeFile`: no BOM, one EOL), because the other side of the diff is
 * the editor's saved text; comparing raw bytes would mark the first line of every BOM file
 * (Squad ships `Server.cfg` with one) and every CRLF line as changed.
 *
 * An answer is applied only if it belongs to the latest request of its kind for the file that is
 * still open: selecting another file or issuing a newer request drops the older one.
 *
 * @param serverId Server owning the file.
 * @param selected Name of the open file.
 * @param tab Tab currently shown.
 * @param onError Receives the text of a failed request.
 * @returns The loaded data plus `loadHistory`, `openDiff`, `closeDiff` and
 *   `reset`, which drops everything that belongs to the previous file.
 */
export function useConfigHistory(
  serverId: string,
  selected: string | null,
  tab: Tab,
  onError: (message: string) => void,
) {
  const [versions, setVersions] = useState<Version[]>([]);
  const [versionsLoading, setVersionsLoading] = useState(false);
  const [diffFrom, setDiffFrom] = useState<string | null>(null);
  const [diffFromContent, setDiffFromContent] = useState<string>('');
  const [blame, setBlame] = useState<BlameResponse | null>(null);

  // Latest request number per kind; a response whose number is no longer current is stale.
  const latestRequest = useRef({ history: 0, blame: 0, diff: 0 });

  // Declared before the effect that loads a tab, so it runs first when the file changes.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the file identity is the trigger, not a value read in the body
  useEffect(() => {
    latestRequest.current.history += 1;
    latestRequest.current.blame += 1;
    latestRequest.current.diff += 1;
    setVersionsLoading(false);
  }, [serverId, selected]);

  const loadHistory = useCallback(async () => {
    if (!selected) return;
    latestRequest.current.history += 1;
    const request = latestRequest.current.history;
    setVersionsLoading(true);
    try {
      const j = await apiFetch<{ items: Version[] }>(
        `/api/v1/servers/${serverId}/configs/${selected}/history?limit=100`,
      );
      if (request === latestRequest.current.history) setVersions(j.items);
    } catch (e) {
      if (request === latestRequest.current.history) onError(describeConfigError(e));
    } finally {
      if (request === latestRequest.current.history) setVersionsLoading(false);
    }
  }, [serverId, selected, onError]);

  const loadBlame = useCallback(async () => {
    if (!selected) return;
    latestRequest.current.blame += 1;
    const request = latestRequest.current.blame;
    try {
      const loaded = await apiFetch<BlameResponse>(
        `/api/v1/servers/${serverId}/configs/${selected}/blame`,
      );
      if (request === latestRequest.current.blame) setBlame(loaded);
    } catch (e) {
      if (request === latestRequest.current.blame) onError(describeConfigError(e));
    }
  }, [serverId, selected, onError]);

  useEffect(() => {
    if (tab === 'history') void loadHistory();
    if (tab === 'blame') void loadBlame();
  }, [tab, loadBlame, loadHistory]);

  const openDiff = useCallback(
    async (versionId: string) => {
      latestRequest.current.diff += 1;
      const request = latestRequest.current.diff;
      try {
        const j = await apiFetch<{ content: string }>(
          `/api/v1/servers/${serverId}/configs/${selected}/versions/${versionId}`,
        );
        if (request !== latestRequest.current.diff) return;
        setDiffFromContent(decodeFile(j.content).text);
        setDiffFrom(versionId);
      } catch (e) {
        if (request === latestRequest.current.diff) onError(describeConfigError(e));
      }
    },
    [serverId, selected, onError],
  );

  const closeDiff = useCallback(() => setDiffFrom(null), []);

  const reset = useCallback(() => {
    setVersions([]);
    setBlame(null);
    setDiffFrom(null);
    setDiffFromContent('');
  }, []);

  return {
    versions,
    versionsLoading,
    diffFrom,
    diffFromContent,
    blame,
    loadHistory,
    openDiff,
    closeDiff,
    reset,
  };
}
