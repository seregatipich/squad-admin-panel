// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import AutomationPage from './page';

const TEST_TIMEOUT_MS = 15_000;

const RULE = {
  id: 'rule-1',
  server_id: null,
  name: 'Кик за спам',
  condition_type: 'chat_keyword',
  condition: { keyword: 'спам' },
  action_type: 'kick',
  action: { reason: 'спам' },
  enabled: true,
  created_at: '2026-07-20T10:00:00.000Z',
  updated_at: '2026-07-20T10:00:00.000Z',
};

const RUN = {
  id: 'run-1',
  rule_id: 'rule-1',
  rule_name: 'Кик за спам',
  condition_type: 'chat_keyword',
  action_type: 'kick',
  fired_at: '2026-07-21T12:00:00.000Z',
  matched: { keyword: 'спам' },
  action_result: null,
  dry_run: true,
  status: 'executed',
};

function mockFetch(
  opts: {
    permissions?: string[];
    rules?: unknown[];
    runs?: unknown[];
    /** Answers every rule mutation with this status and JSON body instead of 200. */
    mutationReply?: { status: number; body: unknown };
  } = {},
) {
  const permissions = opts.permissions ?? ['trigger:edit'];
  const calls: { url: string; init?: RequestInit }[] = [];
  const fn = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, init });
    if (url.endsWith('/dry-run')) {
      return Promise.resolve(new Response(JSON.stringify({ matched: true }), { status: 200 }));
    }
    if (url.startsWith('/api/v1/automation-rules')) {
      if (init?.method) {
        const reply = opts.mutationReply;
        return Promise.resolve(
          new Response(reply ? JSON.stringify(reply.body) : '{}', { status: reply?.status ?? 200 }),
        );
      }
      return Promise.resolve(new Response(JSON.stringify(opts.rules ?? [RULE]), { status: 200 }));
    }
    if (url.startsWith('/api/v1/automation-runs')) {
      return Promise.resolve(new Response(JSON.stringify(opts.runs ?? [RUN]), { status: 200 }));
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

/** Создание — кнопкой «+ Создать правило» в диалоге «Новое правило» (§2.G): открыть его перед заполнением формы. */
async function openCreateForm() {
  fireEvent.click(await screen.findByRole('button', { name: 'Создать правило' }));
}

describe('AutomationPage', () => {
  it('is a valid React component', () => {
    expect(AutomationPage).toBeDefined();
    expect(typeof AutomationPage).toBe('function');
  });

  it(
    'lists rules and their run history in Russian',
    async () => {
      mockFetch();
      render(<AutomationPage />);

      expect(await screen.findByRole('heading', { level: 1, name: 'Автоматизация' })).toBeVisible();
      expect(await screen.findAllByText('Кик за спам')).toHaveLength(2);
      expect(screen.getByText('Выполнено')).toBeInTheDocument();
      expect(
        screen.getByRole('table', { name: 'История срабатываний правил автоматизации' }),
      ).toBeInTheDocument();
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'replaces the skeleton with the error banner when a request rejects',
    async () => {
      vi.stubGlobal(
        'fetch',
        vi.fn(() => Promise.reject(new Error('network down'))),
      );
      render(<AutomationPage />);

      expect(await screen.findByText('Не удалось загрузить автоматизацию')).toBeInTheDocument();
      expect(screen.queryByLabelText('Загрузка правил автоматизации')).toBeNull();
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'shows Russian text instead of the English validator message on a schema rejection',
    async () => {
      const { fn } = mockFetch();
      const base = fn.getMockImplementation() as (
        input: RequestInfo | URL,
        init?: RequestInit,
      ) => Promise<Response>;
      fn.mockImplementation((input, init) =>
        init?.method === 'POST'
          ? Promise.resolve(
              new Response(
                JSON.stringify({
                  error: 'Bad Request',
                  message: 'body/condition/threshold too big',
                }),
                { status: 400 },
              ),
            )
          : base(input, init),
      );
      render(<AutomationPage />);
      await openCreateForm();

      fireEvent.change(await screen.findByLabelText('Имя'), { target: { value: 'Новое' } });
      fireEvent.click(screen.getByRole('button', { name: 'Добавить правило' }));

      expect(await screen.findByText(/введённые значения не прошли проверку/)).toBeInTheDocument();
      expect(screen.queryByText(/threshold too big/)).toBeNull();
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'shows empty states for both lists',
    async () => {
      mockFetch({ rules: [], runs: [] });
      render(<AutomationPage />);

      expect(await screen.findByText('Правил пока нет')).toBeInTheDocument();
      expect(screen.getByText('Срабатываний пока нет')).toBeInTheDocument();
    },
    TEST_TIMEOUT_MS,
  );

  it.each([
    ['time_of_day', true, 'rcon command not delivered: not_sent (будет повторено)'],
    ['player_count', true, 'rcon command not delivered: not_sent (будет повторено)'],
    [
      'player_flag',
      true,
      'rcon command not delivered: not_sent (повтор возможен при следующем событии)',
    ],
    [
      'chat_keyword',
      true,
      'rcon command not delivered: not_sent (повтор возможен при следующем событии)',
    ],
    [null, true, 'rcon command not delivered: not_sent'],
    ['time_of_day', false, 'rcon command not delivered: not_sent (не будет повторено)'],
    ['player_count', false, 'rcon command not delivered: not_sent (не будет повторено)'],
    ['player_flag', false, 'rcon command not delivered: not_sent (не будет повторено)'],
  ])(
    'tells whether a failed %s run is retried, as the worker really does (retryable=%s)',
    async (conditionType, retryable, note) => {
      mockFetch({
        runs: [
          {
            ...RUN,
            condition_type: conditionType,
            status: 'failed',
            dry_run: false,
            action_result: { error: 'rcon command not delivered: not_sent', retryable },
          },
        ],
      });
      render(<AutomationPage />);

      expect(await screen.findByText(note)).toBeInTheDocument();
      expect(screen.getByText('Ошибка')).toBeInTheDocument();
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'lists the run history as cards on a phone instead of a five-column table (Ж6)',
    async () => {
      vi.stubGlobal(
        'matchMedia',
        (query: string) =>
          ({
            matches: false,
            media: query,
            addEventListener: () => {},
            removeEventListener: () => {},
          }) as unknown as MediaQueryList,
      );
      mockFetch({
        runs: [{ ...RUN, status: 'failed', action_result: { error: 'redis unavailable' } }],
      });
      render(<AutomationPage />);

      const list = await screen.findByRole('list', {
        name: 'История срабатываний правил автоматизации',
      });
      expect(screen.queryByRole('table')).toBeNull();
      expect(list).toHaveTextContent('Кик за спам');
      expect(list).toHaveTextContent('тест');
      expect(list).toHaveTextContent('redis unavailable');
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'shows the error of a failed run without a retry hint when the run has no retryable flag',
    async () => {
      mockFetch({
        runs: [{ ...RUN, status: 'failed', action_result: { error: 'redis unavailable' } }],
      });
      render(<AutomationPage />);

      expect(await screen.findByText('redis unavailable')).toBeInTheDocument();
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'shows no failure note for a run that did not fail',
    async () => {
      mockFetch({ runs: [{ ...RUN, action_result: { queued: true } }] });
      render(<AutomationPage />);

      await screen.findByText('Выполнено');
      expect(screen.queryByText(/повторено/)).toBeNull();
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'hides management controls without the trigger:edit permission',
    async () => {
      mockFetch({ permissions: [] });
      render(<AutomationPage />);

      expect(await screen.findByText('Только просмотр')).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Тест' })).not.toBeInTheDocument();
      expect(screen.getByRole('switch', { name: 'Включить правило Кик за спам' })).toBeDisabled();
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'hides management controls for a role editor without trigger:edit (#111)',
    async () => {
      mockFetch({ permissions: ['role:edit'] });
      render(<AutomationPage />);

      expect(await screen.findByText('Только просмотр')).toBeInTheDocument();
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'keeps the rule when the delete confirmation is cancelled',
    async () => {
      const { calls } = mockFetch();
      render(<AutomationPage />);

      fireEvent.click(await screen.findByRole('button', { name: 'Удалить правило Кик за спам' }));
      const dialog = await screen.findByRole('dialog', { name: 'Удалить правило' });
      // «Отмена» носят и крестик окна, и кнопка подвала — нужна вторая.
      const cancels = within(dialog).getAllByRole('button', { name: 'Отмена' });
      fireEvent.click(cancels[cancels.length - 1] as HTMLElement);

      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
      expect(calls.filter((call) => call.init?.method === 'DELETE')).toHaveLength(0);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'deletes a rule only after the confirmation dialog is confirmed',
    async () => {
      const { calls } = mockFetch();
      render(<AutomationPage />);

      fireEvent.click(await screen.findByRole('button', { name: 'Удалить правило Кик за спам' }));
      const dialog = await screen.findByRole('dialog', { name: 'Удалить правило' });
      expect(dialog).toHaveTextContent('Кик за спам');
      fireEvent.click(within(dialog).getByRole('button', { name: 'Удалить правило' }));

      await waitFor(() => {
        const deletes = calls.filter((call) => call.init?.method === 'DELETE');
        expect(deletes).toHaveLength(1);
        expect(deletes[0]?.url).toBe('/api/v1/automation-rules/rule-1');
      });
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'reports the outcome of a dry run without executing the action',
    async () => {
      const { calls } = mockFetch();
      render(<AutomationPage />);

      fireEvent.click(await screen.findByRole('button', { name: 'Тест' }));

      expect(await screen.findByText(/условие сработало/)).toBeInTheDocument();
      expect(calls.some((call) => call.url.endsWith('/dry-run'))).toBe(true);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'refuses to create a rule without a name',
    async () => {
      const { calls } = mockFetch();
      render(<AutomationPage />);
      await openCreateForm();

      fireEvent.click(screen.getByRole('button', { name: 'Добавить правило' }));

      expect(await screen.findByText('Укажите имя правила.')).toBeInTheDocument();
      expect(calls.filter((call) => call.init?.method === 'POST')).toHaveLength(0);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'creates a rule from the form',
    async () => {
      const { calls } = mockFetch();
      render(<AutomationPage />);
      await openCreateForm();

      fireEvent.change(await screen.findByLabelText('Имя'), { target: { value: 'Новое' } });
      fireEvent.click(screen.getByRole('button', { name: 'Добавить правило' }));

      await waitFor(() => {
        const posts = calls.filter((call) => call.init?.method === 'POST');
        expect(posts).toHaveLength(1);
        expect(JSON.parse(String(posts[0]?.init?.body))).toMatchObject({
          name: 'Новое',
          condition_type: 'chat_keyword',
          action_type: 'warn',
          enabled: true,
        });
      });
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'reports a failed load with a retry action',
    async () => {
      const fn = vi.fn(() => Promise.resolve(new Response('{}', { status: 500 })));
      vi.stubGlobal('fetch', fn);
      render(<AutomationPage />);

      expect(await screen.findByText('Не удалось загрузить автоматизацию')).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'Повторить' }));
      await waitFor(() => expect(fn.mock.calls.length).toBeGreaterThan(3));
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'sends the desired state when toggling a rule',
    async () => {
      const { calls } = mockFetch({ rules: [{ ...RULE, enabled: false }] });
      render(<AutomationPage />);

      fireEvent.click(await screen.findByRole('switch', { name: /Кик за спам/ }));

      await waitFor(() => {
        const put = calls.find((call) => call.init?.method === 'PUT');
        expect(JSON.parse(String(put?.init?.body))).toEqual({ enabled: true });
      });
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'shows Russian text, not the raw API message, when creating a rule fails',
    async () => {
      mockFetch({
        mutationReply: {
          status: 400,
          body: { error: 'invalid_condition', message: 'body/condition must have keyword' },
        },
      });
      render(<AutomationPage />);
      await openCreateForm();
      fireEvent.change(await screen.findByLabelText('Имя'), { target: { value: 'Новое' } });
      fireEvent.click(screen.getByRole('button', { name: 'Добавить правило' }));

      expect(await screen.findByText(/условие правила заполнено некорректно/)).toBeInTheDocument();
      expect(screen.queryByText(/must have keyword|invalid_condition/)).toBeNull();
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'falls back to the HTTP status in Russian when deleting a rule fails with an unknown code',
    async () => {
      mockFetch({ mutationReply: { status: 500, body: { error: 'db_exploded' } } });
      render(<AutomationPage />);

      fireEvent.click(await screen.findByRole('button', { name: 'Удалить правило Кик за спам' }));
      const dialog = await screen.findByRole('dialog', { name: /Удалить/ });
      fireEvent.click(within(dialog).getByRole('button', { name: /Удалить/ }));

      expect(await screen.findByText(/Сервер вернул ошибку \(код 500\)/)).toBeInTheDocument();
      expect(screen.queryByText(/HTTP 500|db_exploded/)).toBeNull();
    },
    TEST_TIMEOUT_MS,
  );
});
