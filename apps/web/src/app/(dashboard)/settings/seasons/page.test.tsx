// @vitest-environment happy-dom
// Mutations need stats:manage (the route's permission): the controls follow the operator's grants and
// still self-hide on a 403.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MeProvider } from '@/lib/me-context';
import { json, meWith } from '@/test-support';
import SeasonsSettingsPage from './page';

const season = (id: number, name: string, state: string, extra: Record<string, unknown> = {}) => ({
  id,
  name,
  state,
  starts_at: '2026-06-01T00:00:00Z',
  ends_at: '2026-08-31T00:00:00Z',
  frozen_at: null,
  created_at: '2026-05-01T00:00:00Z',
  updated_at: '2026-05-01T00:00:00Z',
  ...extra,
});
const ACTIVE = season(3, 'Лето 2026', 'active');
const UPCOMING = season(4, 'Осень 2026', 'upcoming');
const CLOSED = season(2, 'Зима 2025', 'closed', { frozen_at: '2026-03-01T00:00:00Z' });

interface Stub {
  items?: unknown[];
  listResponse?: Response;
  mutation?: Response;
}

function stub(opts: Stub = {}) {
  const calls: Array<{ url: string; method: string; body: unknown }> = [];
  vi.stubGlobal(
    'fetch',
    vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      calls.push({ url, method, body: init?.body ? JSON.parse(String(init.body)) : undefined });
      if (method !== 'GET') return Promise.resolve(opts.mutation ?? json(ACTIVE));
      if (opts.listResponse) return Promise.resolve(opts.listResponse);
      return Promise.resolve(
        json({ items: opts.items ?? [ACTIVE, UPCOMING, CLOSED], next_cursor: null }),
      );
    }),
  );
  return calls;
}

async function renderPage(permissions: string[] = ['stats:manage']) {
  render(
    <MeProvider initialMe={meWith(permissions)}>
      <SeasonsSettingsPage />
    </MeProvider>,
  );
  await screen.findByText('Все сезоны');
}

