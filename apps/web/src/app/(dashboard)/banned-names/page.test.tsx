// @vitest-environment happy-dom
import { matchBannedName, validateBannedNamePattern } from '@squad/shared-config/banned-names';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { setPathname, setSearchParams } from '@/test-navigation';
import BannedNamesPage from './page';

const RULE = {
  id: 'rule-1',
  pattern: 'AdolfHitler',
  match_type: 'exact',
  reason: null,
  action: 'kick',
  is_active: true,
  author_name: 'Owner',
  created_at: new Date().toISOString(),
  hit_count: 3,
  last_hit_at: new Date().toISOString(),
};

/** Действия строки живут в «⋯» (шаблон 1.3): открыть меню первой строки и вернуть пункт. */
async function rowAction(name: string): Promise<HTMLElement> {
  const [trigger] = await screen.findAllByRole('button', { name: /^Действия: / });
  await act(async () => {
    fireEvent.click(trigger as HTMLElement);
  });
  return screen.findByRole('menuitem', { name });
}

/** Пункт «⋯» первой строки или `null`, если его (или самого меню) нет. */
async function queryRowAction(name: string): Promise<HTMLElement | null> {
  const [trigger] = screen.queryAllByRole('button', { name: /^Действия: / });
  if (!trigger) return null;
  await act(async () => {
    fireEvent.click(trigger);
  });
  await screen.findAllByRole('menuitem');
  const item = screen.queryByRole('menuitem', { name });
  fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
  return item;
}

function mockListFetch() {
  return vi.fn(() =>
    Promise.resolve(
      new Response(
        JSON.stringify({
          items: [RULE],
          total: 1,
          page: 1,
          page_size: 50,
          can_mutate: true,
          can_delete: true,
        }),
        { status: 200 },
      ),
    ),
  );
}

beforeEach(() => {
  setPathname('/banned-names');
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('BannedNamesPage', () => {
  it('is a valid React component', () => {
    expect(BannedNamesPage).toBeDefined();
    expect(typeof BannedNamesPage).toBe('function');
  });

  it('renders a «Срабатывания» link to /events?kinds=banname.matched&rule=<id> when hit_count > 0', async () => {
    vi.stubGlobal('fetch', mockListFetch());
    render(<BannedNamesPage />);
    const link = await screen.findByRole('link', { name: /срабатывания/i });
    expect(link).toHaveAttribute('href', '/events?kinds=banname.matched&rule=rule-1');
  });

  it('shows the rule creation time as a <time> with the UTC instant in the tooltip', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() =>
        Promise.resolve(
          new Response(
            JSON.stringify({
              items: [{ ...RULE, created_at: '2026-01-02T03:04:05.000Z' }],
              total: 1,
              page: 1,
              page_size: 50,
              can_mutate: true,
              can_delete: true,
            }),
            { status: 200 },
          ),
        ),
      ),
    );
    render(<BannedNamesPage />);

    const time = await screen.findByTitle('02.01.2026, 03:04:05 UTC');
    expect(time.tagName).toBe('TIME');
  });

  it('shows a dash instead of the link when hit_count is 0', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() =>
        Promise.resolve(
          new Response(
            JSON.stringify({
              items: [{ ...RULE, hit_count: 0 }],
              total: 1,
              page: 1,
              page_size: 50,
              can_mutate: true,
              can_delete: true,
            }),
            { status: 200 },
          ),
        ),
      ),
    );
    render(<BannedNamesPage />);
    await screen.findByText('AdolfHitler');
    expect(screen.queryByRole('link', { name: /срабатывания/i })).not.toBeInTheDocument();
  });

  it('marks the row matching the ?rule= URL param in words, not only in colour', async () => {
    setSearchParams('rule=rule-1');
    vi.stubGlobal('fetch', mockListFetch());
    render(<BannedNamesPage />);
    const row = (await screen.findByText('AdolfHitler')).closest('tr');
    if (!row) throw new Error('Строка правила не отрисована');
    await waitFor(() => expect(within(row).getByText('Выбранное правило')).toBeInTheDocument());
  });

  it('asks for confirmation in a dialog before deleting a rule', async () => {
    const fetchMock = mockListFetch();
    vi.stubGlobal('fetch', fetchMock);
    render(<BannedNamesPage />);

    fireEvent.click(await rowAction('Удалить'));

    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(/AdolfHitler/)).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalledWith(
      '/api/v1/banned-names/rule-1',
      expect.objectContaining({ method: 'DELETE' }),
    );

    fireEvent.click(within(dialog).getByRole('button', { name: 'Удалить правило' }));

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/v1/banned-names/rule-1',
        expect.objectContaining({ method: 'DELETE' }),
      ),
    );
  });

  it('keeps the rule when the confirmation is cancelled', async () => {
    const fetchMock = mockListFetch();
    vi.stubGlobal('fetch', fetchMock);
    render(<BannedNamesPage />);

    fireEvent.click(await rowAction('Удалить'));
    const dialog = await screen.findByRole('dialog');
    // «Отмена» носят и кнопка подвала, и крестик окна: нужен именно подвал.
    const cancels = within(dialog).getAllByRole('button', { name: 'Отмена' });
    fireEvent.click(cancels[cancels.length - 1] as HTMLElement);

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(fetchMock).not.toHaveBeenCalledWith(
      '/api/v1/banned-names/rule-1',
      expect.objectContaining({ method: 'DELETE' }),
    );
  });
});

