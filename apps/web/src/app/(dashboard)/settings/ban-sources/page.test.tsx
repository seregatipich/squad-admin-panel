// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { deferred } from '@/test-support';
import BanSourcesPage from './page';

const TEST_TIMEOUT_MS = 15_000;

const SOURCE = {
  id: 'src-1',
  name: 'Ру-Баны',
  url: 'https://example.com/bans.cfg',
  format: 'squad_bans_cfg',
  trust_level: 'trusted',
  on_match: 'kick',
  discord_url: null,
  enabled: true,
  poll_interval_minutes: 60,
  last_sync_at: null,
  last_sync_status: null,
  last_sync_error: null,
  imported_count: 0,
  record_count: 12,
  has_auth_header: false,
  parser_config: { list_path: 'data' } as Record<string, unknown>,
  created_at: '2026-07-20T10:00:00.000Z',
};

const PUBLICATION = {
  enabled: false,
  publish_scope: 'all_active' as const,
  updated_at: null,
};

function mockFetch(
  opts: {
    canManage?: boolean;
    discordUrl?: string | null;
    parserConfig?: Record<string, unknown>;
    /** Answers PUT and POST on `/ban-sources` with this status and JSON body. */
    mutationReply?: { status: number; body: unknown };
  } = {},
) {
  const canManage = opts.canManage ?? true;
  const calls: { url: string; init?: RequestInit }[] = [];
  const fn = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input.toString();
    calls.push({ url, init });
    if (url.includes('/api/v1/ban-sources/') && init?.method === 'DELETE') {
      return Promise.resolve(new Response(null, { status: 204 }));
    }
    if (opts.mutationReply && (init?.method === 'POST' || init?.method === 'PUT')) {
      return Promise.resolve(
        new Response(JSON.stringify(opts.mutationReply.body), {
          status: opts.mutationReply.status,
        }),
      );
    }
    if (url.includes('/api/v1/ban-sources/') && init?.method === 'PUT') {
      return Promise.resolve(new Response(JSON.stringify(SOURCE), { status: 200 }));
    }
    if (url.endsWith('/api/v1/ban-sources') && init?.method === 'POST') {
      return Promise.resolve(new Response(JSON.stringify(SOURCE), { status: 201 }));
    }
    if (url.endsWith('/api/v1/ban-sources')) {
      return Promise.resolve(
        new Response(
          JSON.stringify([
            {
              ...SOURCE,
              discord_url: opts.discordUrl ?? null,
              parser_config: opts.parserConfig ?? SOURCE.parser_config,
            },
          ]),
          { status: 200 },
        ),
      );
    }
    if (url.endsWith('/api/v1/me')) {
      return Promise.resolve(
        new Response(JSON.stringify({ permissions: [], can_manage_ban_sources: canManage }), {
          status: 200,
        }),
      );
    }
    if (url.endsWith('/api/v1/settings/banlist-publication')) {
      return Promise.resolve(new Response(JSON.stringify(PUBLICATION), { status: 200 }));
    }
    return Promise.reject(new Error(`unexpected fetch: ${url}`));
  });
  return { fn, calls };
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

/** Создание — в диалоге «Новый источник» (§2.G): открыть его перед заполнением формы. */
function openCreateForm() {
  fireEvent.click(screen.getByRole('button', { name: 'Новый источник' }));
}