async function rowAction(name: string, item: string) {
  await act(async () => {
    fireEvent.click(await screen.findByRole('button', { name: `Действия: ${name}` }));
  });
  return screen.findByRole('menuitem', { name: item });
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('seasons settings page', () => {
  it('lists seasons from GET /seasons with range and state', async () => {
    const calls = stub();
    await renderPage();
    const table = within(await screen.findByRole('table'));
    expect(await table.findByText('Лето 2026')).toBeInTheDocument();
    expect(table.getByText('Активный')).toBeInTheDocument();
    expect(table.getByText('Запланирован')).toBeInTheDocument();
    expect(table.getByText('Закрыт')).toBeInTheDocument();
    expect(table.getAllByText('01.06.2026 — 31.08.2026').length).toBeGreaterThan(0);
    expect(calls[0]?.url).toBe('/api/v1/seasons?limit=200');
  });

  it('shows the empty state', async () => {
    stub({ items: [] });
    await renderPage();
    expect(await screen.findByText('Сезонов пока нет')).toBeInTheDocument();
  });

  it('is read-only without stats:manage', async () => {
    stub();
    await renderPage(['matches:read']);
    expect(screen.queryByRole('button', { name: 'Новый сезон' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Действия:/ })).not.toBeInTheDocument();
    expect(screen.getByText(/stats:manage/)).toBeInTheDocument();
  });

  it('explains a missing read permission', async () => {
    stub({
      listResponse: json(
        {
          code: 'forbidden',
          message: 'no',
          details: { permission: 'matches:read' },
          request_id: null,
        },
        403,
      ),
    });
    render(
      <MeProvider initialMe={meWith([])}>
        <SeasonsSettingsPage />
      </MeProvider>,
    );
    expect(await screen.findByText('Нет доступа')).toBeInTheDocument();
  });

  it('creates a season with POST /seasons and ISO instants, without a state', async () => {
    const calls = stub();
    await renderPage();
    fireEvent.click(screen.getByRole('button', { name: 'Новый сезон' }));
    fireEvent.change(screen.getByLabelText(/Название/), { target: { value: 'Весна 2027' } });
    for (const [label, value] of [
      [/Начало/, '01.03.2027'],
      [/Окончание/, '31.05.2027'],
    ] as const) {
      const input = screen.getByLabelText(label);
      fireEvent.change(input, { target: { value } });
      fireEvent.blur(input);
    }
    fireEvent.click(screen.getByRole('button', { name: 'Создать' }));
    await waitFor(() => expect(calls.some((c) => c.method === 'POST')).toBe(true));
    const post = calls.find((c) => c.method === 'POST');
    expect(post?.url).toBe('/api/v1/seasons');
    expect(post?.body).toEqual({
      name: 'Весна 2027',
      starts_at: '2027-03-01T00:00:00.000Z',
      ends_at: '2027-05-31T00:00:00.000Z',
    });
    expect(await screen.findByText('Сезон создан.')).toBeInTheDocument();
  });

  it('refuses an incomplete form without calling the API', async () => {
    const calls = stub();
    await renderPage();
    fireEvent.click(screen.getByRole('button', { name: 'Новый сезон' }));
    fireEvent.click(screen.getByRole('button', { name: 'Создать' }));
    expect(await screen.findByText('Заполните название и обе даты.')).toBeInTheDocument();
    expect(calls.filter((c) => c.method !== 'GET')).toHaveLength(0);
  });

  it('starts an upcoming season with PATCH state=active', async () => {
    const calls = stub();
    await renderPage();
    fireEvent.click(await rowAction('Осень 2026', 'Запустить'));
    await waitFor(() => expect(calls.some((c) => c.method === 'PATCH')).toBe(true));
    const patch = calls.find((c) => c.method === 'PATCH');
    expect(patch?.url).toBe('/api/v1/seasons/4');
    expect(patch?.body).toEqual({ state: 'active' });
    expect(await screen.findByText('Сезон запущен.')).toBeInTheDocument();
  });

  it('closes the active season after confirmation', async () => {
    const calls = stub();
    await renderPage();
    fireEvent.click(await rowAction('Лето 2026', 'Закрыть…'));
    const dialog = await screen.findByRole('dialog', { name: 'Закрыть сезон' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Закрыть сезон' }));
    await waitFor(() =>
      expect(calls.find((c) => c.method === 'PATCH')?.body).toEqual({ state: 'closed' }),
    );
    expect(calls.find((c) => c.method === 'PATCH')?.url).toBe('/api/v1/seasons/3');
  });

  it('offers Close only for the active season and Start only for the upcoming one', async () => {
    stub();
    await renderPage();
    await rowAction('Зима 2025', 'Изменить');
    expect(screen.queryByRole('menuitem', { name: 'Закрыть…' })).not.toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: 'Запустить' })).not.toBeInTheDocument();
  });

  it('renames a closed season sending only the name', async () => {
    const calls = stub();
    await renderPage();
    fireEvent.click(await rowAction('Зима 2025', 'Изменить'));
    expect(screen.queryByLabelText(/Начало/)).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText(/Название/), { target: { value: 'Зима 2025–26' } });
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }));
    await waitFor(() => expect(calls.some((c) => c.method === 'PATCH')).toBe(true));
    expect(calls.find((c) => c.method === 'PATCH')?.body).toEqual({ name: 'Зима 2025–26' });
  });

  it('translates a 409 code into Russian', async () => {
    stub({
      mutation: json(
        {
          code: 'season_active',
          message: 'another season is active',
          details: null,
          request_id: null,
        },
        409,
      ),
    });
    await renderPage();
    fireEvent.click(await rowAction('Осень 2026', 'Запустить'));
    expect(
      await screen.findByText('Активный сезон уже есть — сначала закройте текущий.'),
    ).toBeInTheDocument();
  });

  it('drops the controls once the API answers 403 to a mutation', async () => {
    stub({
      mutation: json(
        {
          code: 'forbidden',
          message: 'no',
          details: { permission: 'stats:manage' },
          request_id: null,
        },
        403,
      ),
    });
    await renderPage();
    fireEvent.click(await rowAction('Осень 2026', 'Запустить'));
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'Новый сезон' })).not.toBeInTheDocument(),
    );
  });
});