describe('BannedNamesPage loading', () => {
  it('clears the error banner once a retry succeeds', async () => {
    const ok = mockListFetch();
    const fetchSpy = vi
      .fn()
      .mockResolvedValueOnce(new Response('boom', { status: 500 }))
      .mockImplementation(ok);
    vi.stubGlobal('fetch', fetchSpy);
    render(<BannedNamesPage />);

    fireEvent.click(await screen.findByRole('button', { name: 'Повторить' }));

    await screen.findByText('AdolfHitler');
    expect(screen.queryByText('Не удалось выполнить запрос')).not.toBeInTheDocument();
  });

  it('ignores a slow response that belongs to an outdated search', async () => {
    const listBody = (name: string) =>
      new Response(
        JSON.stringify({
          items: [{ ...RULE, id: name, pattern: name }],
          total: 1,
          page: 1,
          page_size: 50,
          can_mutate: true,
          can_delete: true,
        }),
        { status: 200 },
      );
    let releaseStale: (res: Response) => void = () => {};
    const fetchSpy = vi.fn((url: string) => {
      if (!url.includes('search=')) {
        return new Promise<Response>((resolve) => {
          releaseStale = resolve;
        });
      }
      return Promise.resolve(listBody('FreshRule'));
    });
    vi.stubGlobal('fetch', fetchSpy);
    render(<BannedNamesPage />);

    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'fresh' } });
    await screen.findByText('FreshRule');
    releaseStale(listBody('StaleRule'));

    await waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(2));
    expect(screen.queryByText('StaleRule')).not.toBeInTheDocument();
    expect(screen.getByText('FreshRule')).toBeInTheDocument();
  });
});

describe('BannedNamesPage paging', () => {
  const rule = (index: number) => ({ ...RULE, id: `rule-${index}`, pattern: `Pattern${index}` });

  // Regression: deleting the only row of the last page left «Стр. 2 из 1» instead of stepping back.
  it('steps back to the last page when a delete empties the current one', async () => {
    let deleted = false;
    const listUrls: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string, init?: RequestInit) => {
        if (init?.method === 'DELETE') {
          deleted = true;
          return Promise.resolve(new Response(null, { status: 204 }));
        }
        listUrls.push(url);
        const page = new URL(url, 'http://test').searchParams.get('page');
        const body =
          page === '2'
            ? { items: deleted ? [] : [rule(51)], total: deleted ? 50 : 51 }
            : { items: [rule(1)], total: deleted ? 50 : 51 };
        return Promise.resolve(
          new Response(
            JSON.stringify({
              ...body,
              page: Number(page),
              page_size: 50,
              can_mutate: true,
              can_delete: true,
            }),
            {
              status: 200,
            },
          ),
        );
      }),
    );
    render(<BannedNamesPage />);

    await screen.findByText('Pattern1');
    fireEvent.click(screen.getByRole('button', { name: 'Вперёд' }));
    await screen.findByText('Pattern51');

    fireEvent.click(await rowAction('Удалить'));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Удалить правило' }));

    await screen.findByText('Pattern1');
    expect(screen.queryByText('Правил пока нет')).not.toBeInTheDocument();
    expect(listUrls.at(-1)).toContain('page=1');
  });

  it('shows the error, not the empty state, when the list request fails', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('boom', { status: 500 })));
    render(<BannedNamesPage />);

    expect(await screen.findByText('Сервер вернул ошибку (код 500).')).toBeInTheDocument();
    expect(screen.queryByText('Правил пока нет')).not.toBeInTheDocument();
  });
});

describe('live preview matching (all three types)', () => {
  it('exact: case-insensitive full match only', () => {
    expect(matchBannedName('AdolfHitler', 'exact', 'adolfhitler')).toBe(true);
    expect(matchBannedName('AdolfHitler', 'exact', 'AdolfHitler123')).toBe(false);
    expect(matchBannedName('AdolfHitler', 'exact', 'nope')).toBe(false);
  });

  it('substring: case-insensitive contains', () => {
    expect(matchBannedName('isis', 'substring', 'xX_ISIS_Xx')).toBe(true);
    expect(matchBannedName('isis', 'substring', 'friendly')).toBe(false);
  });

  it('regex: pattern test against nickname', () => {
    expect(matchBannedName('^\\[ISIS\\]', 'regex', '[ISIS]Fighter')).toBe(true);
    expect(matchBannedName('^\\[ISIS\\]', 'regex', 'clan[ISIS]')).toBe(false);
    expect(matchBannedName('\\d{4}', 'regex', 'player1234')).toBe(true);
  });

  it('regex: invalid pattern never matches and fails validation', () => {
    expect(matchBannedName('([a-z', 'regex', 'anything')).toBe(false);
    const validation = validateBannedNamePattern('([a-z', 'regex');
    expect(validation.ok).toBe(false);
  });

  it('empty pattern never matches and fails validation', () => {
    expect(matchBannedName('', 'exact', 'anything')).toBe(false);
    expect(validateBannedNamePattern('', 'exact').ok).toBe(false);
  });
});

