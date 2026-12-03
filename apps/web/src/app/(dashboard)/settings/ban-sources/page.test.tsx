// @vitest-environment happy-dom
// Reads need bans:read, changes bans:rules_manage: the controls follow the grants and self-hide on a 403.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MeProvider } from '@/lib/me-context';
import { json, meWith } from '@/test-support';
import BanSourcesPage from './page';

const source = (id: number, name: string, extra: Record<string, unknown> = {}) => ({
  id,
  name,
  format: 'squad_bans_cfg',
  field_map: null,
  trust: 'normal',
  reaction: 'alert',
  sync_interval_minutes: 60,
  enabled: true,
  has_auth_header: false,
  last_sync_at: '2026-12-03T10:00:00Z',
  last_status: 'ok',
  next_sync_at: '2026-12-03T11:00:00Z',
  failures: 0,
  active_bans: 12,
  created_at: '2026-12-01T00:00:00Z',
  updated_at: '2026-12-01T00:00:00Z',
  ...extra,
});
const A = source(1, 'SquadBanList');
const B = source(2, 'Старый список', {
  enabled: false,
  last_status: 'refused_mass_revoke',
  failures: 2,
});

interface Stub {
  items?: unknown[];
  list?: Response;
  mutation?: Response;
}

function stub(opts: Stub = {}) {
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
      if (method !== 'GET') return Promise.resolve(opts.mutation ?? json(A));
      return Promise.resolve(opts.list ?? json({ items: opts.items ?? [A, B] }));
    }),
  );
  return calls;
}

async function renderPage(permissions = ['bans:read', 'bans:rules_manage']) {
  render(
    <MeProvider initialMe={meWith(permissions)}>
      <BanSourcesPage />
    </MeProvider>,
  );
  await screen.findByRole('table');
}

async function rowAction(name: string, item: string) {
  await act(async () => {
    fireEvent.click(await screen.findByRole('button', { name: `Действия: ${name}` }));
  });
  return screen.findByRole('menuitem', { name: item });
}

