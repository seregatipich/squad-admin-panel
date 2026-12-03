// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const held = new Set<string>();
const push = vi.fn();
vi.mock('@/lib/me-context', () => ({ useHolds: (permission: string) => held.has(permission) }));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push, refresh: vi.fn() }),
  usePathname: () => '/clans',
  useSearchParams: () => new URLSearchParams(),
}));

import ClansPage from './page';

const clan = (over: Record<string, unknown> = {}) => ({
  id: 1,
  tag: 'VDV',
  name: 'ВДВ Север',
  source: 'panel',
  priority_expires_at: '2099-01-01T00:00:00Z',
  member_count: 8,
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
  ...over,
});
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const envelope = (code: string) => ({ code, message: code, details: null, request_id: null });

function stub(route: (url: string, init: RequestInit) => Response | undefined = () => undefined) {
  const fetchMock = vi.fn(async (input: string, init: RequestInit = {}) => {
    const url = String(input);
    return (
      route(url, init) ??
      (url.startsWith('/api/v1/clans')
        ? json({ items: [clan()], next_cursor: null })
        : json(envelope('not_found'), 404))
    );
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}
const urls = (fetchMock: ReturnType<typeof stub>) =>
  fetchMock.mock.calls.map(
    ([url, init]) => `${(init as RequestInit | undefined)?.method ?? 'GET'} ${url}`,
  );

beforeEach(() => {
  held.clear();
  push.mockClear();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('ClansPage', () => {
  it('lists clans from GET /clans with tag, source, size and priority', async () => {
    const fetchMock = stub();
    await act(async () => render(<ClansPage />));
    const link = await screen.findByRole('link', { name: 'ВДВ Север' });
    expect(link).toHaveAttribute('href', '/clans/1');
    const row = link.closest('tr') as HTMLElement;
    expect(row).toHaveTextContent('VDV');
    expect(row).toHaveTextContent('Панель');
    expect(row).toHaveTextContent('8');
    expect(row).toHaveTextContent('Приоритет до');
    expect(urls(fetchMock)).toContain('GET /api/v1/clans?limit=100');
    expect(screen.queryByRole('button', { name: 'Новый клан' })).not.toBeInTheDocument();
  });

  it('filters by source and offers to show all when none match', async () => {
    const fetchMock = stub((url) =>
      url.includes('source=rnsquadjs') ? json({ items: [], next_cursor: null }) : undefined,
    );
    await act(async () => render(<ClansPage />));
    await screen.findByRole('link', { name: 'ВДВ Север' });
    await act(async () => {
      fireEvent.change(screen.getByLabelText('Источник'), { target: { value: 'rnsquadjs' } });
    });
    expect(await screen.findByText('Кланов этого источника нет')).toBeInTheDocument();
    expect(urls(fetchMock)).toContain('GET /api/v1/clans?source=rnsquadjs&limit=100');
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Показать все' })));
    expect(await screen.findByRole('link', { name: 'ВДВ Север' })).toBeInTheDocument();
  });

  it('shows the empty state for a fresh panel', async () => {
    held.add('clans:manage');
    stub(() => json({ items: [], next_cursor: null }));
    await act(async () => render(<ClansPage />));
    expect(await screen.findByText('Кланов пока нет')).toBeInTheDocument();
  });

  it('shows no access when GET /clans is forbidden', async () => {
    stub(() => json({ ...envelope('forbidden'), details: { permission: 'clans:read' } }, 403));
    await act(async () => render(<ClansPage />));
    expect(await screen.findByText('Нет доступа')).toBeInTheDocument();
  });

  it('creates a panel clan with POST /clans and opens it', async () => {
    held.add('clans:manage');
    const fetchMock = stub((_url, init) =>
      init.method === 'POST' ? json(clan({ id: 9, tag: 'NEW' }), 201) : undefined,
    );
    await act(async () => render(<ClansPage />));
    await act(async () =>
      fireEvent.click(await screen.findByRole('button', { name: 'Новый клан' })),
    );
    fireEvent.change(screen.getByLabelText('Тег'), { target: { value: ' NEW ' } });
    fireEvent.change(screen.getByLabelText('Название'), { target: { value: 'Новые' } });
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Создать' })));
    const post = fetchMock.mock.calls.find(
      ([, init]) => (init as RequestInit | undefined)?.method === 'POST',
    );
    expect(JSON.parse(String((post?.[1] as RequestInit).body))).toEqual({
      tag: 'NEW',
      name: 'Новые',
      priority_expires_at: null,
    });
    await waitFor(() => expect(push).toHaveBeenCalledWith('/clans/9'));
  });

  it('explains tag_taken', async () => {
    held.add('clans:manage');
    stub((_url, init) => (init.method === 'POST' ? json(envelope('tag_taken'), 409) : undefined));
    await act(async () => render(<ClansPage />));
    await act(async () =>
      fireEvent.click(await screen.findByRole('button', { name: 'Новый клан' })),
    );
    fireEvent.change(screen.getByLabelText('Тег'), { target: { value: 'VDV' } });
    fireEvent.change(screen.getByLabelText('Название'), { target: { value: 'x' } });
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Создать' })));
    expect(await screen.findByText('Клан с таким тегом уже есть.')).toBeInTheDocument();
  });
});
