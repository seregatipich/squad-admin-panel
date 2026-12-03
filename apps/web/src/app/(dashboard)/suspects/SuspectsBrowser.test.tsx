// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SuspectsBrowser, suspectsPath } from './SuspectsBrowser';

const MARK_TYPES = { items: [{ code: 'aimbot', title: 'Аимбот', active: true }] };

const SUSPECT = {
  player_id: 1,
  name: 'Alphazz',
  marks: ['aimbot', 'future_cheat'],
  last_marked_at: '2026-05-06T07:08:09.000Z',
};

const OTHER_SUSPECT = { ...SUSPECT, player_id: 2, name: 'Bravozz', marks: ['aimbot'] };

const json = (body: unknown, status = 200) =>
  Promise.resolve(new Response(JSON.stringify(body), { status }));

/** Records every `/api/v1/suspects` URL the browser requests, in order. */
function mockFetch(opts: { items?: unknown[]; listStatus?: number } = {}): string[] {
  const listUrls: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn((input: unknown) => {
      const url = String(input);
      if (url.startsWith('/api/v1/mark-types')) return json(MARK_TYPES);
      if (url.startsWith('/api/v1/suspects')) {
        listUrls.push(url);
        return json(
          { items: opts.items ?? [SUSPECT, OTHER_SUSPECT], next_cursor: null },
          opts.listStatus ?? 200,
        );
      }
      return Promise.reject(new Error(`unexpected fetch: ${url}`));
    }),
  );
  return listUrls;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('suspectsPath', () => {
  it('sends only the SuspectsQuery fields', () => {
    expect(suspectsPath('', null)).toBe('/api/v1/suspects');
    expect(suspectsPath('aimbot', 'c1')).toBe('/api/v1/suspects?mark_type=aimbot&cursor=c1');
  });
});

describe('SuspectsBrowser', () => {
  it('lists suspects with titled mark badges, an unknown type as its code', async () => {
    mockFetch();
    render(<SuspectsBrowser />);
    const table = await screen.findByRole('table', { name: 'Игроки с активными метками' });
    expect(within(table).getByText('Alphazz')).toBeInTheDocument();
    expect(within(table).getByRole('link', { name: 'Alphazz' })).toHaveAttribute(
      'href',
      '/all-players/1',
    );
    expect(within(table).getAllByText('Аимбот')).toHaveLength(2);
    expect(within(table).getByText('future_cheat')).toBeInTheDocument();
    expect(
      within(table).getByRole('columnheader', { name: 'Последняя метка' }),
    ).toBeInTheDocument();
  });

  it('offers a retry when the list request fails', async () => {
    mockFetch({ listStatus: 500 });
    render(<SuspectsBrowser />);
    expect(await screen.findByText('Не удалось загрузить список')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Повторить' })).toBeInTheDocument();
  });

  it('narrows the query by one mark type', async () => {
    const listUrls = mockFetch();
    render(<SuspectsBrowser />);
    await screen.findByText('Alphazz');
    const select = screen.getByLabelText('Тип метки');
    await screen.findByRole('option', { name: 'Аимбот' });
    fireEvent.change(select, { target: { value: 'aimbot' } });
    await waitFor(() => expect(listUrls).toContain('/api/v1/suspects?mark_type=aimbot'));
  });

  it('explains an empty list instead of showing an empty table', async () => {
    mockFetch({ items: [] });
    render(<SuspectsBrowser />);
    expect(await screen.findByText('Подозреваемых не найдено.')).toBeInTheDocument();
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
  });
});
