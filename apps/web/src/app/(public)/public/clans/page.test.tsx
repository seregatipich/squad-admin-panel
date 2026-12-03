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
    render(await PublicClansPage());
    expect(screen.getByRole('heading', { level: 1, name: 'Публичные кланы' })).toBeInTheDocument();
    const alpha = screen.getByRole('link', { name: /Альфа/ });
    expect(alpha).toHaveAttribute('href', '/public/clans/1');
    expect(alpha).toHaveTextContent('ALF');
    expect(alpha).toHaveTextContent('Участников: 12');
    expect(screen.queryByText(/Показаны не все/)).not.toBeInTheDocument();
  });

  it('says only the first clans are shown when the directory has more', async () => {
    stubFetch({ ...PAGE, next_cursor: 'c2' });
    render(await PublicClansPage());
    expect(screen.getByText('Показаны не все кланы — первые 2.')).toBeInTheDocument();
  });

  it('shows an empty state when there are no clans', async () => {
    stubFetch({ items: [], next_cursor: null });
    render(await PublicClansPage());
    expect(screen.getByText('Кланов пока нет.')).toBeInTheDocument();
  });

  it('is rendered per request and has its own title', () => {
    expect(dynamic).toBe('force-dynamic');
    expect(metadata.title).toBe('Публичные кланы');
  });
});
