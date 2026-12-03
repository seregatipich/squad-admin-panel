'use client';
import { type RefObject, useCallback, useMemo, useState } from 'react';
import { useApiResource } from '@/lib/use-polled-resource';
import {
  configPath,
  type FileStateDto,
  fetchConfigFile,
  fetchConfigVersion,
  resolveConfigDrift,
  toDriftItems,
} from './config-api';
import { describeConfigError, isHardFailure, POLL_MS } from './config-model';
import type { DriftDiff, DriftItem } from './DriftPanel';

/**
 * Config drift banner and its resolution: files whose content on
 * disk diverged from the last version the panel stored. The state is polled
 * (best-effort: a transient error keeps the last known state) while the tab is
 * visible.
 *
 * @param serverId Server whose files are checked.
 * @param selectedRef Always holds the open file's name, so resolving the open
 *   file reloads it.
 * @param onError Receives the text of a failed request; `null` clears it.
 * @param onMessage Receives the confirmation text of a resolution; `null` clears it.
 * @param reloadFile Reloads the open file after its drift was resolved; it clears
 *   the page's message, so the confirmation is reported once it has finished.
 * @returns The drifted items, the open diff, the busy file name and the actions.
 */
export function useConfigDrift(
  serverId: string,
  selectedRef: RefObject<string | null>,
  onError: (message: string | null) => void,
  onMessage: (message: string | null) => void,
  reloadFile: (name: string) => Promise<void>,
) {
  const [driftDiff, setDriftDiff] = useState<DriftDiff | null>(null);
  const [driftBusy, setDriftBusy] = useState<string | null>(null);

  // No drift route: the file list carries `drifted` and the latest version of every file.
  const { data: driftData, refresh: refreshDrift } = useApiResource<{ items: FileStateDto[] }>(
    configPath(serverId),
    { intervalMs: POLL_MS, pauseWhenHidden: true, stopPolling: isHardFailure },
  );
  const driftItems = useMemo(
    () => toDriftItems(driftData?.items ?? []).filter((i) => i.state === 'drift'),
    [driftData],
  );

  const openDriftDiff = useCallback(
    async (item: DriftItem) => {
      onError(null);
      try {
        let tip = '';
        if (item.tip_version_id) {
          tip = (await fetchConfigVersion(serverId, item.name, item.tip_version_id)).content;
        }
        const disk = (await fetchConfigFile(serverId, item.name)).content;
        setDriftDiff({ name: item.name, tip, disk });
      } catch (e) {
        onError(describeConfigError(e));
      }
    },
    [serverId, onError],
  );

  const closeDriftDiff = useCallback(() => setDriftDiff(null), []);

  const resolveDrift = useCallback(
    async (name: string, action: 'accept' | 'revert') => {
      setDriftBusy(name);
      onError(null);
      onMessage(null);
      try {
        const item = driftItems.find((candidate) => candidate.name === name);
        if (!item) throw new Error(`${name}: файл уже совпадает с версией панели`);
        await resolveConfigDrift(serverId, item, action);
        setDriftDiff(null);
        await refreshDrift();
        if (selectedRef.current === name) await reloadFile(name);
        // After the reload: reloading the file clears the page's message.
        onMessage(
          action === 'accept'
            ? `${name}: правка с диска принята как новая версия`
            : `${name}: файл восстановлен из версии панели`,
        );
      } catch (e) {
        onError(describeConfigError(e));
      } finally {
        setDriftBusy(null);
      }
    },
    [serverId, driftItems, selectedRef, onError, onMessage, refreshDrift, reloadFile],
  );

  return {
    driftItems,
    driftDiff,
    driftBusy,
    refreshDrift,
    openDriftDiff,
    closeDriftDiff,
    resolveDrift,
  };
}