describe('BanSourcesPage', () => {
  it(
    'renders the community Discord link only for http(s) URLs',
    async () => {
      vi.stubGlobal('fetch', mockFetch({ discordUrl: 'https://discord.gg/example' }).fn);
      const first = render(<BanSourcesPage />);
      expect(await screen.findByRole('link', { name: 'Discord сообщества' })).toHaveAttribute(
        'href',
        'https://discord.gg/example',
      );
      first.unmount();

      vi.stubGlobal('fetch', mockFetch({ discordUrl: 'data:text/html,x' }).fn);
      render(<BanSourcesPage />);
      await screen.findByText('Ру-Баны');
      expect(screen.queryByRole('link', { name: 'Discord сообщества' })).toBeNull();
    },
    TEST_TIMEOUT_MS,
  );

  it('is a valid React component', () => {
    expect(BanSourcesPage).toBeDefined();
    expect(typeof BanSourcesPage).toBe('function');
  });

  it(
    'renders the loaded source with its trust level and record count',
    async () => {
      const { fn } = mockFetch();
      vi.stubGlobal('fetch', fn);
      render(<BanSourcesPage />);
      expect(await screen.findByRole('heading', { name: 'Ру-Баны' })).toBeInTheDocument();
      expect(screen.getByText('Доверие: Доверенный')).toBeInTheDocument();
      expect(screen.getByText('12')).toBeInTheDocument();
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'deletes a source only after the exact name is retyped in the dialog',
    async () => {
      const { fn, calls } = mockFetch();
      vi.stubGlobal('fetch', fn);
      render(<BanSourcesPage />);
      await screen.findByRole('heading', { name: 'Ру-Баны' });

      fireEvent.click(screen.getByRole('button', { name: 'Удалить источник Ру-Баны' }));

      const dialog = await screen.findByRole('dialog', { name: 'Удалить источник банов' });
      const confirm = within(dialog).getByRole('button', { name: 'Удалить источник' });
      expect(confirm).toBeDisabled();

      fireEvent.change(within(dialog).getByLabelText('Повторите имя источника'), {
        target: { value: 'Ру-Баны' },
      });
      expect(confirm).toBeEnabled();
      expect(calls.some((c) => c.init?.method === 'DELETE')).toBe(false);

      fireEvent.click(confirm);
      await waitFor(() => {
        expect(calls.some((c) => c.init?.method === 'DELETE')).toBe(true);
      });
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'hides mutating controls without the ban-sources permission',
    async () => {
      const { fn } = mockFetch({ canManage: false });
      vi.stubGlobal('fetch', fn);
      render(<BanSourcesPage />);
      await screen.findByRole('heading', { name: 'Ру-Баны' });
      expect(screen.queryByRole('button', { name: 'Удалить источник Ру-Баны' })).toBeNull();
      expect(screen.queryByRole('button', { name: 'Синхронизировать' })).toBeNull();
      expect(screen.getByText('Только просмотр')).toBeInTheDocument();
    },
    TEST_TIMEOUT_MS,
  );

  // A failed GET (HTTP error or network rejection) must show an error banner, not leave `sources` null forever.
  it(
    'shows an error banner with retry on an HTTP error from /ban-sources',
    async () => {
      const fn = vi.fn((input: RequestInfo | URL) => {
        const url = typeof input === 'string' ? input : input.toString();
        if (url.endsWith('/api/v1/ban-sources')) {
          return Promise.resolve(new Response('{}', { status: 500 }));
        }
        if (url.endsWith('/api/v1/me')) {
          return Promise.resolve(
            new Response(JSON.stringify({ permissions: [], can_manage_ban_sources: true }), {
              status: 200,
            }),
          );
        }
        return Promise.reject(new Error(`unexpected fetch: ${url}`));
      });
      vi.stubGlobal('fetch', fn);
      render(<BanSourcesPage />);

      expect(await screen.findByText(/Не удалось загрузить источники/)).toBeInTheDocument();
      expect(screen.getAllByRole('button', { name: 'Повторить' }).length).toBeGreaterThan(0);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'shows an error banner on a network-level rejection, not just an HTTP error',
    async () => {
      const fn = vi.fn(() => Promise.reject(new Error('network down')));
      vi.stubGlobal('fetch', fn);
      render(<BanSourcesPage />);

      expect(await screen.findByText(/Не удалось загрузить источники/)).toBeInTheDocument();
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'lets the poll interval field stay empty while typing instead of snapping to 60',
    async () => {
      const { fn } = mockFetch();
      vi.stubGlobal('fetch', fn);
      render(<BanSourcesPage />);
      await screen.findByRole('heading', { name: 'Ру-Баны' });
      openCreateForm();

      const input = screen.getByLabelText('Интервал опроса (мин)') as HTMLInputElement;
      fireEvent.change(input, { target: { value: '' } });
      expect(input.value).toBe('');
      fireEvent.change(input, { target: { value: '30' } });
      expect(input.value).toBe('30');
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'clamps the poll interval to the 15-minute minimum on blur, and sends it on submit',
    async () => {
      const { fn, calls } = mockFetch();
      vi.stubGlobal('fetch', fn);
      render(<BanSourcesPage />);
      await screen.findByRole('heading', { name: 'Ру-Баны' });
      openCreateForm();

      const interval = screen.getByLabelText('Интервал опроса (мин)') as HTMLInputElement;
      fireEvent.change(interval, { target: { value: '5' } });
      fireEvent.blur(interval);
      expect(interval.value).toBe('15');

      fireEvent.change(screen.getByLabelText('Имя'), { target: { value: 'Новый источник' } });
      fireEvent.change(screen.getByLabelText('URL банлиста'), {
        target: { value: 'https://example.com/new.cfg' },
      });
      fireEvent.click(screen.getByRole('button', { name: 'Добавить источник' }));

      await waitFor(() => {
        const createCall = calls.find(
          (c) => c.url.endsWith('/api/v1/ban-sources') && c.init?.method === 'POST',
        );
        expect(createCall).toBeDefined();
        expect(JSON.parse(String(createCall?.init?.body))).toMatchObject({
          poll_interval_minutes: 15,
        });
      });
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'shows Russian text for kick_requires_trusted_source instead of the raw code',
    async () => {
      const { fn } = mockFetch({
        mutationReply: { status: 422, body: { error: 'kick_requires_trusted_source' } },
      });
      vi.stubGlobal('fetch', fn);
      render(<BanSourcesPage />);
      await screen.findByRole('heading', { name: 'Ру-Баны' });
      openCreateForm();

      fireEvent.change(screen.getByLabelText('Имя'), { target: { value: 'Новый источник' } });
      fireEvent.change(screen.getByLabelText('URL банлиста'), {
        target: { value: 'https://example.com/new.cfg' },
      });
      fireEvent.click(screen.getByRole('button', { name: 'Добавить источник' }));

      expect(
        await screen.findByText(/кик по совпадению доступен только доверенным/),
      ).toBeInTheDocument();
      expect(screen.queryByText(/kick_requires_trusted_source/)).toBeNull();
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'sends the desired state when toggling a source',
    async () => {
      const { fn, calls } = mockFetch();
      vi.stubGlobal('fetch', fn);
      render(<BanSourcesPage />);

      fireEvent.click(await screen.findByRole('switch', { name: 'Включить источник Ру-Баны' }));

      await waitFor(() => {
        const put = calls.find((c) => c.init?.method === 'PUT');
        expect(JSON.parse(String(put?.init?.body))).toEqual({ enabled: false });
      });
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'enables the mass-revoke override only after confirming the warning, keeping other parser keys',
    async () => {
      const { fn, calls } = mockFetch();
      vi.stubGlobal('fetch', fn);
      render(<BanSourcesPage />);

      const toggle = await screen.findByRole('switch', {
        name: 'Разрешить массовое снятие банов для источника Ру-Баны',
      });
      expect(toggle).toHaveAttribute('aria-checked', 'false');
      fireEvent.click(toggle);

      const dialog = await screen.findByRole('dialog', { name: 'Разрешить массовое снятие банов' });
      expect(within(dialog).getByText(/Защита от сбойного источника/)).toBeInTheDocument();
      expect(calls.some((c) => c.init?.method === 'PUT')).toBe(false);

      fireEvent.click(within(dialog).getByRole('button', { name: 'Разрешить' }));
      await waitFor(() => {
        const put = calls.find((c) => c.init?.method === 'PUT');
        expect(JSON.parse(String(put?.init?.body))).toEqual({
          parser_config: { list_path: 'data', allow_mass_revoke: true },
        });
      });
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'disables the mass-revoke override immediately, without a dialog',
    async () => {
      const { fn, calls } = mockFetch({
        parserConfig: { list_path: 'data', allow_mass_revoke: true },
      });
      vi.stubGlobal('fetch', fn);
      render(<BanSourcesPage />);

      const toggle = await screen.findByRole('switch', {
        name: 'Разрешить массовое снятие банов для источника Ру-Баны',
      });
      expect(toggle).toHaveAttribute('aria-checked', 'true');
      fireEvent.click(toggle);

      await waitFor(() => {
        const put = calls.find((c) => c.init?.method === 'PUT');
        expect(JSON.parse(String(put?.init?.body))).toEqual({
          parser_config: { list_path: 'data', allow_mass_revoke: false },
        });
      });
      expect(screen.queryByRole('dialog')).toBeNull();
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'reports a failed load in Russian without a raw HTTP status',
    async () => {
      vi.stubGlobal(
        'fetch',
        vi.fn(() => Promise.reject(new Error('network down'))),
      );
      render(<BanSourcesPage />);

      expect(
        (await screen.findAllByText(/Не удалось связаться с сервером/)).length,
      ).toBeGreaterThan(0);
      expect(screen.queryByText(/network down/)).toBeNull();
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'keeps the list of the newest read when an older retry answers last',
    async () => {
      const base = mockFetch().fn;
      const slowRetry = deferred<Response>();
      let reads = 0;
      vi.stubGlobal(
        'fetch',
        vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
          if (String(input) !== '/api/v1/ban-sources') return base(input, init);
          reads += 1;
          if (reads === 1) return Promise.resolve(new Response(null, { status: 500 }));
          if (reads === 2) return slowRetry.promise;
          return base(input, init);
        }),
      );
      render(<BanSourcesPage />);

      const banner = (await screen.findByText('Не удалось выполнить запрос')).closest('[role]');
      const retry = within(banner as HTMLElement).getByRole('button', { name: 'Повторить' });
      fireEvent.click(retry);
      fireEvent.click(retry);
      expect(await screen.findByText('Ру-Баны')).toBeInTheDocument();
      slowRetry.resolve(
        new Response(JSON.stringify([{ ...SOURCE, name: 'Старый список' }]), { status: 200 }),
      );
      await act(async () => {});

      expect(screen.getByText('Ру-Баны')).toBeInTheDocument();
      expect(screen.queryByText('Старый список')).not.toBeInTheDocument();
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'does not report the network failure of an older retry once a newer read succeeded',
    async () => {
      const base = mockFetch().fn;
      const slowRetry = deferred<Response>();
      let reads = 0;
      vi.stubGlobal(
        'fetch',
        vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
          if (String(input) !== '/api/v1/ban-sources') return base(input, init);
          reads += 1;
          if (reads === 1) return Promise.resolve(new Response(null, { status: 500 }));
          if (reads === 2) return slowRetry.promise;
          return base(input, init);
        }),
      );
      render(<BanSourcesPage />);

      const banner = (await screen.findByText('Не удалось выполнить запрос')).closest('[role]');
      const retry = within(banner as HTMLElement).getByRole('button', { name: 'Повторить' });
      fireEvent.click(retry);
      fireEvent.click(retry);
      await screen.findByText('Ру-Баны');
      slowRetry.reject(new Error('offline'));
      await act(async () => {});

      expect(screen.queryByText('Не удалось выполнить запрос')).not.toBeInTheDocument();
    },
    TEST_TIMEOUT_MS,
  );
});
