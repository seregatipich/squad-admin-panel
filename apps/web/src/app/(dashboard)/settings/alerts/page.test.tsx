// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({
  redirect: vi.fn(),
  useRouter: vi.fn(() => ({ push: vi.fn(), refresh: vi.fn() })),
  usePathname: vi.fn(() => '/settings/alerts'),
  useSearchParams: vi.fn(() => new URLSearchParams()),
}));

import AlertsPage from './page';

const TEST_TIMEOUT_MS = 15_000;

const RULE = {
  id: 'rule-1',
  name: 'Падение боевого',
  type: 'server_crashed',
  config: {},
  channels: ['email'],
  enabled: true,
  created_at: '2026-07-20T10:00:00.000Z',
  updated_at: '2026-07-20T10:00:00.000Z',
};

const EVENT = {
  id: 'event-1',
  rule_id: 'rule-1',
  rule_name: 'Падение боевого',
  rule_type: 'server_crashed',
  triggered_at: '2026-07-21T12:00:00.000Z',
  payload: { server: 'ru-1' },
  severity: 'critical',
  delivered: true,
};

function mockFetch(
  opts: {
    permissions?: string[];
    rules?: unknown[];
    events?: unknown[];
    /** Answers every rule mutation with this status and JSON body instead of 200. */
    mutationReply?: { status: number; body: unknown };
  } = {},
): {
  calls: { url: string; init?: RequestInit }[];
  fn: ReturnType<typeof vi.fn>;
} {
  const permissions = opts.permissions ?? ['role:edit'];
  const calls: { url: string; init?: RequestInit }[] = [];
  const fn = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, init });
    if (url.startsWith('/api/v1/alert-rules')) {
      if (init?.method === 'DELETE' || init?.method === 'PUT' || init?.method === 'POST') {
        const reply = opts.mutationReply;
        return Promise.resolve(
          new Response(reply ? JSON.stringify(reply.body) : '{}', { status: reply?.status ?? 200 }),
        );
      }
      return Promise.resolve(new Response(JSON.stringify(opts.rules ?? [RULE]), { status: 200 }));
    }
    if (url.startsWith('/api/v1/alerts')) {
      return Promise.resolve(new Response(JSON.stringify(opts.events ?? [EVENT]), { status: 200 }));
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

describe('AlertsPage', () => {
  it('is a valid React component', () => {
    expect(AlertsPage).toBeDefined();
    expect(typeof AlertsPage).toBe('function');
  });

  it(
    'lists rules and their trigger history',
    async () => {
      mockFetch();
      render(<AlertsPage />);

      expect(await screen.findByRole('heading', { level: 1, name: 'Оповещения' })).toBeVisible();
      // Имя правила встречается и в списке правил, и в строке истории.
      expect(await screen.findAllByText('Падение боевого')).toHaveLength(2);
      expect(
        screen.getByRole('switch', { name: 'Включить правило Падение боевого' }),
      ).toBeChecked();
      expect(
        screen.getByRole('table', { name: 'История срабатываний правил' }),
      ).toBeInTheDocument();
      expect(screen.getByText('Критично')).toBeInTheDocument();
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'shows an empty state instead of an empty rule list',
    async () => {
      mockFetch({ rules: [], events: [] });
      render(<AlertsPage />);

      expect(await screen.findByText('Правил пока нет')).toBeInTheDocument();
      expect(screen.getByText('Срабатываний пока нет')).toBeInTheDocument();
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'hides management controls without the role:edit permission',
    async () => {
      mockFetch({ permissions: [] });
      render(<AlertsPage />);

      expect(await screen.findByText('Только просмотр')).toBeInTheDocument();
      expect(
        screen.queryByRole('button', { name: 'Удалить правило Падение боевого' }),
      ).not.toBeInTheDocument();
      expect(
        screen.getByRole('switch', { name: 'Включить правило Падение боевого' }),
      ).toBeDisabled();
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'keeps the rule when the delete confirmation is cancelled',
    async () => {
      const { calls } = mockFetch();
      render(<AlertsPage />);

      fireEvent.click(
        await screen.findByRole('button', { name: 'Удалить правило Падение боевого' }),
      );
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
      render(<AlertsPage />);

      fireEvent.click(
        await screen.findByRole('button', { name: 'Удалить правило Падение боевого' }),
      );
      const dialog = await screen.findByRole('dialog', { name: 'Удалить правило' });
      expect(dialog).toHaveTextContent('Падение боевого');
      fireEvent.click(within(dialog).getByRole('button', { name: 'Удалить правило' }));

      await waitFor(() => {
        const deletes = calls.filter((call) => call.init?.method === 'DELETE');
        expect(deletes).toHaveLength(1);
        expect(deletes[0]?.url).toBe('/api/v1/alert-rules/rule-1');
      });
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'toggles a rule through its switch',
    async () => {
      const { calls } = mockFetch();
      render(<AlertsPage />);

      fireEvent.click(
        await screen.findByRole('switch', { name: 'Включить правило Падение боевого' }),
      );

      await waitFor(() => {
        const puts = calls.filter((call) => call.init?.method === 'PUT');
        expect(puts).toHaveLength(1);
        expect(JSON.parse(String(puts[0]?.init?.body))).toEqual({ enabled: false });
      });
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'shows a system rule as immutable: no active switch and no delete button',
    async () => {
      mockFetch({
        rules: [{ ...RULE, id: 'rule-sys', name: 'Истечение VIP', type: 'role_expiring' }],
      });
      render(<AlertsPage />);

      expect(
        await screen.findByRole('switch', { name: 'Включить правило Истечение VIP' }),
      ).toBeDisabled();
      expect(screen.getByText('Системное')).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Удалить правило Истечение VIP' })).toBeNull();
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'refuses to create a rule without a name',
    async () => {
      const { calls } = mockFetch();
      render(<AlertsPage />);

      fireEvent.click(await screen.findByRole('button', { name: 'Добавить правило' }));

      expect(await screen.findByText('Укажите имя правила.')).toBeInTheDocument();
      expect(calls.filter((call) => call.init?.method === 'POST')).toHaveLength(0);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'creates a rule from the form',
    async () => {
      const { calls } = mockFetch();
      render(<AlertsPage />);

      fireEvent.change(await screen.findByLabelText('Имя'), {
        target: { value: 'Новое правило' },
      });
      fireEvent.click(screen.getByRole('button', { name: 'Добавить правило' }));

      await waitFor(() => {
        const posts = calls.filter((call) => call.init?.method === 'POST');
        expect(posts).toHaveLength(1);
        expect(JSON.parse(String(posts[0]?.init?.body))).toMatchObject({
          name: 'Новое правило',
          type: 'server_crashed',
          channels: ['email'],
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
      render(<AlertsPage />);

      expect(await screen.findByText('Не удалось загрузить оповещения')).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'Повторить' }));
      await waitFor(() => expect(fn.mock.calls.length).toBeGreaterThan(3));
    },
    TEST_TIMEOUT_MS,
  );

  // #670: a partial failure (one of the three legs 500s) must not leave the
  // page skeleton-only forever — the retry banner has to actually be visible
  // alongside whatever data did load, not hidden behind a permanent skeleton.
  it(
    'shows the retry banner without getting stuck on the skeleton when only one leg fails',
    async () => {
      const fn = vi.fn((input: RequestInfo | URL) => {
        const url = String(input);
        if (url.startsWith('/api/v1/alerts')) {
          return Promise.resolve(new Response('{}', { status: 500 }));
        }
        if (url.startsWith('/api/v1/alert-rules')) {
          return Promise.resolve(new Response(JSON.stringify([RULE]), { status: 200 }));
        }
        return Promise.resolve(
          new Response(JSON.stringify({ permissions: ['role:edit'] }), {
            status: 200,
          }),
        );
      });
      vi.stubGlobal('fetch', fn);
      render(<AlertsPage />);

      expect(await screen.findByText('Не удалось загрузить оповещения')).toBeInTheDocument();
      // The rules table (which DID load) must render — not a skeleton forever.
      expect(await screen.findByText('Падение боевого')).toBeInTheDocument();
    },
    TEST_TIMEOUT_MS,
  );

  // #670: a network-level rejection (not an HTTP error status) previously
  // was an unhandled promise rejection with no error/retry UI at all.
  it(
    'surfaces the retry banner on a network-level rejection, not just an HTTP error',
    async () => {
      const fn = vi.fn(() => Promise.reject(new Error('network down')));
      vi.stubGlobal('fetch', fn);
      render(<AlertsPage />);

      expect(await screen.findByText('Не удалось загрузить оповещения')).toBeInTheDocument();
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'sends the desired state when enabling a disabled rule',
    async () => {
      const { calls } = mockFetch({ rules: [{ ...RULE, enabled: false }] });
      render(<AlertsPage />);

      fireEvent.click(
        await screen.findByRole('switch', { name: 'Включить правило Падение боевого' }),
      );

      await waitFor(() => {
        const puts = calls.filter((call) => call.init?.method === 'PUT');
        expect(JSON.parse(String(puts[0]?.init?.body))).toEqual({ enabled: true });
      });
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'lets a cleared numeric field be retyped instead of snapping to 1',
    async () => {
      mockFetch();
      render(<AlertsPage />);
      fireEvent.change(await screen.findByLabelText('Тип'), {
        target: { value: 'unusual_activity' },
      });

      const threshold = screen.getByLabelText('Порог подключений');
      fireEvent.change(threshold, { target: { value: '' } });
      expect(threshold).toHaveValue(null);
      fireEvent.change(threshold, { target: { value: '2' } });
      fireEvent.change(threshold, { target: { value: '20' } });

      expect(threshold).toHaveValue(20);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'refuses to create an unusual_activity rule with a cleared or fractional window',
    async () => {
      const { calls } = mockFetch();
      render(<AlertsPage />);
      fireEvent.change(await screen.findByLabelText('Имя'), { target: { value: 'Всплеск' } });
      fireEvent.change(screen.getByLabelText('Тип'), { target: { value: 'unusual_activity' } });

      fireEvent.change(screen.getByLabelText('Окно, мин'), { target: { value: '' } });
      fireEvent.click(screen.getByRole('button', { name: 'Добавить правило' }));
      expect(await screen.findByText(/Окно должно быть целым числом минут/)).toBeInTheDocument();

      fireEvent.change(screen.getByLabelText('Окно, мин'), { target: { value: '2.5' } });
      fireEvent.click(screen.getByRole('button', { name: 'Добавить правило' }));
      expect(await screen.findByText(/Окно должно быть целым числом минут/)).toBeInTheDocument();
      expect(calls.filter((call) => call.init?.method === 'POST')).toHaveLength(0);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'sends the typed numbers in the unusual_activity config',
    async () => {
      const { calls } = mockFetch();
      render(<AlertsPage />);
      fireEvent.change(await screen.findByLabelText('Имя'), { target: { value: 'Всплеск' } });
      fireEvent.change(screen.getByLabelText('Тип'), { target: { value: 'unusual_activity' } });
      fireEvent.change(screen.getByLabelText('Порог подключений'), { target: { value: '20' } });
      fireEvent.click(screen.getByRole('button', { name: 'Добавить правило' }));

      await waitFor(() => {
        const post = calls.find((call) => call.init?.method === 'POST');
        expect(JSON.parse(String(post?.init?.body)).config).toEqual({
          windowMinutes: 5,
          connectThreshold: 20,
        });
      });
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'shows Russian text, not the raw API message or code, when creating a rule fails',
    async () => {
      mockFetch({
        mutationReply: {
          status: 400,
          body: { error: 'invalid_config', message: 'body/config bad' },
        },
      });
      render(<AlertsPage />);
      fireEvent.change(await screen.findByLabelText('Имя'), { target: { value: 'Новое' } });
      fireEvent.click(screen.getByRole('button', { name: 'Добавить правило' }));

      expect(await screen.findByText(/параметры правила не прошли проверку/)).toBeInTheDocument();
      expect(screen.queryByText(/body\/config bad|invalid_config/)).toBeNull();
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'falls back to the HTTP status in Russian for an unknown error code',
    async () => {
      mockFetch({ mutationReply: { status: 500, body: { error: 'db_exploded' } } });
      render(<AlertsPage />);
      fireEvent.click(
        await screen.findByRole('switch', { name: 'Включить правило Падение боевого' }),
      );

      expect(await screen.findByText(/Сервер вернул ошибку \(код 500\)/)).toBeInTheDocument();
      expect(screen.queryByText(/HTTP 500|db_exploded/)).toBeNull();
    },
    TEST_TIMEOUT_MS,
  );
});
