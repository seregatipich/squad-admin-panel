// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { Suspense } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({
  redirect: vi.fn(),
  useRouter: vi.fn(() => ({ push: vi.fn(), refresh: vi.fn() })),
  usePathname: vi.fn(() => '/servers/abc'),
  useSearchParams: vi.fn(() => new URLSearchParams()),
}));
vi.mock('@/components/AdminsCfgDriftBanner', () => ({ AdminsCfgDriftBanner: () => null }));
vi.mock('@/components/BroadcastComposer', () => ({ BroadcastComposer: () => null }));
vi.mock('@/components/LogConsole', () => ({ LogConsole: () => null }));
vi.mock('@/components/ServerLogFiles', () => ({ ServerLogFiles: () => null }));
vi.mock('./ChatPanel', () => ({ ChatPanel: () => <section aria-label="Чат сервера" /> }));
vi.mock('./live-players', () => ({
  LivePlayers: () => <section aria-label="Игроки онлайн" />,
}));
vi.mock('./map-widget', () => ({ MapWidget: () => null }));
vi.mock('@/lib/use-live-bus', () => ({ useLiveSubscription: () => undefined }));
vi.mock('@/lib/ws-backoff', () => ({ nextBackoffMs: vi.fn(() => 1000) }));

import ServerDetailPage from './page';

const SERVER_ID = '019dbac8-ceb0-77ab-859b-bfa9a282ee2c';
const UNTIL = '2026-10-27T18:45:00.000Z';
const PAUSE_URL = `/api/v1/servers/${SERVER_ID}/rcon-pause`;

function stubFetch(permissions: string[], rconStatus: Record<string, unknown>) {
  let status = rconStatus;
  const calls: Array<{ method: string; url: string }> = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? 'GET').toUpperCase();
      calls.push({ method, url });
      if (url === '/api/v1/me') {
        return new Response(JSON.stringify({ squad_permissions: [], permissions }));
      }
      if (url === PAUSE_URL && method === 'DELETE') {
        status = { state: 'connecting' };
        return new Response(JSON.stringify({ lifted: true }));
      }
      if (url === `/api/v1/servers/${SERVER_ID}`) {
        return new Response(
          JSON.stringify({
            server: {
              id: SERVER_ID,
              display_name: 'Test Server',
              slug: 'test-server',
              status: 'running',
              created_at: '2026-01-01T00:00:00.000Z',
              updated_at: '2026-01-01T00:00:00.000Z',
            },
            settings: null,
            rcon_status: status,
            container: null,
            host: null,
          }),
        );
      }
      throw new Error(`unexpected fetch: ${method} ${url}`);
    }),
  );
  return calls;
}

async function renderPage() {
  await act(async () => {
    render(
      <Suspense fallback={null}>
        <ServerDetailPage params={Promise.resolve({ id: SERVER_ID })} />
      </Suspense>,
    );
  });
  await screen.findByRole('region', { name: 'Игроки онлайн' });
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('ServerDetailPage while RCON is paused by an operator (#194)', () => {
  const paused = { state: 'paused', until: UNTIL, by_name: 'Оператор' };

  it('shows a warning banner with the operator, not an outage', async () => {
    stubFetch([], paused);

    await renderPage();

    expect(screen.getByText(/RCON приостановлен до/)).toBeInTheDocument();
    expect(screen.getByText(/\(Оператор\)/)).toBeInTheDocument();
    expect(screen.queryByText('нет связи')).not.toBeInTheDocument();
  });

  it('offers the resume button only to a user holding server:rcon_pause', async () => {
    stubFetch([], paused);
    await renderPage();
    expect(screen.queryByRole('button', { name: 'Возобновить' })).not.toBeInTheDocument();
    cleanup();

    stubFetch(['server:rcon_pause'], paused);
    await renderPage();
    expect(await screen.findByRole('button', { name: 'Возобновить' })).toBeInTheDocument();
  });

  it('lifts the pause with DELETE and clears the banner', async () => {
    const calls = stubFetch(['server:rcon_pause'], paused);
    await renderPage();

    fireEvent.click(await screen.findByRole('button', { name: 'Возобновить' }));

    await waitFor(() => expect(calls).toContainEqual({ method: 'DELETE', url: PAUSE_URL }));
    await waitFor(() =>
      expect(screen.queryByText(/RCON приостановлен до/)).not.toBeInTheDocument(),
    );
  });

  it('shows no banner for a connected server', async () => {
    stubFetch(['server:rcon_pause'], { state: 'connected' });

    await renderPage();

    expect(screen.queryByText(/RCON приостановлен/)).not.toBeInTheDocument();
  });
});