describe('BannedNamesPage buttons follow the permission flags', () => {
  function stubList(flags: { can_mutate: boolean; can_delete: boolean }) {
    vi.stubGlobal(
      'fetch',
      vi.fn(() =>
        Promise.resolve(
          new Response(
            JSON.stringify({ items: [RULE], total: 1, page: 1, page_size: 50, ...flags }),
            { status: 200 },
          ),
        ),
      ),
    );
  }

  it('shows no action button to a role with only mod:ban_temp', async () => {
    stubList({ can_mutate: false, can_delete: false });
    render(<BannedNamesPage />);
    await screen.findByText('AdolfHitler');

    expect(screen.queryByRole('button', { name: 'Добавить правило' })).toBeNull();
    expect(await queryRowAction('Изменить')).toBeNull();
    expect(await queryRowAction('Удалить')).toBeNull();
    expect(screen.queryByRole('columnheader', { name: 'Действия' })).toBeNull();
  });

  it('shows only «Удалить» to a role with mod:unban but without mod:ban_perm', async () => {
    stubList({ can_mutate: false, can_delete: true });
    render(<BannedNamesPage />);
    await screen.findByText('AdolfHitler');

    expect(await queryRowAction('Удалить')).not.toBeNull();
    expect(screen.queryByRole('button', { name: 'Добавить правило' })).toBeNull();
    expect(await queryRowAction('Изменить')).toBeNull();
  });

  it('shows «Добавить» and «Изменить» but not «Удалить» to a role with mod:ban_perm only', async () => {
    stubList({ can_mutate: true, can_delete: false });
    render(<BannedNamesPage />);
    await screen.findByText('AdolfHitler');

    expect(screen.getByRole('button', { name: 'Добавить правило' })).toBeInTheDocument();
    expect(await queryRowAction('Изменить')).not.toBeNull();
    expect(await queryRowAction('Удалить')).toBeNull();
  });

  it('makes the lifting controls of the edit dialog read-only without mod:unban', async () => {
    stubList({ can_mutate: true, can_delete: false });
    render(<BannedNamesPage />);
    await screen.findByText('AdolfHitler');

    fireEvent.click(await rowAction('Изменить'));
    const dialog = await screen.findByRole('dialog');

    expect(within(dialog).getByLabelText('Паттерн')).toBeDisabled();
    expect(within(dialog).getByLabelText('Тип матчинга')).toBeDisabled();
    expect(within(dialog).getByLabelText('Действие')).toBeDisabled();
    expect(within(dialog).getByLabelText('Активно')).toBeDisabled();
    expect(within(dialog).getByLabelText('Причина')).toBeEnabled();
    expect(within(dialog).getByText('Нужно право на разбан')).toBeInTheDocument();
  });

  it('keeps the edit dialog fully editable with mod:unban', async () => {
    stubList({ can_mutate: true, can_delete: true });
    render(<BannedNamesPage />);
    await screen.findByText('AdolfHitler');

    fireEvent.click(await rowAction('Изменить'));
    const dialog = await screen.findByRole('dialog');

    expect(within(dialog).getByLabelText('Паттерн')).toBeEnabled();
    expect(within(dialog).getByLabelText('Тип матчинга')).toBeEnabled();
    expect(within(dialog).getByLabelText('Действие')).toBeEnabled();
    expect(within(dialog).getByLabelText('Активно')).toBeEnabled();
    expect(within(dialog).queryByText('Нужно право на разбан')).toBeNull();
  });

  it('keeps the action and «Активно» editable for an alert rule that is switched off, without mod:unban', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() =>
        Promise.resolve(
          new Response(
            JSON.stringify({
              items: [{ ...RULE, action: 'alert', is_active: false }],
              total: 1,
              page: 1,
              page_size: 50,
              can_mutate: true,
              can_delete: false,
            }),
            { status: 200 },
          ),
        ),
      ),
    );
    render(<BannedNamesPage />);
    await screen.findByText('AdolfHitler');

    fireEvent.click(await rowAction('Изменить'));
    const dialog = await screen.findByRole('dialog');

    expect(within(dialog).getByLabelText('Действие')).toBeEnabled();
    expect(within(dialog).getByLabelText('Активно')).toBeEnabled();
    expect(within(dialog).getByLabelText('Паттерн')).toBeDisabled();
    expect(within(dialog).getByLabelText('Тип матчинга')).toBeDisabled();
  });
});
