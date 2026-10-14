// @vitest-environment happy-dom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { json } from '@/test-support';
import type { DriftItem } from './DriftPanel';
import { useConfigDrift } from './useConfigDrift';

function driftItem(name: string, state: DriftItem['state'], tip: string | null): DriftItem {
  return { name, state, disk_sha256: 'disk', version_sha256: 'version', tip_version_id: tip };
}

const DRIFT_ITEM = driftItem('Admins.cfg', 'drift', 'v9');
const CLEAN_ITEM = driftItem('Rcon.cfg', 'in_sync', null);

type Route = (init?: RequestInit) => Response;

function stubApi(routes: Record<string, Route>) {
  const calls: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const key = `${init?.method ?? 'GET'} ${String(input)}`;
      calls.push(key);
      const route = routes[key];
      if (!route) return Promise.reject(new Error(`unexpected fetch: ${key}`));
      return Promise.resolve(route(init));
    }),
  );
  return calls;
}

const DRIFT_PATH = 'GET /api/v1/servers/srv-1/configs/drift';

function setup(selected: string | null = null) {
  const onError = vi.fn();
  const onMessage = vi.fn();
  const reloadFile = vi.fn().mockResolvedValue(undefined);
  const selectedRef = { current: selected };
  const hook = renderHook(() =>
    useConfigDrift('srv-1', selectedRef, onError, onMessage, reloadFile),
  );
  return { ...hook, onError, onMessage, reloadFile };
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('useConfigDrift', () => {
  it('lists only the files that drifted', async () => {
    stubApi({ [DRIFT_PATH]: () => json({ items: [DRIFT_ITEM, CLEAN_ITEM] }) });

    const { result } = setup();

    await waitFor(() => expect(result.current.driftItems).toEqual([DRIFT_ITEM]));
  });

  it('opens a diff of the stored tip against the disk content', async () => {
    stubApi({
      [DRIFT_PATH]: () => json({ items: [DRIFT_ITEM] }),
      'GET /api/v1/servers/srv-1/configs/Admins.cfg/versions/v9': () => json({ content: 'stored' }),
      'GET /api/v1/servers/srv-1/configs/Admins.cfg': () => json({ content: 'on disk' }),
    });
    const { result, onError } = setup();

    await act(() => result.current.openDriftDiff(DRIFT_ITEM));

    expect(onError).toHaveBeenCalledWith(null);
    expect(result.current.driftDiff).toEqual({
      name: 'Admins.cfg',
      tip: 'stored',
      disk: 'on disk',
    });

    act(() => result.current.closeDriftDiff());
    expect(result.current.driftDiff).toBeNull();
  });

  it('diffs against an empty tip for a file the panel never stored', async () => {
    const calls = stubApi({
      [DRIFT_PATH]: () => json({ items: [] }),
      'GET /api/v1/servers/srv-1/configs/New.cfg': () => json({ content: 'fresh' }),
    });
    const { result } = setup();

    await act(() => result.current.openDriftDiff(driftItem('New.cfg', 'drift', null)));

    expect(result.current.driftDiff).toEqual({ name: 'New.cfg', tip: '', disk: 'fresh' });
    expect(calls.some((call) => call.includes('/versions/'))).toBe(false);
  });

  it('reports a failed diff load', async () => {
    stubApi({
      [DRIFT_PATH]: () => json({ items: [] }),
      'GET /api/v1/servers/srv-1/configs/Admins.cfg/versions/v9': () => json({ error: 'x' }, 500),
    });
    const { result, onError } = setup();

    await act(() => result.current.openDriftDiff(DRIFT_ITEM));

    expect(onError).toHaveBeenLastCalledWith(expect.any(String));
    expect(result.current.driftDiff).toBeNull();
  });

  it('accepts the disk edit, refreshes the banner and reports once the open file reloaded', async () => {
    const calls = stubApi({
      [DRIFT_PATH]: () => json({ items: [DRIFT_ITEM] }),
      'POST /api/v1/servers/srv-1/configs/Admins.cfg/drift/accept': () => json({}),
    });
    const { result, onMessage, reloadFile } = setup('Admins.cfg');
    await waitFor(() => expect(result.current.driftItems).toHaveLength(1));

    await act(() => result.current.resolveDrift('Admins.cfg', 'accept'));

    expect(calls).toContain('POST /api/v1/servers/srv-1/configs/Admins.cfg/drift/accept');
    expect(reloadFile).toHaveBeenCalledWith('Admins.cfg');
    expect(onMessage).toHaveBeenLastCalledWith(
      'Admins.cfg: правка с диска принята как новая версия',
    );
    expect(reloadFile.mock.invocationCallOrder[0]).toBeLessThan(
      onMessage.mock.invocationCallOrder.at(-1) ?? 0,
    );
    expect(result.current.driftBusy).toBeNull();
  });

  it('does not reload a file that is not open when reverting it', async () => {
    stubApi({
      [DRIFT_PATH]: () => json({ items: [DRIFT_ITEM] }),
      'POST /api/v1/servers/srv-1/configs/Admins.cfg/drift/revert': () => json({}),
    });
    const { result, onMessage, reloadFile } = setup('Rcon.cfg');

    await act(() => result.current.resolveDrift('Admins.cfg', 'revert'));

    expect(reloadFile).not.toHaveBeenCalled();
    expect(onMessage).toHaveBeenLastCalledWith('Admins.cfg: файл восстановлен из версии панели');
  });

  it('reports a failed resolution and frees the busy flag', async () => {
    stubApi({
      [DRIFT_PATH]: () => json({ items: [DRIFT_ITEM] }),
      'POST /api/v1/servers/srv-1/configs/Admins.cfg/drift/accept': () => json({ error: 'x' }, 500),
    });
    const { result, onError, onMessage } = setup('Admins.cfg');

    await act(() => result.current.resolveDrift('Admins.cfg', 'accept'));

    expect(onError).toHaveBeenLastCalledWith(expect.any(String));
    expect(onMessage).toHaveBeenCalledTimes(1);
    expect(onMessage).toHaveBeenCalledWith(null);
    expect(result.current.driftBusy).toBeNull();
  });
});
