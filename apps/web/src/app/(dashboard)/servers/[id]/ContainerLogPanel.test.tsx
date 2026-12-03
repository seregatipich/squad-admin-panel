// @vitest-environment happy-dom
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ContainerLogPanel, toLogEntries } from './ContainerLogPanel';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('toLogEntries', () => {
  it('splits the text tail into rows and drops the trailing newline', () => {
    expect(toLogEntries('a\nb\n').map((row) => row.message)).toEqual(['a', 'b']);
    expect(toLogEntries('')).toEqual([]);
  });
});

describe('ContainerLogPanel', () => {
  it('reads the text tail of GET /servers/{id}/log with lines=200', async () => {
    const fetchMock = vi.fn(
      async () => new Response('LogSquad: ready\nLogNet: join\n', { status: 200 }),
    );
    vi.stubGlobal('fetch', fetchMock);
    await act(async () => {
      render(
        <ContainerLogPanel
          serverId="s1"
          logsEnabled
          containerLogsExist
          canDownloadLogs
          serverStatus="running"
          statusLabel="работает"
        />,
      );
    });
    expect(await screen.findByText('LogSquad: ready')).toBeInTheDocument();
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('/api/v1/servers/s1/log?lines=200');
    expect(new Headers(init.headers).get('accept')).toBe('text/plain');
  });

  it('asks nothing while logs are disabled', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    await act(async () => {
      render(
        <ContainerLogPanel
          serverId="s1"
          logsEnabled={false}
          containerLogsExist={false}
          canDownloadLogs
          serverStatus="stopped"
          statusLabel="остановлен"
        />,
      );
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
