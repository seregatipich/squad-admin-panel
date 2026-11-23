// @vitest-environment happy-dom
// Mutations need role:edit (the route's can_edit_roles flag): the controls follow the operator's permissions and still self-hide on a 403.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, type Mock, vi } from 'vitest';

import SeasonsSettingsPage from './page';

const TEST_TIMEOUT_MS = 15_000;

const UPCOMING = {
  id: 'season-next',
  name: 'Осень 2026',
  starts_at: '2026-09-01T00:00:00.000Z',
  ends_at: '2026-11-30T00:00:00.000Z',
  status: 'upcoming' as const,
  finalized: false,
};

const ACTIVE = {
  id: 'season-live',
  name: 'Лето 2026',
  starts_at: '2026-06-01T00:00:00.000Z',
  ends_at: '2026-08-31T00:00:00.000Z',
  status: 'active' as const,
  finalized: false,
};

const FROZEN = {
  id: 'season-old',
  name: 'Зима 2025',
  starts_at: '2025-12-01T00:00:00.000Z',
  ends_at: '2026-02-28T00:00:00.000Z',
  status: 'closed' as const,
  finalized: true,
};

// Closed but not finalized: `worker-scheduler` only finalizes `status='active'` seasons, so a manually closed season can stay `finalized: false`.
const CLOSED_NOT_FINALIZED = {
  id: 'season-closed',
  name: 'Весна 2026',
  starts_at: '2026-03-01T00:00:00.000Z',
  ends_at: '2026-05-31T00:00:00.000Z',
  status: 'closed' as const,
  finalized: false,
};

interface StubOpts {
  items?: unknown[];
  listStatus?: number;
  mutationStatus?: number;
  mutationError?: string;
  permissions?: string[];
}

function stubFetch(opts: StubOpts = {}): {
  fn: Mock<typeof fetch>;
  calls: Array<{ url: string; init?: RequestInit }>;
} {
  const items = opts.items ?? [ACTIVE, UPCOMING, FROZEN];
  const listStatus = opts.listStatus ?? 200;
  const mutationStatus = opts.mutationStatus ?? 200;
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const fn = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, init });
    if (url === '/api/v1/me') {
      return Promise.resolve(
        new Response(JSON.stringify({ permissions: opts.permissions ?? ['role:edit'] }), {
          status: 200,
        }),
      );
    }
    if (init?.method === 'POST' || init?.method === 'PATCH') {
      const body =
        mutationStatus < 300
          ? JSON.stringify(ACTIVE)
          : JSON.stringify({ error: opts.mutationError ?? 'invalid_bounds' });
      return Promise.resolve(new Response(body, { status: mutationStatus }));
    }
    if (listStatus !== 200) {
      return Promise.resolve(new Response(JSON.stringify({}), { status: listStatus }));
    }
    return Promise.resolve(new Response(JSON.stringify({ items }), { status: 200 }));
  });
  return { fn, calls };
}

async function renderPage(opts: StubOpts = {}) {
  const stub = stubFetch(opts);
  vi.stubGlobal('fetch', stub.fn);
  const view = render(<SeasonsSettingsPage />);
  await waitFor(() => expect(stub.calls.length).toBeGreaterThan(0));
  return { ...view, calls: stub.calls };
}

function fillForm(values: { name?: string; start?: string; end?: string }) {
  // Форма живёт в диалоге (§2.G): новый сезон открывается кнопкой в шапке.
  if (!screen.queryByLabelText(/Название/)) {
    fireEvent.click(screen.getByRole('button', { name: 'Новый сезон' }));
  }
  if (values.name !== undefined) {
    fireEvent.change(screen.getByLabelText(/Название/), { target: { value: values.name } });
  }
  if (values.start !== undefined) {
    typeDate(screen.getByLabelText(/Начало/), values.start);
  }
  if (values.end !== undefined) {
    typeDate(screen.getByLabelText(/Окончание/), values.end);
  }
}

