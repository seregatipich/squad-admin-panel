// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MeProvider } from '@/lib/me-context';
import { json, meWith } from '@/test-support';

const push = vi.fn();
vi.mock('next/navigation', () => ({ useRouter: () => ({ push }) }));

import NewServerPage from './page';

const BUILD = {
  build_id: 'b-1',
  branch: 'public',
  state: 'ready',
  size_bytes: 3_221_225_472,
  ready_at: '2026-12-01T00:00:00Z',
  created_at: '2026-12-01T00:00:00Z',
  updated_at: '2026-12-01T00:00:00Z',
};
const CREATED = { server: { id: 'new-1' }, job: { id: 'j', kind: 'create', state: 'queued' } };

type Call = { url: string; method: string; body: unknown };

function stub(mutation: () => Response = () => json(CREATED, 202)) {
  const calls: Call[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      calls.push({
        url: String(input),
        method,
        body: init?.body ? JSON.parse(String(init.body)) : undefined,
      });
      return Promise.resolve(
        method === 'GET' ? json({ items: [BUILD], next_cursor: null }) : mutation(),
      );
    }),
  );
  return calls;
}

async function mount(permissions = ['servers:read', 'servers:manage']) {
  await act(async () => {
    render(
      <MeProvider initialMe={meWith(permissions)}>
        <NewServerPage />
      </MeProvider>,
    );
  });
  await screen.findByText('b-1');
}

const mutations = (calls: Call[]) => calls.filter((c) => c.method !== 'GET');

afterEach(() => {
  cleanup();
  push.mockClear();
  vi.unstubAllGlobals();
});

describe('new server page', () => {
  it('lists the builds of GET /builds and offers only ready ones in the form', async () => {
    const calls = stub();
    await mount();
    expect(calls[0]?.url).toBe('/api/v1/builds?limit=20');
    expect(screen.getByRole('option', { name: /b-1 · public, 3.0 ГБ/ })).toBeInTheDocument();
  });

  it('says what is missing without servers:manage and calls nothing', async () => {
    const calls = stub();
    await act(async () => {
      render(
        <MeProvider initialMe={meWith(['servers:read'])}>
          <NewServerPage />
        </MeProvider>,
      );
    });
    expect(screen.getByText('Недостаточно прав')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Создать сервер' })).toBeNull();
    expect(mutations(calls)).toHaveLength(0);
  });

  it('creates a server with POST /servers and opens its page', async () => {
    const calls = stub();
    await mount();
    fireEvent.change(screen.getByLabelText('Название'), { target: { value: 'Alpha' } });
    fireEvent.click(screen.getByRole('button', { name: 'Создать сервер' }));
    await waitFor(() => expect(push).toHaveBeenCalledWith('/servers/new-1'));
    expect(mutations(calls)).toEqual([
      { url: '/api/v1/servers', method: 'POST', body: { name: 'Alpha' } },
    ]);
  });

  it('refuses a bad form before any request', async () => {
    const calls = stub();
    await mount();
    fireEvent.click(screen.getByRole('button', { name: 'Создать сервер' }));
    expect(await screen.findByText(/Название — от 1 до 64/)).toBeInTheDocument();
    expect(mutations(calls)).toHaveLength(0);
  });

  it('explains a backend refusal and stays on the page', async () => {
    stub(() => json({ code: 'name_taken', message: 'x', details: null, request_id: null }, 409));
    await mount();
    fireEvent.change(screen.getByLabelText('Название'), { target: { value: 'Alpha' } });
    fireEvent.click(screen.getByRole('button', { name: 'Создать сервер' }));
    expect(await screen.findByText('Сервер с таким названием уже есть.')).toBeInTheDocument();
    expect(push).not.toHaveBeenCalled();
  });

  it('adopts a directory with POST /servers/adopt', async () => {
    const calls = stub();
    await mount();
    fireEvent.change(screen.getByLabelText('Каталог в adopt/'), { target: { value: 'old-1' } });
    fireEvent.change(screen.getByLabelText('Название сервера'), { target: { value: 'Old' } });
    fireEvent.click(screen.getByRole('button', { name: 'Принять сервер' }));
    await waitFor(() => expect(push).toHaveBeenCalledWith('/servers/new-1'));
    expect(mutations(calls)).toEqual([
      { url: '/api/v1/servers/adopt', method: 'POST', body: { dir: 'old-1', name: 'Old' } },
    ]);
  });

  it('checks builds with POST /builds/check and reloads the list', async () => {
    const calls = stub(() =>
      json({ job: { id: 'j', kind: 'builds_check', state: 'queued' } }, 202),
    );
    await mount();
    fireEvent.click(screen.getByRole('button', { name: 'Проверить сборки' }));
    expect(await screen.findByText(/Проверка сборок запущена/)).toBeInTheDocument();
    expect(mutations(calls)).toEqual([
      { url: '/api/v1/builds/check', method: 'POST', body: undefined },
    ]);
    expect(calls.filter((c) => c.url.startsWith('/api/v1/builds?')).length).toBeGreaterThanOrEqual(
      2,
    );
  });
});
