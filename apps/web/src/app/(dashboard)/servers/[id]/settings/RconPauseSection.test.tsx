// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RconPauseSection } from './RconPauseSection';

const URL_PAUSE = '/api/v1/servers/srv-1/rcon-pause';

function stubFetch(me: { squad_permissions: string[]; permissions: string[] }, putStatus = 200) {
  const puts: unknown[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === '/api/v1/me') return new Response(JSON.stringify(me));
      if (url === URL_PAUSE && init?.method === 'PUT') {
        puts.push(JSON.parse(String(init.body)));
        return putStatus === 200
          ? new Response(JSON.stringify({ until: '2026-10-27T18:45:00.000Z' }))
          : new Response(JSON.stringify({ error: 'forbidden' }), { status: putStatus });
      }
      throw new Error(`unexpected fetch: ${init?.method ?? 'GET'} ${url}`);
    }),
  );
  return puts;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('RconPauseSection', () => {
  it('is hidden without the manageserver squad permission or the server:rcon_pause key', async () => {
    stubFetch({ squad_permissions: [], permissions: ['server:rcon_pause'] });
    const { container } = render(<RconPauseSection serverId="srv-1" />);
    await waitFor(() => expect(globalThis.fetch).toHaveBeenCalled());
    expect(container).toBeEmptyDOMElement();
    cleanup();

    stubFetch({ squad_permissions: ['manageserver'], permissions: [] });
    const second = render(<RconPauseSection serverId="srv-1" />);
    await waitFor(() => expect(globalThis.fetch).toHaveBeenCalled());
    expect(second.container).toBeEmptyDOMElement();
  });

  it('pauses for the chosen length and confirms until when', async () => {
    const puts = stubFetch({
      squad_permissions: ['manageserver'],
      permissions: ['server:rcon_pause'],
    });
    render(<RconPauseSection serverId="srv-1" />);

    fireEvent.change(await screen.findByLabelText('Длительность паузы RCON'), {
      target: { value: '120' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Приостановить RCON' }));

    expect(await screen.findByText(/RCON приостановлен до/)).toBeInTheDocument();
    expect(puts).toEqual([{ minutes: 120 }]);
  });

  it('defaults to 30 minutes', async () => {
    const puts = stubFetch({
      squad_permissions: ['manageserver'],
      permissions: ['server:rcon_pause'],
    });
    render(<RconPauseSection serverId="srv-1" />);

    fireEvent.click(await screen.findByRole('button', { name: 'Приостановить RCON' }));

    await waitFor(() => expect(puts).toEqual([{ minutes: 30 }]));
  });

  it('reports a refused request instead of claiming a pause', async () => {
    stubFetch({ squad_permissions: ['manageserver'], permissions: ['server:rcon_pause'] }, 403);
    render(<RconPauseSection serverId="srv-1" />);

    fireEvent.click(await screen.findByRole('button', { name: 'Приостановить RCON' }));

    await waitFor(() => expect(screen.getByRole('alert')).toBeInTheDocument());
    expect(screen.queryByText(/RCON приостановлен до/)).not.toBeInTheDocument();
  });
});
