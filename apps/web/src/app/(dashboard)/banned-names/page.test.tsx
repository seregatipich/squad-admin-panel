// @vitest-environment happy-dom
import { matchBannedName, validateBannedNamePattern } from '@squad/shared-config/banned-names';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { setPathname, setSearchParams } from '@/test-navigation';

let manageRules = true;
vi.mock('@/lib/me-context', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/me-context')>();
  return {
    ...actual,
    useMe: () => ({
      me: { permissions: manageRules ? ['bans:rules_manage'] : [] },
      loading: false,
      refresh: () => {},
    }),
  };
});

import BannedNamesPage from './page';

const RULE = {
  id: 1,
  pattern: 'AdolfHitler',
  mode: 'exact',
  kick_message: null,
  action: 'kick',
  enabled: true,
  created_at: new Date().toISOString(),
  updated_at: new Date().toISOString(),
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

function mockListFetch(items: unknown[] = [RULE]) {
  return vi.fn(() => Promise.resolve(new Response(JSON.stringify({ items }), { status: 200 })));
}

beforeEach(() => {
  manageRules = true;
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

  it('shows the rule creation time as a <time> with the UTC instant in the tooltip', async () => {
    vi.stubGlobal('fetch', mockListFetch([{ ...RULE, created_at: '2026-01-02T03:04:05.000Z' }]));
    render(<BannedNamesPage />);

    const time = await screen.findByTitle('02.01.2026, 03:04:05 UTC');
    expect(time.tagName).toBe('TIME');
  });

  it('marks the row matching the ?rule= URL param in words, not only in colour', async () => {
    setSearchParams('rule=1');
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
      '/api/v1/banned-names/1',
      expect.objectContaining({ method: 'DELETE' }),
    );

    fireEvent.click(within(dialog).getByRole('button', { name: 'Удалить правило' }));

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/v1/banned-names/1',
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
      '/api/v1/banned-names/1',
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

  it('filters the already loaded list without a second request', async () => {
    const fetchSpy = mockListFetch([
      { ...RULE, id: 1, pattern: 'FreshRule' },
      { ...RULE, id: 2, pattern: 'StaleRule' },
    ]);
    vi.stubGlobal('fetch', fetchSpy);
    render(<BannedNamesPage />);
    await screen.findByText('FreshRule');
    await screen.findByText('StaleRule');

    const search = screen.getByRole('searchbox');
    fireEvent.change(search, { target: { value: 'fresh' } });
    fireEvent.keyDown(search, { key: 'Enter' });

    await waitFor(() => expect(screen.queryByText('StaleRule')).not.toBeInTheDocument());
    expect(screen.getByText('FreshRule')).toBeInTheDocument();
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });
});

describe('BannedNamesPage paging', () => {
  const rule = (index: number) => ({ ...RULE, id: index, pattern: `Pattern${index}` });

  it('steps back to the last page when a delete empties the current one', async () => {
    let deleted = false;
    const fetchMock = vi.fn((_url: string, init?: RequestInit) => {
      if (init?.method === 'DELETE') {
        deleted = true;
        return Promise.resolve(new Response(null, { status: 204 }));
      }
      const items = deleted
        ? Array.from({ length: 50 }, (_, i) => rule(i + 1))
        : Array.from({ length: 51 }, (_, i) => rule(i + 1));
      return Promise.resolve(new Response(JSON.stringify({ items }), { status: 200 }));
    });
    vi.stubGlobal('fetch', fetchMock);
    render(<BannedNamesPage />);

    await screen.findByText('Pattern1');
    fireEvent.click(screen.getByRole('button', { name: 'Вперёд' }));
    await screen.findByText('Pattern51');

    fireEvent.click(await rowAction('Удалить'));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Удалить правило' }));

    await screen.findByText('Pattern1');
    expect(screen.queryByText('Pattern51')).not.toBeInTheDocument();
    expect(screen.queryByText('Правил пока нет')).not.toBeInTheDocument();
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

describe('BannedNamesPage buttons follow bans:rules_manage', () => {
  it('shows no action button without bans:rules_manage', async () => {
    manageRules = false;
    vi.stubGlobal('fetch', mockListFetch());
    render(<BannedNamesPage />);
    await screen.findByText('AdolfHitler');

    expect(screen.queryByRole('button', { name: 'Создать правило' })).toBeNull();
    expect(await queryRowAction('Изменить')).toBeNull();
    expect(await queryRowAction('Удалить')).toBeNull();
    expect(screen.queryByRole('columnheader', { name: 'Действия' })).toBeNull();
  });

  it('shows create, edit and delete when the operator holds bans:rules_manage', async () => {
    vi.stubGlobal('fetch', mockListFetch());
    render(<BannedNamesPage />);
    await screen.findByText('AdolfHitler');

    expect(screen.getByRole('button', { name: 'Создать правило' })).toBeInTheDocument();
    expect(await queryRowAction('Изменить')).not.toBeNull();
    expect(await queryRowAction('Удалить')).not.toBeNull();
  });

  it('keeps the edit dialog fully editable with bans:rules_manage', async () => {
    vi.stubGlobal('fetch', mockListFetch());
    render(<BannedNamesPage />);
    await screen.findByText('AdolfHitler');

    fireEvent.click(await rowAction('Изменить'));
    const dialog = await screen.findByRole('dialog');

    expect(within(dialog).getByLabelText('Паттерн')).toBeEnabled();
    expect(within(dialog).getByLabelText('Тип матчинга')).toBeEnabled();
    expect(within(dialog).getByLabelText('Действие')).toBeEnabled();
    expect(within(dialog).getByLabelText('Активно')).toBeEnabled();
    expect(within(dialog).getByLabelText('Сообщение при кике')).toBeEnabled();
    expect(within(dialog).queryByText('Нужно право на разбан')).toBeNull();
  });
});
