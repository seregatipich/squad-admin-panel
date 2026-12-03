// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MeProvider } from '@/lib/me-context';
import { json, meWith } from '@/test-support';
import AltDetectionPage from './page';

const SETTINGS = {
  shared_ip: 50,
  shared_name: 25,
  created_after_last_ban: 15,
  close_steam_id: 10,
  close_steam_id_range: 10000,
  coplay: -30,
  coplay_min_hours: 10,
  max_candidates: 1000,
};
const IPS = [{ cidr: '10.0.0.0/8', comment: 'офис', created_at: '2026-12-01T00:00:00Z' }];

function stub(opts: { settings?: Response; ips?: Response; mutation?: Response } = {}) {
  const calls: Array<{ url: string; method: string; body: unknown }> = [];
  vi.stubGlobal(
    'fetch',
    vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      calls.push({ url, method, body: init?.body ? JSON.parse(String(init.body)) : undefined });
      if (method !== 'GET') return Promise.resolve(opts.mutation ?? json(SETTINGS));
      if (url.endsWith('/ignored-ips')) return Promise.resolve(opts.ips ?? json({ items: IPS }));
      return Promise.resolve(opts.settings ?? json(SETTINGS));
    }),
  );
  return calls;
}

async function renderPage(permissions = ['alts:read', 'alts:manage']) {
  render(
    <MeProvider initialMe={meWith(permissions)}>
      <AltDetectionPage />
    </MeProvider>,
  );
  await screen.findByLabelText('Общий IP');
}

const mutations = (calls: ReturnType<typeof stub>) => calls.filter((c) => c.method !== 'GET');

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('alt detection page', () => {
  it('shows the stored scoring and the ignored networks', async () => {
    const calls = stub();
    await renderPage();
    expect(screen.getByLabelText('Общий IP')).toHaveValue('50');
    expect(screen.getByLabelText('Совместная игра')).toHaveValue('-30');
    expect(await screen.findByText('10.0.0.0/8')).toBeInTheDocument();
    expect(calls.map((c) => c.url).sort()).toEqual([
      '/api/v1/settings/alt-detection',
      '/api/v1/settings/alt-detection/ignored-ips',
    ]);
  });

  it('is read-only without alts:manage', async () => {
    stub();
    await renderPage(['alts:read']);
    expect(screen.getByText('Только просмотр')).toBeInTheDocument();
    expect(screen.getByLabelText('Общий IP')).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Сохранить' })).not.toBeInTheDocument();
    expect(await screen.findByText('10.0.0.0/8')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Убрать' })).not.toBeInTheDocument();
  });

  it('explains a missing permission', async () => {
    stub({
      settings: json(
        {
          code: 'forbidden',
          message: 'no',
          details: { permission: 'alts:read' },
          request_id: null,
        },
        403,
      ),
    });
    render(
      <MeProvider initialMe={meWith([])}>
        <AltDetectionPage />
      </MeProvider>,
    );
    expect(await screen.findByText('Нет доступа')).toBeInTheDocument();
  });

  it('saves the whole scoring with PUT', async () => {
    const calls = stub();
    await renderPage();
    fireEvent.change(screen.getByLabelText('Общий IP'), { target: { value: '60' } });
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }));
    await waitFor(() => expect(mutations(calls)).toHaveLength(1));
    expect(mutations(calls)[0]).toMatchObject({
      url: '/api/v1/settings/alt-detection',
      method: 'PUT',
      body: { ...SETTINGS, shared_ip: 60 },
    });
    expect(await screen.findByText('Настройки сохранены.')).toBeInTheDocument();
  });

  it('refuses out-of-range scoring without calling the API', async () => {
    const calls = stub();
    await renderPage();
    fireEvent.change(screen.getByLabelText('Общий IP'), { target: { value: '1001' } });
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }));
    expect(await screen.findByText(/Очки — от -1000 до 1000/)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Общий IP'), { target: { value: '5' } });
    fireEvent.change(screen.getByLabelText('Кандидатов на игрока'), { target: { value: '0' } });
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }));
    expect(
      await screen.findByText(/от 1 до 1000/, { selector: '[role="alert"] *, div' }),
    ).toBeInTheDocument();
    expect(mutations(calls)).toHaveLength(0);
  });

  it('adds an ignored network with POST and refuses a bad one locally', async () => {
    const calls = stub({ mutation: json(IPS[0], 201) });
    await renderPage();
    fireEvent.change(screen.getByLabelText('IP или CIDR'), { target: { value: 'abc' } });
    fireEvent.click(screen.getByRole('button', { name: 'Добавить' }));
    expect(await screen.findByText('Некорректный IP-адрес или CIDR-блок.')).toBeInTheDocument();
    expect(mutations(calls)).toHaveLength(0);
    fireEvent.change(screen.getByLabelText('IP или CIDR'), { target: { value: '203.0.113.7' } });
    fireEvent.change(screen.getByLabelText('Комментарий'), { target: { value: 'кафе' } });
    fireEvent.click(screen.getByRole('button', { name: 'Добавить' }));
    await waitFor(() => expect(mutations(calls)).toHaveLength(1));
    expect(mutations(calls)[0]).toMatchObject({
      url: '/api/v1/settings/alt-detection/ignored-ips',
      method: 'POST',
      body: { cidr: '203.0.113.7', comment: 'кафе' },
    });
  });

  it('removes a network with DELETE and the cidr in the body', async () => {
    const calls = stub({ mutation: new Response(null, { status: 204 }) });
    await renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Убрать' }));
    const dialog = await screen.findByRole('dialog', { name: 'Убрать исключение' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Убрать' }));
    await waitFor(() => expect(mutations(calls)).toHaveLength(1));
    expect(mutations(calls)[0]).toMatchObject({
      url: '/api/v1/settings/alt-detection/ignored-ips',
      method: 'DELETE',
      body: { cidr: '10.0.0.0/8' },
    });
  });

  it('drops the controls once a mutation answers 403', async () => {
    stub({
      mutation: json(
        {
          code: 'forbidden',
          message: 'no',
          details: { permission: 'alts:manage' },
          request_id: null,
        },
        403,
      ),
    });
    await renderPage();
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }));
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'Сохранить' })).not.toBeInTheDocument(),
    );
  });
});
