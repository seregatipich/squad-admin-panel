// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { deferred } from '@/test-support';
import ChatFlagsPage from './page';

const TEST_TIMEOUT_MS = 15_000;

const RULE = {
  id: 'rule-1',
  pattern: 'мудак',
  pattern_type: 'word',
  locale: 'ru',
  enabled: true,
  created_by: null,
  author_name: 'Админ',
  created_at: '2026-07-20T10:00:00.000Z',
};

function mockFetch(
  opts: {
    canMutate?: boolean;
    reindexStatus?: number;
    patchReply?: { status: number; body: unknown };
  } = {},
) {
  const canMutate = opts.canMutate ?? true;
  const reindexStatus = opts.reindexStatus ?? 200;
  const calls: { url: string; init?: RequestInit }[] = [];
  const fn = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input.toString();
    calls.push({ url, init });
    if (url.endsWith('/api/v1/settings/chat-flag-rules')) {
      return Promise.resolve(
        new Response(JSON.stringify({ items: [RULE], can_mutate: canMutate }), { status: 200 }),
      );
    }
    if (url.endsWith('/api/v1/settings/chat-flag-rules/reindex') && init?.method === 'POST') {
      const body =
        reindexStatus === 200
          ? { days: 7, scanned: 0, flagged: 0, changed: 0 }
          : { error: 'reindex_in_progress' };
      return Promise.resolve(new Response(JSON.stringify(body), { status: reindexStatus }));
    }
    if (url.includes('/api/v1/settings/chat-flag-rules/') && init?.method === 'PATCH') {
      const reply = opts.patchReply ?? { status: 200, body: RULE };
      return Promise.resolve(new Response(JSON.stringify(reply.body), { status: reply.status }));
    }
    if (url.includes('/api/v1/settings/chat-flag-rules/') && init?.method === 'DELETE') {
      return Promise.resolve(new Response(null, { status: 204 }));
    }
    if (url.endsWith('/api/v1/settings/chat-flag-rules/reindex')) {
      return Promise.resolve(
        new Response(JSON.stringify({ scanned: 0, flagged: 0 }), { status: 200 }),
      );
    }
    return Promise.reject(new Error(`unexpected fetch: ${url}`));
  });
  return { fn, calls };
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

/** «⋯» строки реестра: «Изменить» и «Удалить» — пункты меню (спека §1.5). */
async function openRowMenu(pattern: string) {
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: `Действия: ${pattern}` }));
  });
}

