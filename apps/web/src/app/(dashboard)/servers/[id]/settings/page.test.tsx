// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { Suspense } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MeProvider } from '@/lib/me-context';
import { json, meWith } from '@/test-support';
import ServerSettingsPage from './page';

const SERVER = {
  id: 's1',
  name: 'Alpha',
  slot: 1,
  custom_ports: null,
  desired_state: 'running',
  observed_state: 'running',
  build_id: 'b-1',
  allowed_cpus: null,
  memory_max_mb: 8192,
  seed_live_at: 40,
  seed_hysteresis: 5,
  rns_id: 1,
  has_license: true,
  created_by_player_id: null,
  removed_at: null,
  removed_by_player_id: null,
  created_at: '2026-12-01T00:00:00Z',
  updated_at: '2026-12-01T00:00:00Z',
  ports: { game: 7787 },
  maintenance: null,
};

function stub(
  server: object = SERVER,
  mutation: Response = json({ job: { id: 'j', kind: 'x', state: 'queued' } }, 202),
) {
  const calls: Array<{ url: string; method: string; body: unknown }> = [];
  vi.stubGlobal(
    'fetch',
    vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      calls.push({
        url: String(input),
        method,
        body: init?.body ? JSON.parse(String(init.body)) : undefined,
      });
      return Promise.resolve(method === 'GET' ? json(server) : mutation);
    }),
  );
  return calls;
}

async function mount(permissions = ['servers:read', 'servers:control', 'servers:manage']) {
  await act(async () => {
    render(
      <MeProvider initialMe={meWith(permissions)}>
        <Suspense fallback={null}>
          <ServerSettingsPage params={Promise.resolve({ id: 's1' })} />
        </Suspense>
      </MeProvider>,
    );
  });
  await screen.findByText('Работает');
}

const mutations = (calls: ReturnType<typeof stub>) => calls.filter((c) => c.method !== 'GET');

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('server settings page', () => {
  it('shows the server state and parameters from GET /servers/{id}', async () => {
    const calls = stub();
    await mount();
    expect(screen.getByLabelText('Название')).toHaveValue('Alpha');
    expect(screen.getByLabelText('Память, МиБ')).toHaveValue('8192');
    expect(calls[0]?.url).toBe('/api/v1/servers/s1');
  });

  it('is read-only without servers:control and servers:manage', async () => {
    stub();
    await mount(['servers:read']);
    expect(screen.getByText('Только просмотр')).toBeInTheDocument();
    expect(screen.getByLabelText('Название')).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Остановить' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Сохранить' })).not.toBeInTheDocument();
  });

  it('PATCHes only the changed fields', async () => {
    const calls = stub(SERVER, json(SERVER));
    await mount();
    fireEvent.change(screen.getByLabelText('Название'), { target: { value: 'Beta' } });
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }));
    await waitFor(() => expect(mutations(calls)).toHaveLength(1));
    expect(mutations(calls)[0]).toEqual({
      url: '/api/v1/servers/s1',
      method: 'PATCH',
      body: { name: 'Beta' },
    });
  });

  it('refuses a bad value without calling the API', async () => {
    const calls = stub();
    await mount();
    fireEvent.change(screen.getByLabelText('Память, МиБ'), { target: { value: '100' } });
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }));
    expect(await screen.findByText(/Память — от 256/)).toBeInTheDocument();
    expect(mutations(calls)).toHaveLength(0);
  });

  it('stops only after a confirmation, with the chosen mode', async () => {
    const calls = stub();
    await mount();
    fireEvent.change(screen.getByLabelText('Остановка и перезапуск'), {
      target: { value: 'round_end' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Остановить' }));
    const dialog = await screen.findByRole('dialog');
    expect(mutations(calls)).toHaveLength(0);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Остановить' }));
    await waitFor(() => expect(mutations(calls)).toHaveLength(1));
    expect(mutations(calls)[0]).toEqual({
      url: '/api/v1/servers/s1/stop',
      method: 'POST',
      body: { mode: 'round_end' },
    });
  });

  it('starts a stopped server', async () => {
    const calls = stub({ ...SERVER, observed_state: 'stopped' });
    await act(async () => {
      render(
        <MeProvider initialMe={meWith(['servers:read', 'servers:control'])}>
          <Suspense fallback={null}>
            <ServerSettingsPage params={Promise.resolve({ id: 's1' })} />
          </Suspense>
        </MeProvider>,
      );
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Запустить' }));
    await waitFor(() => expect(mutations(calls)).toHaveLength(1));
    expect(mutations(calls)[0]?.url).toBe('/api/v1/servers/s1/start');
  });

  it('deletes only when the name is typed', async () => {
    const calls = stub(SERVER, new Response(null, { status: 204 }));
    await mount();
    fireEvent.click(screen.getByRole('button', { name: 'Удалить сервер' }));
    const dialog = await screen.findByRole('dialog');
    const confirmButton = within(dialog).getByRole('button', { name: 'Удалить сервер' });
    expect(confirmButton).toBeDisabled();
    fireEvent.change(within(dialog).getByLabelText('Название сервера'), {
      target: { value: 'Alpha' },
    });
    fireEvent.click(confirmButton);
    await waitFor(() => expect(mutations(calls)).toHaveLength(1));
    expect(mutations(calls)[0]).toEqual({
      url: '/api/v1/servers/s1',
      method: 'DELETE',
      body: { confirm: 'Alpha' },
    });
  });

  it('writes the licence with PUT and never shows the stored one', async () => {
    const calls = stub(SERVER, new Response(null, { status: 204 }));
    await mount();
    fireEvent.change(screen.getByLabelText('License.cfg'), { target: { value: 'KEY' } });
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить лицензию' }));
    await waitFor(() => expect(mutations(calls)).toHaveLength(1));
    expect(mutations(calls)[0]).toEqual({
      url: '/api/v1/servers/s1/license',
      method: 'PUT',
      body: { content: 'KEY' },
    });
  });

  it('shows the mapped text of a backend code', async () => {
    stub(SERVER, json({ code: 'name_taken', message: 'x', details: null, request_id: null }, 409));
    await mount();
    fireEvent.change(screen.getByLabelText('Название'), { target: { value: 'Beta' } });
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }));
    expect(await screen.findByText('Сервер с таким названием уже есть.')).toBeInTheDocument();
  });

  it('drops the controls after a 403', async () => {
    stub(
      SERVER,
      json(
        {
          code: 'forbidden',
          message: 'no',
          details: { permission: 'servers:manage' },
          request_id: null,
        },
        403,
      ),
    );
    await mount();
    fireEvent.change(screen.getByLabelText('Название'), { target: { value: 'Beta' } });
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }));
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'Сохранить' })).not.toBeInTheDocument(),
    );
  });

  it('explains a missing servers:read', async () => {
    stub();
    vi.stubGlobal(
      'fetch',
      vi.fn(() =>
        Promise.resolve(
          json(
            {
              code: 'forbidden',
              message: 'no',
              details: { permission: 'servers:read' },
              request_id: null,
            },
            403,
          ),
        ),
      ),
    );
    await act(async () => {
      render(
        <MeProvider initialMe={meWith([])}>
          <Suspense fallback={null}>
            <ServerSettingsPage params={Promise.resolve({ id: 's1' })} />
          </Suspense>
        </MeProvider>,
      );
    });
    expect(await screen.findByText('Нет доступа')).toBeInTheDocument();
  });
});
