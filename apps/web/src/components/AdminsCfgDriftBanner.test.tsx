// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AdminsCfgDriftBanner } from './AdminsCfgDriftBanner';

type Status = Record<string, unknown>;

/** Answers the drift poll with `status` and records every sync POST. */
function stubApi(status: Status) {
  const calls: string[] = [];
  const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push(`${init?.method ?? 'GET'} ${url.split('?')[0]}`);
    if (url.includes('/drift')) {
      return Promise.resolve(
        new Response(JSON.stringify({ server_id: 's1', status }), { status: 200 }),
      );
    }
    return Promise.resolve(new Response('{}', { status: 200 }));
  });
  vi.stubGlobal('fetch', fetchMock);
  return calls;
}

const HOUR_MS = 60 * 60_000;

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('AdminsCfgDriftBanner', () => {
  it('renders nothing while the file is in sync', async () => {
    stubApi({
      state: 'in_sync',
      last_synced_at: null,
      last_segment_hash: null,
      last_db_hash: null,
    });
    const { container } = render(<AdminsCfgDriftBanner serverId="s1" canSync />);

    await waitFor(() => expect(global.fetch).toHaveBeenCalled());
    expect(container).toBeEmptyDOMElement();
  });

  it('stays quiet through a short bridge outage', async () => {
    // A bridge restart resolves itself well inside the debounce window; a
    // banner there would flicker on every routine restart.
    stubApi({
      state: 'unreachable',
      last_synced_at: null,
      last_segment_hash: null,
      last_db_hash: null,
      unreachable_since: new Date(Date.now() - 5_000).toISOString(),
    });
    const { container } = render(<AdminsCfgDriftBanner serverId="s1" canSync />);

    await waitFor(() => expect(global.fetch).toHaveBeenCalled());
    expect(container).toBeEmptyDOMElement();
  });

  it('announces a sustained outage as an alert and offers a retry', async () => {
    stubApi({
      state: 'unreachable',
      last_synced_at: null,
      last_segment_hash: null,
      last_db_hash: null,
      unreachable_since: new Date(Date.now() - 3 * HOUR_MS).toISOString(),
      error: 'bridge timeout',
    });
    render(<AdminsCfgDriftBanner serverId="s1" canSync />);

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Admins.cfg уже 3 часов');
    expect(alert).toHaveTextContent('bridge timeout');
    expect(screen.getByRole('button', { name: 'Повторить синхронизацию' })).toBeInTheDocument();
  });

  it('reports drift in Russian and syncs on demand', async () => {
    const calls = stubApi({
      state: 'drift',
      last_synced_at: null,
      last_segment_hash: 'aaa',
      last_db_hash: 'bbb',
    });
    render(<AdminsCfgDriftBanner serverId="s1" canSync />);

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('изменён вне панели');

    fireEvent.click(screen.getByRole('button', { name: 'Синхронизировать' }));

    await waitFor(() => expect(calls).toContain('POST /api/v1/admins-cfg/sync'));
  });

  it('hides the sync button from a viewer without admin_group:edit', async () => {
    stubApi({
      state: 'drift',
      last_synced_at: null,
      last_segment_hash: 'aaa',
      last_db_hash: 'bbb',
    });
    render(<AdminsCfgDriftBanner serverId="s1" canSync={false} />);

    expect(await screen.findByRole('alert')).toHaveTextContent('изменён вне панели');
    expect(screen.queryByRole('button', { name: 'Синхронизировать' })).toBeNull();
  });

  it('shows an error instead of an unhandled rejection when the sync request fails', async () => {
    const drift = {
      state: 'drift',
      last_synced_at: null,
      last_segment_hash: 'aaa',
      last_db_hash: 'bbb',
    };
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL) =>
        String(input).includes('/drift')
          ? Promise.resolve(new Response(JSON.stringify({ server_id: 's1', status: drift })))
          : Promise.reject(new TypeError('offline')),
      ),
    );
    render(<AdminsCfgDriftBanner serverId="s1" canSync />);

    await screen.findByRole('alert');
    fireEvent.click(screen.getByRole('button', { name: 'Синхронизировать' }));

    expect(await screen.findByText('Не удалось связаться с API')).toBeInTheDocument();
  });

  it('stops polling once the drift endpoint answers 403', async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn(() => Promise.resolve(new Response('{}', { status: 403 })));
    vi.stubGlobal('fetch', fetchMock);
    try {
      render(<AdminsCfgDriftBanner serverId="s1" canSync />);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(90_000);
      });

      expect(fetchMock).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('maps a sync error code to Russian text instead of showing the raw code', async () => {
    const drift = {
      state: 'drift',
      last_synced_at: null,
      last_segment_hash: 'aaa',
      last_db_hash: 'bbb',
    };
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL) =>
        String(input).includes('/drift')
          ? Promise.resolve(new Response(JSON.stringify({ server_id: 's1', status: drift })))
          : Promise.resolve(new Response(JSON.stringify({ error: 'forbidden' }), { status: 403 })),
      ),
    );
    render(<AdminsCfgDriftBanner serverId="s1" canSync />);

    await screen.findByRole('alert');
    fireEvent.click(screen.getByRole('button', { name: 'Синхронизировать' }));

    expect(await screen.findByText('Недостаточно прав для синхронизации')).toBeInTheDocument();
    expect(screen.queryByText(/forbidden/)).toBeNull();
  });

  it('explains the 409 of a server that pulls the admin list instead of showing the raw code', async () => {
    const drift = {
      state: 'drift',
      last_synced_at: null,
      last_segment_hash: 'aaa',
      last_db_hash: 'bbb',
    };
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL) =>
        String(input).includes('/drift')
          ? Promise.resolve(new Response(JSON.stringify({ server_id: 's1', status: drift })))
          : Promise.resolve(
              new Response(JSON.stringify({ error: 'admins_via_remote_list' }), { status: 409 }),
            ),
      ),
    );
    render(<AdminsCfgDriftBanner serverId="s1" canSync />);

    await screen.findByRole('alert');
    fireEvent.click(screen.getByRole('button', { name: 'Синхронизировать' }));

    expect(await screen.findByText(/ссылке с панели/)).toBeInTheDocument();
    expect(screen.queryByText(/admins_via_remote_list/)).toBeNull();
  });

  it('keeps the sync button busy until the follow-up status refresh finished', async () => {
    vi.useFakeTimers();
    let driftReads = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL) => {
        if (!String(input).includes('/drift')) {
          return Promise.resolve(new Response('{}', { status: 200 }));
        }
        driftReads += 1;
        const state = driftReads === 1 ? 'drift' : 'in_sync';
        const status = {
          state,
          last_synced_at: null,
          last_segment_hash: 'aaa',
          last_db_hash: 'bbb',
        };
        return Promise.resolve(new Response(JSON.stringify({ server_id: 's1', status })));
      }),
    );
    try {
      render(<AdminsCfgDriftBanner serverId="s1" canSync />);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      fireEvent.click(screen.getByRole('button', { name: 'Синхронизировать' }));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1_000);
      });

      // POST has long finished, the refresh is still pending: no second click allowed.
      expect(screen.getByRole('button', { name: 'Синхронизировать' })).toBeDisabled();
      expect(driftReads).toBe(1);

      await act(async () => {
        await vi.advanceTimersByTimeAsync(1_000);
      });
      expect(driftReads).toBe(2);
      expect(screen.queryByRole('button', { name: 'Синхронизировать' })).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
});
