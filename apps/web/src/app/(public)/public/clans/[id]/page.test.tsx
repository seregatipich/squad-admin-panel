// @vitest-environment happy-dom
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/forwarded-client', () => ({
  forwardedClientHeaders: vi.fn().mockResolvedValue({}),
}));
// Mirrors Next's `notFound()`, which throws to abort rendering.
vi.mock('next/navigation', () => ({
  notFound: vi.fn(() => {
    throw new Error('NEXT_NOT_FOUND');
  }),
}));

import PublicClanPage, { generateMetadata } from './page';

const CLAN = {
  id: 1,
  tag: 'ALF',
  name: 'Альфа',
  members: [
    { player_id: 10, name: 'Лидер' },
    { player_id: 11, name: null },
  ],
};

function stubFetch(body: unknown, status = 200) {
  vi.stubGlobal(
    'fetch',
    vi.fn(() => Promise.resolve(new Response(JSON.stringify(body), { status }))),
  );
}
const params = (id: string) => ({ params: Promise.resolve({ id }) });

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('PublicClanPage', () => {
  it('shows the tag, the size and members by nickname', async () => {
    stubFetch(CLAN);
    render(await PublicClanPage(params('1')));
    expect(screen.getByRole('heading', { level: 1, name: 'Альфа' })).toBeInTheDocument();
    expect(screen.getByText('Тег: ALF · участников: 2')).toBeInTheDocument();
    const roster = screen.getByRole('list', { name: 'Состав клана' });
    expect(within(roster).getByText('Лидер')).toBeInTheDocument();
    expect(within(roster).getByText('Без ника')).toBeInTheDocument();
  });

  it('says the roster is empty', async () => {
    stubFetch({ ...CLAN, members: [] });
    render(await PublicClanPage(params('1')));
    expect(screen.getByText('В клане пока никого нет.')).toBeInTheDocument();
  });

  it('is not found for an unknown clan', async () => {
    stubFetch({}, 404);
    await expect(PublicClanPage(params('9'))).rejects.toThrow('NEXT_NOT_FOUND');
  });

  it('titles the page with the clan name, falling back to «Клан»', async () => {
    stubFetch(CLAN);
    expect((await generateMetadata(params('1'))).title).toBe('Альфа');
    stubFetch({}, 500);
    expect((await generateMetadata(params('1'))).title).toBe('Клан');
  });
});
