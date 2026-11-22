// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import MessageTemplatesPage from './page';

const TEST_TIMEOUT_MS = 15_000;

const TEMPLATE = {
  id: 'tpl-1',
  title: 'Освободить технику',
  body: '{player}, освободите технику на {server}.',
  category: 'warn',
  locale: 'ru',
  sort_order: 3,
  is_enabled: true,
  created_at: '2026-07-20T10:00:00.000Z',
  updated_at: '2026-07-20T10:00:00.000Z',
};

function mockFetch(
  opts: {
    permissions?: string[];
    templates?: unknown[];
    /** Makes every list GET after the first one answer 500. */
    failReload?: boolean;
  } = {},
) {
  const permissions = opts.permissions ?? ['message_template:manage'];
  const calls: { url: string; init?: RequestInit }[] = [];
  let listReads = 0;
  const fn = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, init });
    if (url.startsWith('/api/v1/message-templates')) {
      if (init?.method) return Promise.resolve(new Response('{}', { status: 200 }));
      listReads += 1;
      if (opts.failReload && listReads > 1) {
        return Promise.resolve(new Response('{}', { status: 500 }));
      }
      return Promise.resolve(
        new Response(JSON.stringify(opts.templates ?? [TEMPLATE]), { status: 200 }),
      );
    }
    return Promise.resolve(new Response(JSON.stringify({ permissions }), { status: 200 }));
  });
  vi.stubGlobal('fetch', fn);
  return { calls, fn };
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

/** Создание — в диалоге «Новый шаблон» (§2.G): открыть его перед заполнением формы. */
async function openCreateForm() {
  fireEvent.click(await screen.findByRole('button', { name: 'Новый шаблон' }));
}

