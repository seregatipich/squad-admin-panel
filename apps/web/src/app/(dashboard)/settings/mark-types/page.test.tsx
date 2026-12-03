// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import MarkTypesPage from './page';

const TYPES = [
  { code: 'aimbot', title: 'Aimbot', active: true },
  { code: 'old_rule', title: 'Старое правило', active: false },
];

function mockFetch(permissions: string[] = ['role:edit']) {
  const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith('/api/v1/me')) {
      return Promise.resolve(new Response(JSON.stringify({ permissions }), { status: 200 }));
    }
    if (url.includes('/api/v1/mark-types')) {
      const status = init?.method === 'POST' ? 201 : 200;
      const body = init?.method ? { code: 'x', title: 'x', active: true } : { items: TYPES };
      return Promise.resolve(new Response(JSON.stringify(body), { status }));
    }
    return Promise.reject(new Error(`unexpected fetch: ${url}`));
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

const sent = (fetchMock: ReturnType<typeof mockFetch>, method: string) =>
  fetchMock.mock.calls.filter(([, init]) => init?.method === method);

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('MarkTypesPage', () => {
  it('lists code, title and status of every type', async () => {
    mockFetch();
    render(<MarkTypesPage />);
    const table = await screen.findByRole('table', { name: 'Типы меток' });
    expect(within(table).getByText('aimbot')).toBeInTheDocument();
    expect(within(table).getByText('Старое правило')).toBeInTheDocument();
    expect(within(table).getByText('выведен')).toBeInTheDocument();
  });

  it('creates a type with CreateMarkType {code, title} only', async () => {
    const fetchMock = mockFetch();
    render(<MarkTypesPage />);
    fireEvent.change(await screen.findByLabelText('Код'), { target: { value: 'wall_hack' } });
    fireEvent.change(screen.getByLabelText('Название'), { target: { value: ' Wallhack ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Создать' }));
    await waitFor(() => expect(sent(fetchMock, 'POST')).toHaveLength(1));
    const [url, init] = sent(fetchMock, 'POST')[0] ?? [];
    expect(String(url)).toBe('/api/v1/mark-types');
    expect(JSON.parse(String(init?.body))).toEqual({ code: 'wall_hack', title: 'Wallhack' });
  });

  it('refuses a code the backend would reject', async () => {
    mockFetch();
    render(<MarkTypesPage />);
    fireEvent.change(await screen.findByLabelText('Код'), { target: { value: 'Bad code!' } });
    fireEvent.change(screen.getByLabelText('Название'), { target: { value: 'x' } });
    expect(screen.getByRole('button', { name: 'Создать' })).toBeDisabled();
  });

  it('retires a type with PATCH {active:false} by its code', async () => {
    const fetchMock = mockFetch();
    render(<MarkTypesPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Вывести' }));
    await waitFor(() => expect(sent(fetchMock, 'PATCH')).toHaveLength(1));
    const [url, init] = sent(fetchMock, 'PATCH')[0] ?? [];
    expect(String(url)).toBe('/api/v1/mark-types/aimbot');
    expect(JSON.parse(String(init?.body))).toEqual({ active: false });
  });

  it('is read-only without the edit permission', async () => {
    mockFetch([]);
    render(<MarkTypesPage />);
    await screen.findByRole('table', { name: 'Типы меток' });
    expect(screen.queryByRole('button', { name: 'Вывести' })).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Код')).not.toBeInTheDocument();
  });
});