const mutations = (calls: ReturnType<typeof stub>) => calls.filter((c) => c.method !== 'GET');

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('ban sources page', () => {
  it('lists sources from GET /ban-sources with sync state and a link to their bans', async () => {
    const calls = stub();
    await renderPage();
    const table = within(screen.getByRole('table'));
    expect(table.getByText('SquadBanList')).toBeInTheDocument();
    expect(table.getByText(/отклонена/)).toBeInTheDocument();
    expect(table.getByText(/сбоев подряд: 2/)).toBeInTheDocument();
    expect(table.getAllByRole('link', { name: '12' })[0]).toHaveAttribute(
      'href',
      '/external-bans?source=1&status=active',
    );
    expect(calls[0]?.url).toBe('/api/v1/ban-sources');
  });

  it('shows the empty state', async () => {
    stub({ items: [] });
    render(
      <MeProvider initialMe={meWith(['bans:read'])}>
        <BanSourcesPage />
      </MeProvider>,
    );
    expect(await screen.findByText('Источников пока нет')).toBeInTheDocument();
  });

  it('is read-only without bans:rules_manage', async () => {
    stub();
    await renderPage(['bans:read']);
    expect(screen.getByText('Только просмотр')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Новый источник' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Действия:/ })).not.toBeInTheDocument();
    expect(screen.getByRole('switch', { name: 'Включить источник SquadBanList' })).toBeDisabled();
  });

  it('explains a missing read permission', async () => {
    stub({
      list: json(
        {
          code: 'forbidden',
          message: 'no',
          details: { permission: 'bans:read' },
          request_id: null,
        },
        403,
      ),
    });
    render(
      <MeProvider initialMe={meWith([])}>
        <BanSourcesPage />
      </MeProvider>,
    );
    expect(await screen.findByText('Нет доступа')).toBeInTheDocument();
    expect(screen.getByText(/bans:read/)).toBeInTheDocument();
  });

  it('creates a source with POST /ban-sources', async () => {
    const calls = stub();
    await renderPage();
    fireEvent.click(screen.getByRole('button', { name: 'Новый источник' }));
    fireEvent.change(screen.getByLabelText('Название'), { target: { value: 'Новый' } });
    fireEvent.change(screen.getByLabelText('Адрес списка'), {
      target: { value: 'https://x.test/b.cfg' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Добавить' }));
    await waitFor(() => expect(mutations(calls)).toHaveLength(1));
    expect(mutations(calls)[0]).toMatchObject({
      url: '/api/v1/ban-sources',
      method: 'POST',
      body: {
        name: 'Новый',
        url: 'https://x.test/b.cfg',
        format: 'squad_bans_cfg',
        trust: 'normal',
        reaction: 'alert',
        sync_interval_minutes: 60,
        enabled: true,
      },
    });
    expect(await screen.findByText('Источник добавлен.')).toBeInTheDocument();
  });

  it('refuses a bad interval without calling the API', async () => {
    const calls = stub();
    await renderPage();
    fireEvent.click(screen.getByRole('button', { name: 'Новый источник' }));
    fireEvent.change(screen.getByLabelText('Название'), { target: { value: 'N' } });
    fireEvent.change(screen.getByLabelText('Адрес списка'), {
      target: { value: 'https://x.test' },
    });
    fireEvent.change(screen.getByLabelText(/Интервал/), { target: { value: '5' } });
    fireEvent.click(screen.getByRole('button', { name: 'Добавить' }));
    expect(
      await screen.findByText(/от 15 до 10080/, { selector: '[role="alert"], div, p' }),
    ).toBeInTheDocument();
    expect(mutations(calls)).toHaveLength(0);
  });

  it('edits through PUT without resending the write-only url', async () => {
    const calls = stub();
    await renderPage();
    fireEvent.click(await rowAction('SquadBanList', 'Изменить'));
    fireEvent.change(screen.getByLabelText('Название'), { target: { value: 'Переименован' } });
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }));
    await waitFor(() => expect(mutations(calls)).toHaveLength(1));
    const put = mutations(calls)[0];
    expect(put).toMatchObject({ url: '/api/v1/ban-sources/1', method: 'PUT' });
    expect(put?.body).toMatchObject({ name: 'Переименован', sync_interval_minutes: 60 });
    expect(put?.body).not.toHaveProperty('url');
    expect(put?.body).not.toHaveProperty('auth_header');
  });

  it('toggles enabled through PUT keeping the stored fields', async () => {
    const calls = stub();
    await renderPage();
    fireEvent.click(screen.getByRole('switch', { name: 'Включить источник SquadBanList' }));
    await waitFor(() => expect(mutations(calls)).toHaveLength(1));
    expect(mutations(calls)[0]?.body).toEqual({
      name: 'SquadBanList',
      format: 'squad_bans_cfg',
      field_map: null,
      trust: 'normal',
      reaction: 'alert',
      sync_interval_minutes: 60,
      enabled: false,
    });
  });

  it('syncs now and reports the counters', async () => {
    const calls = stub({
      mutation: json({ status: 'ok', fetched: 10, added: 3, updated: 1, revoked: 2 }),
    });
    await renderPage();
    fireEvent.click(await rowAction('SquadBanList', 'Синхронизировать'));
    expect(
      await screen.findByText('Синхронизация: в списке 10, новых 3, изменено 1, снято 2.'),
    ).toBeInTheDocument();
    expect(mutations(calls)[0]).toMatchObject({
      url: '/api/v1/ban-sources/1/sync',
      method: 'POST',
    });
  });

  it('deletes only after the name is typed', async () => {
    const calls = stub({ mutation: new Response(null, { status: 204 }) });
    await renderPage();
    fireEvent.click(await rowAction('SquadBanList', 'Удалить…'));
    const dialog = await screen.findByRole('dialog', { name: 'Удалить источник банов' });
    const confirm = within(dialog).getByRole('button', { name: 'Удалить источник' });
    expect(confirm).toBeDisabled();
    fireEvent.change(within(dialog).getByRole('textbox'), { target: { value: 'SquadBanList' } });
    fireEvent.click(confirm);
    await waitFor(() => expect(mutations(calls)).toHaveLength(1));
    expect(mutations(calls)[0]).toMatchObject({ url: '/api/v1/ban-sources/1', method: 'DELETE' });
    expect(await screen.findByText('Источник удалён.')).toBeInTheDocument();
  });

  it('translates source_exists and drops the controls on a 403', async () => {
    stub({
      mutation: json({ code: 'source_exists', message: 'x', details: null, request_id: null }, 409),
    });
    await renderPage();
    fireEvent.click(screen.getByRole('switch', { name: 'Включить источник SquadBanList' }));
    expect(await screen.findByText('Источник с таким названием уже есть.')).toBeInTheDocument();
    cleanup();
    stub({
      mutation: json(
        {
          code: 'forbidden',
          message: 'no',
          details: { permission: 'bans:rules_manage' },
          request_id: null,
        },
        403,
      ),
    });
    await renderPage();
    fireEvent.click(screen.getByRole('switch', { name: 'Включить источник SquadBanList' }));
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'Новый источник' })).not.toBeInTheDocument(),
    );
  });
});