describe('ChatFlagsPage', () => {
  it('is a valid React component', () => {
    expect(ChatFlagsPage).toBeDefined();
    expect(typeof ChatFlagsPage).toBe('function');
  });

  it(
    'lists the loaded rules under the page heading',
    async () => {
      const { fn } = mockFetch();
      vi.stubGlobal('fetch', fn);
      render(<ChatFlagsPage />);
      expect(await screen.findByRole('heading', { name: 'Флаги чата' })).toBeInTheDocument();
      expect(await screen.findByText('мудак')).toBeInTheDocument();
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'deletes a rule only after the confirmation dialog is confirmed',
    async () => {
      const { fn, calls } = mockFetch();
      vi.stubGlobal('fetch', fn);
      render(<ChatFlagsPage />);
      await screen.findByText('мудак');

      await openRowMenu('мудак');
      fireEvent.click(await screen.findByRole('menuitem', { name: 'Удалить' }));

      const dialog = await screen.findByRole('dialog', { name: 'Удалить правило' });
      expect(dialog).toHaveTextContent('мудак');
      expect(calls.some((c) => c.init?.method === 'DELETE')).toBe(false);

      fireEvent.click(within(dialog).getByRole('button', { name: 'Удалить правило' }));

      await waitFor(() => {
        expect(calls.some((c) => c.init?.method === 'DELETE')).toBe(true);
      });
      expect(await screen.findByText('Правило удалено.')).toBeInTheDocument();
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'explains a 409 from reindex as a run already in progress (#345)',
    async () => {
      const { fn } = mockFetch({ reindexStatus: 409 });
      vi.stubGlobal('fetch', fn);
      render(<ChatFlagsPage />);
      await screen.findByText('мудак');
      fireEvent.click(screen.getByRole('button', { name: 'Переиндексировать' }));
      expect(
        await screen.findByText('Переиндексация уже выполняется — дождитесь её завершения.'),
      ).toBeInTheDocument();
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'hides mutating controls when the API reports can_mutate=false',
    async () => {
      const { fn } = mockFetch({ canMutate: false });
      vi.stubGlobal('fetch', fn);
      render(<ChatFlagsPage />);
      await screen.findByText('мудак');
      expect(screen.queryByRole('button', { name: /Действия:/ })).toBeNull();
      expect(screen.queryByRole('button', { name: 'Переиндексировать' })).toBeNull();
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'lets the reindex days field stay empty while typing instead of snapping to 1',
    async () => {
      const { fn, calls } = mockFetch();
      vi.stubGlobal('fetch', fn);
      render(<ChatFlagsPage />);
      await screen.findByText('мудак');

      const input = screen.getByLabelText('Дней назад') as HTMLInputElement;
      fireEvent.change(input, { target: { value: '' } });
      expect(input.value).toBe('');
      fireEvent.change(input, { target: { value: '30' } });
      expect(input.value).toBe('30');

      fireEvent.click(screen.getByRole('button', { name: 'Переиндексировать' }));

      await waitFor(() => {
        const reindexCall = calls.find((c) => c.url.endsWith('/reindex'));
        expect(reindexCall).toBeDefined();
        expect(JSON.parse(String(reindexCall?.init?.body))).toEqual({ days: 30 });
      });
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'clamps an out-of-range reindex days value on blur',
    async () => {
      const { fn } = mockFetch();
      vi.stubGlobal('fetch', fn);
      render(<ChatFlagsPage />);
      await screen.findByText('мудак');

      const input = screen.getByLabelText('Дней назад') as HTMLInputElement;
      fireEvent.change(input, { target: { value: '9000' } });
      fireEvent.blur(input);
      expect(input.value).toBe('365');

      fireEvent.change(input, { target: { value: '' } });
      fireEvent.blur(input);
      expect(input.value).toBe('1');
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'sends the desired state when toggling a rule',
    async () => {
      const { fn, calls } = mockFetch();
      vi.stubGlobal('fetch', fn);
      render(<ChatFlagsPage />);
      await screen.findByText('мудак');

      fireEvent.click(screen.getByRole('switch', { name: 'Выключить правило «мудак»' }));

      await waitFor(() => {
        const patch = calls.find((c) => c.init?.method === 'PATCH');
        expect(JSON.parse(String(patch?.init?.body))).toEqual({ enabled: false });
      });
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'shows Russian text, not a raw HTTP status, when toggling a rule fails',
    async () => {
      const { fn } = mockFetch({ patchReply: { status: 500, body: { error: 'update_failed' } } });
      vi.stubGlobal('fetch', fn);
      render(<ChatFlagsPage />);
      await screen.findByText('мудак');

      fireEvent.click(screen.getByRole('switch', { name: 'Выключить правило «мудак»' }));

      expect(await screen.findByText(/Сервер вернул ошибку \(код 500\)/)).toBeInTheDocument();
      expect(screen.queryByText(/HTTP 500/)).toBeNull();
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'maps a known API error code to Russian when saving a rule fails',
    async () => {
      const { fn } = mockFetch({
        patchReply: { status: 404, body: { error: 'rule_not_found' } },
      });
      vi.stubGlobal('fetch', fn);
      render(<ChatFlagsPage />);
      await screen.findByText('мудак');

      await openRowMenu('мудак');
      fireEvent.click(await screen.findByRole('menuitem', { name: 'Изменить' }));
      fireEvent.click(await screen.findByRole('button', { name: 'Сохранить' }));

      expect(await screen.findByText(/Правило не найдено/)).toBeInTheDocument();
      expect(screen.queryByText(/rule_not_found|HTTP 404/)).toBeNull();
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'keeps the rules of the newest read when an older retry answers last',
    async () => {
      const slowRetry = deferred<Response>();
      let reads = 0;
      vi.stubGlobal(
        'fetch',
        vi.fn(() => {
          reads += 1;
          if (reads === 1) return Promise.resolve(new Response(null, { status: 500 }));
          if (reads === 2) return slowRetry.promise;
          return Promise.resolve(
            new Response(JSON.stringify({ items: [RULE], can_mutate: true }), { status: 200 }),
          );
        }),
      );
      render(<ChatFlagsPage />);

      const retry = await screen.findByRole('button', { name: 'Повторить' });
      fireEvent.click(retry);
      fireEvent.click(retry);
      expect(await screen.findByText('мудак')).toBeInTheDocument();
      slowRetry.resolve(
        new Response(
          JSON.stringify({ items: [{ ...RULE, pattern: 'старое' }], can_mutate: true }),
          { status: 200 },
        ),
      );
      await act(async () => {});

      expect(screen.getByText('мудак')).toBeInTheDocument();
      expect(screen.queryByText('старое')).not.toBeInTheDocument();
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'does not report the failure of an older retry once a newer read succeeded',
    async () => {
      const slowRetry = deferred<Response>();
      let reads = 0;
      vi.stubGlobal(
        'fetch',
        vi.fn(() => {
          reads += 1;
          if (reads === 1) return Promise.resolve(new Response(null, { status: 500 }));
          if (reads === 2) return slowRetry.promise;
          return Promise.resolve(
            new Response(JSON.stringify({ items: [RULE], can_mutate: true }), { status: 200 }),
          );
        }),
      );
      render(<ChatFlagsPage />);

      const retry = await screen.findByRole('button', { name: 'Повторить' });
      fireEvent.click(retry);
      fireEvent.click(retry);
      await screen.findByText('мудак');
      slowRetry.resolve(new Response(null, { status: 500 }));
      await act(async () => {});

      expect(screen.queryByText('Не удалось выполнить запрос')).not.toBeInTheDocument();
      expect(screen.getByText('мудак')).toBeInTheDocument();
    },
    TEST_TIMEOUT_MS,
  );
});
