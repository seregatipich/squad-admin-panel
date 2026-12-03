// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/forwarded-client', () => ({
  forwardedClientHeaders: vi.fn().mockResolvedValue({ 'x-forwarded-for': '203.0.113.9' }),
}));

import PublicClansPage, { dynamic, metadata } from './page';

const PAGE = {
  items: [
    { id: 1, tag: 'ALF', name: 'Альфа', member_count: 12 },
    { id: 2, tag: 'BET', name: 'Бета', member_count: 0 },
  ],
  next_cursor: null,
};

const props = (search: Record<string, string> = {}) => ({ searchParams: Promise.resolve(search) });

function stubFetch(body: unknown, status = 200) {
  const fetchMock = vi.fn((_input: RequestInfo | URL, _init?: RequestInit) =>
    Promise.resolve(new Response(JSON.stringify(body), { status })),
  );
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('PublicClansPage', () => {
  it('lists every clan as a card with its tag and size', async () => {
    stubFetch(PAGE);
    render(await PublicClansPage(props()));
    expect(screen.getByRole('heading', { level: 1, name: 'Публичные кланы' })).toBeInTheDocument();
    const alpha = screen.getByRole('link', { name: /Альфа/ });
    expect(alpha).toHaveAttribute('href', '/public/clans/1');
    expect(alpha).toHaveTextContent('ALF');
    expect(alpha).toHaveTextContent('Участников: 12');
    expect(screen.queryByText(/Показаны не все/)).not.toBeInTheDocument();
  });

  it('requests a page of 50 and links to the next page by cursor', async () => {
    const fetchMock = stubFetch({ ...PAGE, next_cursor: 'c2' });
    render(await PublicClansPage(props()));
    expect(String(fetchMock.mock.calls[0]?.[0])).toBe('/api/v1/public/clans?limit=50');
    expect(screen.getByRole('link', { name: 'Следующие кланы →' })).toHaveAttribute(
      'href',
      '/public/clans?cursor=c2',
    );
    expect(screen.queryByRole('link', { name: '← К началу' })).not.toBeInTheDocument();
  });

  it('sends the cursor of a later page and offers the way back to the start', async () => {
    const fetchMock = stubFetch(PAGE);
    render(await PublicClansPage(props({ cursor: 'c2' })));
    expect(String(fetchMock.mock.calls[0]?.[0])).toBe('/api/v1/public/clans?cursor=c2&limit=50');
    expect(screen.getByRole('link', { name: '← К началу' })).toHaveAttribute(
      'href',
      '/public/clans',
    );
    expect(screen.queryByRole('link', { name: 'Следующие кланы →' })).not.toBeInTheDocument();
  });

  it('explains a stale cursor instead of failing', async () => {
    stubFetch({ code: 'invalid_cursor', message: 'x', details: null, request_id: null }, 400);
    render(await PublicClansPage(props({ cursor: 'broken' })));
    expect(screen.getByText('Ссылка на страницу устарела.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'К началу списка' })).toHaveAttribute(
      'href',
      '/public/clans',
    );
  });

  it('shows an empty state when there are no clans', async () => {
    stubFetch({ items: [], next_cursor: null });
    render(await PublicClansPage(props()));
    expect(screen.getByText('Кланов пока нет.')).toBeInTheDocument();
  });

  it('is rendered per request and has its own title', () => {
    expect(dynamic).toBe('force-dynamic');
    expect(metadata.title).toBe('Публичные кланы');
  });
});