describe('MessageTemplatesPage', () => {
  it('is a valid React component', () => {
    expect(MessageTemplatesPage).toBeDefined();
    expect(typeof MessageTemplatesPage).toBe('function');
  });

  it(
    'lists the stored templates grouped by category',
    async () => {
      mockFetch();
      render(<MessageTemplatesPage />);

      expect(
        await screen.findByRole('heading', { level: 1, name: 'Шаблоны сообщений' }),
      ).toBeVisible();
      const table = await screen.findByRole('navigation', { name: 'Шаблоны сообщений' });
      expect(within(table).getByText('Освободить технику')).toBeInTheDocument();
      expect(within(table).getByText('включён')).toBeInTheDocument();
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'shows an empty state instead of an empty table',
    async () => {
      mockFetch({ templates: [] });
      render(<MessageTemplatesPage />);

      expect(await screen.findByText('Шаблонов пока нет')).toBeInTheDocument();
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'hides the editing controls without the message_template:manage permission',
    async () => {
      mockFetch({ permissions: [] });
      render(<MessageTemplatesPage />);

      await screen.findByRole('navigation', { name: 'Шаблоны сообщений' });
      expect(screen.queryByRole('button', { name: 'Изменить' })).not.toBeInTheDocument();
      expect(screen.queryByLabelText('Название')).not.toBeInTheDocument();
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'keeps the template when the delete confirmation is cancelled',
    async () => {
      const { calls } = mockFetch();
      render(<MessageTemplatesPage />);

      fireEvent.click(
        await screen.findByRole('button', { name: 'Удалить шаблон Освободить технику' }),
      );
      const dialog = await screen.findByRole('dialog', { name: 'Удалить шаблон' });
      // «Отмена» носят и крестик окна, и кнопка подвала — нужна вторая.
      const cancels = within(dialog).getAllByRole('button', { name: 'Отмена' });
      fireEvent.click(cancels[cancels.length - 1] as HTMLElement);

      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
      expect(calls.filter((call) => call.init?.method === 'DELETE')).toHaveLength(0);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'deletes a template only after the confirmation dialog is confirmed',
    async () => {
      const { calls } = mockFetch();
      render(<MessageTemplatesPage />);

      fireEvent.click(
        await screen.findByRole('button', { name: 'Удалить шаблон Освободить технику' }),
      );
      const dialog = await screen.findByRole('dialog', { name: 'Удалить шаблон' });
      expect(dialog).toHaveTextContent('Освободить технику');
      fireEvent.click(within(dialog).getByRole('button', { name: 'Удалить шаблон' }));

      await waitFor(() => {
        const deletes = calls.filter((call) => call.init?.method === 'DELETE');
        expect(deletes).toHaveLength(1);
        expect(deletes[0]?.url).toBe('/api/v1/message-templates/tpl-1');
      });
      expect(await screen.findByText('Шаблон удалён.')).toBeInTheDocument();
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'toggles a template through its switch',
    async () => {
      const { calls } = mockFetch();
      render(<MessageTemplatesPage />);

      fireEvent.click(
        await screen.findByRole('switch', { name: 'Включить шаблон Освободить технику' }),
      );

      await waitFor(() => {
        const patches = calls.filter((call) => call.init?.method === 'PATCH');
        expect(patches).toHaveLength(1);
        expect(JSON.parse(String(patches[0]?.init?.body))).toEqual({ is_enabled: false });
      });
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'tells the author, while writing, which windows will offer the template',
    async () => {
      mockFetch();
      render(<MessageTemplatesPage />);
      await openCreateForm();
      // Подсказка в окне редактора; у выбранного шаблона справа своя такая же строка.
      const editor = within(screen.getByRole('dialog', { name: 'Новый шаблон' }));
      const body = editor.getByLabelText(/^Текст/);
      expect(editor.queryByText(/шаблон подойдёт и для объявления всем/)).not.toBeInTheDocument();

      fireEvent.change(body, { target: { value: '{player}, правила сервера {server}' } });
      expect(editor.getByText(/в объявлении всем он не предлагается/)).toBeInTheDocument();

      fireEvent.change(body, { target: { value: 'Добро пожаловать на {server}' } });
      expect(editor.getByText(/шаблон подойдёт и для объявления всем/)).toBeInTheDocument();
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'refuses to save a template without a title',
    async () => {
      const { calls } = mockFetch();
      render(<MessageTemplatesPage />);
      await openCreateForm();

      fireEvent.click(screen.getByRole('button', { name: 'Создать' }));

      expect(await screen.findByText('Укажите название шаблона.')).toBeInTheDocument();
      expect(calls.filter((call) => call.init?.method === 'POST')).toHaveLength(0);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'refuses a negative, fractional or oversized sort order without calling the API (#717)',
    async () => {
      const { calls } = mockFetch();
      render(<MessageTemplatesPage />);
      await openCreateForm();
      fireEvent.change(await screen.findByLabelText('Название'), { target: { value: 'Тест' } });
      fireEvent.change(screen.getByLabelText(/^Текст/), { target: { value: 'Текст {player}' } });

      for (const invalid of ['-5', '1.5', '200000']) {
        fireEvent.change(screen.getByLabelText('Порядок'), { target: { value: invalid } });
        // Submit the form directly: the browser's own min/max/step validation would
        // otherwise intercept the click before the page's check runs.
        fireEvent.submit(screen.getByLabelText('Порядок').closest('form') as HTMLFormElement);
        expect(
          await screen.findByText('Порядок — целое число от 0 до 100000.'),
        ).toBeInTheDocument();
      }
      expect(calls.filter((call) => call.init?.method === 'POST')).toHaveLength(0);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'loads a template into the form for editing and can abandon it',
    async () => {
      mockFetch();
      render(<MessageTemplatesPage />);

      fireEvent.click(await screen.findByRole('button', { name: 'Изменить' }));
      expect(await screen.findByLabelText('Название')).toHaveValue('Освободить технику');
      expect(screen.getByRole('button', { name: 'Сохранить' })).toBeInTheDocument();

      fireEvent.click(screen.getByRole('button', { name: 'Отмена' }));
      // Отмена закрывает диалог; новый шаблон открывается с пустым черновиком.
      await waitFor(() => expect(screen.queryByLabelText('Название')).toBeNull());
      await openCreateForm();
      expect(screen.getByLabelText('Название')).toHaveValue('');
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'creates a template from the form',
    async () => {
      const { calls } = mockFetch();
      render(<MessageTemplatesPage />);
      await openCreateForm();

      fireEvent.change(await screen.findByLabelText('Название'), {
        target: { value: 'Новый шаблон' },
      });
      fireEvent.change(screen.getByLabelText(/^Текст/), { target: { value: 'Привет {player}' } });
      fireEvent.click(screen.getByRole('button', { name: 'Создать' }));

      await waitFor(() => {
        const posts = calls.filter((call) => call.init?.method === 'POST');
        expect(posts).toHaveLength(1);
        expect(JSON.parse(String(posts[0]?.init?.body))).toMatchObject({
          title: 'Новый шаблон',
          body: 'Привет {player}',
          category: 'warn',
          locale: 'ru',
        });
      });
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'reports a failed load',
    async () => {
      vi.stubGlobal(
        'fetch',
        vi.fn(() => Promise.resolve(new Response('{}', { status: 500 }))),
      );
      render(<MessageTemplatesPage />);

      expect(await screen.findByText('Сервер вернул ошибку (код 500).')).toBeInTheDocument();
      expect(screen.queryByText('HTTP 500')).toBeNull();
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'clears the draft once the create succeeded even when the list reload fails',
    async () => {
      const { calls } = mockFetch({ failReload: true });
      render(<MessageTemplatesPage />);
      await openCreateForm();

      fireEvent.change(await screen.findByLabelText('Название'), { target: { value: 'Новый' } });
      fireEvent.change(screen.getByLabelText(/^Текст/), { target: { value: 'Привет {player}' } });
      fireEvent.click(screen.getByRole('button', { name: 'Создать' }));

      expect(await screen.findByText(/Шаблон создан, но список не обновился/)).toBeInTheDocument();
      // Черновик сброшен: диалог закрыт, повторно отправить заполненную форму нельзя.
      expect(screen.queryByLabelText('Название')).toBeNull();
      expect(calls.filter((call) => call.init?.method === 'POST')).toHaveLength(1);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'shows Russian text, not a raw HTTP status and code, when saving a template fails',
    async () => {
      const { fn } = mockFetch();
      const base = fn.getMockImplementation() as (
        input: RequestInfo | URL,
        init?: RequestInit,
      ) => Promise<Response>;
      fn.mockImplementation((input, init) =>
        init?.method === 'POST'
          ? Promise.resolve(
              new Response(JSON.stringify({ error: 'insert_failed' }), { status: 500 }),
            )
          : base(input, init),
      );
      render(<MessageTemplatesPage />);
      await openCreateForm();

      fireEvent.change(await screen.findByLabelText('Название'), { target: { value: 'Новый' } });
      fireEvent.change(screen.getByLabelText(/^Текст/), { target: { value: 'Привет' } });
      fireEvent.click(screen.getByRole('button', { name: 'Создать' }));

      expect(await screen.findByText('Шаблон не удалось сохранить.')).toBeInTheDocument();
      expect(screen.queryByText(/HTTP 500|insert_failed/)).toBeNull();
    },
    TEST_TIMEOUT_MS,
  );
});