/** Действия строки живут в «⋯» (шаблон 1.3): открыть меню сезона и вернуть пункт. */
async function rowAction(season: string, name: string): Promise<HTMLElement> {
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: `Действия: ${season}` }));
  });
  return screen.findByRole('menuitem', { name });
}

/** Opens the «Закрыть» confirmation for the active season and confirms it. */
async function confirmClose() {
  fireEvent.click(await rowAction('Лето 2026', 'Закрыть…'));
  const dialog = await screen.findByRole('dialog', { name: 'Закрыть сезон' });
  fireEvent.click(within(dialog).getByRole('button', { name: 'Закрыть сезон' }));
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

/** DateField (BUG-12) принимает «дд.мм.гггг» и сообщает дату при уходе фокуса. */
function typeDate(input: HTMLElement, iso: string) {
  fireEvent.change(input, { target: { value: iso.split('-').reverse().join('.') } });
  fireEvent.blur(input);
}

describe('seasons settings page', () => {
  it(
    'lists seasons with their range and status',
    async () => {
      await renderPage();

      expect(await screen.findByText('Лето 2026')).toBeInTheDocument();
      expect(screen.getByText(/01\.06\.2026 — 31\.08\.2026/)).toBeInTheDocument();
      // Scoped to the table: the status words also appear as <option> labels in
      // the create form below it.
      const table = within(screen.getByRole('table'));
      expect(table.getByText(/Активный/)).toBeInTheDocument();
      expect(table.getByText(/Запланирован/)).toBeInTheDocument();
      expect(table.getByText(/финализирован/)).toBeInTheDocument();
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'offers no controls for a finalized season',
    async () => {
      await renderPage({ items: [FROZEN] });

      expect(await screen.findByText('Зима 2025')).toBeInTheDocument();
      expect(screen.getByText('сезон закрыт')).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /^Действия: / })).not.toBeInTheDocument();
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'offers no edit control for a closed, not-yet-finalized season and cannot reopen it (#721)',
    async () => {
      const { calls } = await renderPage({ items: [CLOSED_NOT_FINALIZED] });

      expect(await screen.findByText('Весна 2026')).toBeInTheDocument();
      expect(screen.getByText('сезон закрыт')).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /^Действия: / })).not.toBeInTheDocument();

      // Nothing in the UI can send a PATCH that would reopen it.
      expect(calls.filter((c) => c.init?.method === 'PATCH')).toHaveLength(0);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'offers Close only for the active season',
    async () => {
      await renderPage({ items: [ACTIVE, UPCOMING] });

      await screen.findByText('Лето 2026');
      expect(await rowAction('Лето 2026', 'Закрыть…')).toBeInTheDocument();
      expect(screen.getByRole('menuitem', { name: 'Изменить' })).toBeInTheDocument();
      fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
      expect(await rowAction('Осень 2026', 'Изменить')).toBeInTheDocument();
      expect(screen.queryByRole('menuitem', { name: 'Закрыть…' })).not.toBeInTheDocument();
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'renders the empty state when there are no seasons',
    async () => {
      await renderPage({ items: [] });
      expect(await screen.findByText('Сезонов пока нет')).toBeInTheDocument();
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'renders nothing at all when the list itself is forbidden',
    async () => {
      const { container } = await renderPage({ listStatus: 403 });
      await waitFor(() => expect(container).toBeEmptyDOMElement());
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'creates a season and posts ISO instants derived from the date inputs',
    async () => {
      const { calls } = await renderPage({ items: [] });
      await screen.findByText('Сезонов пока нет');

      fillForm({ name: 'Весна 2027', start: '2027-03-01', end: '2027-05-31' });
      fireEvent.click(screen.getByRole('button', { name: 'Создать' }));

      await waitFor(() => expect(calls.some((c) => c.init?.method === 'POST')).toBe(true));
      const post = calls.find((c) => c.init?.method === 'POST');
      expect(JSON.parse(String(post?.init?.body))).toEqual({
        name: 'Весна 2027',
        starts_at: '2027-03-01T00:00:00.000Z',
        ends_at: '2027-05-31T00:00:00.000Z',
        status: 'upcoming',
      });
      expect(await screen.findByText('Сезон создан.')).toBeInTheDocument();
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'refuses to submit an incomplete form without calling the API',
    async () => {
      const { calls } = await renderPage({ items: [] });
      await screen.findByText('Сезонов пока нет');

      fillForm({ name: 'Без дат' });
      fireEvent.click(screen.getByRole('button', { name: 'Создать' }));

      expect(await screen.findByText('Заполните название и обе даты.')).toBeInTheDocument();
      expect(calls.some((c) => c.init?.method === 'POST')).toBe(false);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'translates a server error code into Russian',
    async () => {
      await renderPage({ items: [], mutationStatus: 409, mutationError: 'active_season_exists' });
      await screen.findByText('Сезонов пока нет');

      fillForm({ name: 'Второй активный', start: '2027-03-01', end: '2027-05-31' });
      fireEvent.click(screen.getByRole('button', { name: 'Создать' }));

      expect(
        await screen.findByText('Активный сезон уже существует — закройте текущий.'),
      ).toBeInTheDocument();
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'falls back to the status code for an unrecognised error',
    async () => {
      await renderPage({ items: [], mutationStatus: 500, mutationError: 'kaboom' });
      await screen.findByText('Сезонов пока нет');

      fillForm({ name: 'Ошибка', start: '2027-03-01', end: '2027-05-31' });
      fireEvent.click(screen.getByRole('button', { name: 'Создать' }));

      expect(await screen.findByText('Ошибка 500')).toBeInTheDocument();
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'edits a season through PATCH and can be cancelled',
    async () => {
      const { calls } = await renderPage({ items: [UPCOMING] });
      await screen.findByText('Осень 2026');

      fireEvent.click(await rowAction('Осень 2026', 'Изменить'));
      expect(screen.getByText('Изменение сезона')).toBeInTheDocument();

      fillForm({ name: 'Осень 2026 (правка)' });
      fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }));

      await waitFor(() => expect(calls.some((c) => c.init?.method === 'PATCH')).toBe(true));
      const patch = calls.find((c) => c.init?.method === 'PATCH');
      expect(patch?.url).toBe('/api/v1/seasons/season-next');
      expect(await screen.findByText('Сезон обновлён.')).toBeInTheDocument();
      expect(screen.getByText('Новый сезон')).toBeInTheDocument();
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'restores the create form when an edit is cancelled',
    async () => {
      await renderPage({ items: [UPCOMING] });
      await screen.findByText('Осень 2026');

      fireEvent.click(await rowAction('Осень 2026', 'Изменить'));
      expect(screen.getByText('Изменение сезона')).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'Отмена' }));
      expect(screen.getByText('Новый сезон')).toBeInTheDocument();
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'closes the active season through PATCH',
    async () => {
      const { calls } = await renderPage({ items: [ACTIVE] });
      await screen.findByText('Лето 2026');

      fireEvent.click(await rowAction('Лето 2026', 'Закрыть…'));
      await screen.findByRole('dialog', { name: 'Закрыть сезон' });
      expect(calls.some((c) => c.init?.method === 'PATCH')).toBe(false);
      fireEvent.click(
        within(screen.getByRole('dialog', { name: 'Закрыть сезон' })).getByRole('button', {
          name: 'Закрыть сезон',
        }),
      );

      await waitFor(() => expect(calls.some((c) => c.init?.method === 'PATCH')).toBe(true));
      const patch = calls.find((c) => c.init?.method === 'PATCH');
      expect(JSON.parse(String(patch?.init?.body))).toEqual({ status: 'closed' });
      expect(await screen.findByText('Сезон закрыт.')).toBeInTheDocument();
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'surfaces a server error raised while closing a season',
    async () => {
      await renderPage({ items: [ACTIVE], mutationStatus: 422, mutationError: 'season_finalized' });
      await screen.findByText('Лето 2026');

      await confirmClose();

      expect(
        await screen.findByText('Сезон финализирован и больше не редактируется.'),
      ).toBeInTheDocument();
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'reports a network failure while closing a season and blocks a double click',
    async () => {
      const { fn, calls } = stubFetch({ items: [ACTIVE] });
      let rejectClose: (reason: Error) => void = () => {};
      const stubbed = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
        if (init?.method === 'PATCH') {
          calls.push({ url: String(input), init });
          return new Promise<Response>((_, reject) => {
            rejectClose = reject;
          });
        }
        return fn(input, init);
      });
      vi.stubGlobal('fetch', stubbed);
      render(<SeasonsSettingsPage />);
      await screen.findByText('Лето 2026');

      await confirmClose();
      // Пока закрытие идёт, пункт «Закрыть…» в «⋯» недоступен: второй клик ничего не шлёт.
      const closeItem = await rowAction('Лето 2026', 'Закрыть…');
      await waitFor(() => expect(closeItem).toHaveAttribute('aria-disabled', 'true'));
      fireEvent.click(closeItem);
      expect(calls.filter((c) => c.init?.method === 'PATCH')).toHaveLength(1);
      fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });

      rejectClose(new TypeError('Failed to fetch'));

      expect(
        await screen.findByText('Не удалось связаться с сервером. Проверьте подключение.'),
      ).toBeInTheDocument();
      expect(screen.queryByText('Failed to fetch')).not.toBeInTheDocument();
      await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
      expect(await rowAction('Лето 2026', 'Закрыть…')).not.toHaveAttribute('aria-disabled');
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'shows no edit controls to an operator without role:edit',
    async () => {
      await renderPage({ items: [ACTIVE, UPCOMING], permissions: ['events:view'] });
      await screen.findByText('Лето 2026');

      expect(screen.queryByRole('button', { name: /^Действия: / })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Создать' })).not.toBeInTheDocument();
      expect(
        await screen.findByText('Управление сезонами требует права на редактирование ролей.'),
      ).toBeInTheDocument();
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'hides the management surface for good once a mutation returns 403',
    async () => {
      await renderPage({ items: [UPCOMING], mutationStatus: 403 });
      await screen.findByText('Осень 2026');

      fillForm({ name: 'Нельзя', start: '2027-03-01', end: '2027-05-31' });
      fireEvent.click(screen.getByRole('button', { name: 'Создать' }));

      expect(
        await screen.findByText('Управление сезонами требует права на редактирование ролей.'),
      ).toBeInTheDocument();
      // The list stays readable; only the controls go away.
      expect(screen.getByText('Осень 2026')).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /^Действия: / })).not.toBeInTheDocument();
      expect(screen.getByText('только просмотр')).toBeInTheDocument();
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'hides the controls when closing a season returns 403',
    async () => {
      await renderPage({ items: [ACTIVE], mutationStatus: 403 });
      await screen.findByText('Лето 2026');

      await confirmClose();

      expect(
        await screen.findByText('Управление сезонами требует права на редактирование ролей.'),
      ).toBeInTheDocument();
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'does not close the season when the confirmation is cancelled',
    async () => {
      const { calls } = await renderPage({ items: [ACTIVE] });
      await screen.findByText('Лето 2026');

      fireEvent.click(await rowAction('Лето 2026', 'Закрыть…'));
      const dialog = await screen.findByRole('dialog', { name: 'Закрыть сезон' });
      fireEvent.click(within(dialog).getAllByRole('button', { name: 'Отмена' })[0] as HTMLElement);

      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      expect(calls.some((c) => c.init?.method === 'PATCH')).toBe(false);
    },
    TEST_TIMEOUT_MS,
  );
});
