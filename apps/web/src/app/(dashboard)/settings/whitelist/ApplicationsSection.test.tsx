// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { deferred } from '@/test-support';
import { ApplicationsSection } from './ApplicationsSection';

const TEST_TIMEOUT_MS = 15_000;

const SETTINGS = { enabled: true, default_days: 30 };
const ROLES = [
  { id: 'role-vip', name: 'VIP', is_system_role: false },
  { id: 'role-owner', name: 'Owner', is_system_role: true },
];

function pendingItem(over: Partial<Record<string, unknown>> = {}) {
  return {
    id: 'app-1',
    steam_id64: '76561198000000001',
    player_id: 'player-1',
    player_name: 'Rambo',
    contact: 'discord#1',
    body: 'пустите меня',
    requested_role_id: 'role-vip',
    requested_role_name: 'VIP',
    status: 'pending',
    reviewer_name: null,
    review_note: null,
    granted_role_name: null,
    granted_until: null,
    source: 'public',
    verified: false,
    created_at: '2026-07-20T10:00:00.000Z',
    decided_at: null,
    ...over,
  };
}

function mockFetch(
  opts: {
    items?: unknown[];
    patchStatus?: number;
    /** Total rows the API reports — may exceed `items.length` for a single page. */
    total?: number;
    /** Serves a different page's items keyed by the requested `page` param. */
    pages?: Record<string, unknown[]>;
    /** Number of leading list requests answered with a 500. */
    failListTimes?: number;
  } = {},
) {
  const items = opts.items ?? [pendingItem()];
  const total = opts.total ?? items.length;
  const patchStatus = opts.patchStatus ?? 200;
  const calls: { url: string; init?: RequestInit }[] = [];
  let listFailuresLeft = opts.failListTimes ?? 0;
  const fn = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input.toString();
    calls.push({ url, init });
    if (url.includes('/api/v1/whitelist/applications/settings')) {
      if (init?.method === 'PUT') {
        return Promise.resolve(new Response(String(init.body), { status: 200 }));
      }
      return Promise.resolve(new Response(JSON.stringify(SETTINGS), { status: 200 }));
    }
    if (url.includes('/api/v1/whitelist/applications/') && init?.method === 'PATCH') {
      const status = patchStatus === 200 ? 200 : patchStatus;
      const body =
        status === 200
          ? JSON.stringify({ id: 'app-1', status: 'approved' })
          : JSON.stringify({ error: 'boom' });
      return Promise.resolve(new Response(body, { status }));
    }
    if (url.includes('/api/v1/whitelist/applications')) {
      if (listFailuresLeft > 0) {
        listFailuresLeft -= 1;
        return Promise.resolve(new Response('{}', { status: 500 }));
      }
      const requestedPage = new URL(url, 'http://localhost').searchParams.get('page') ?? '1';
      const pageItems = opts.pages?.[requestedPage] ?? items;
      return Promise.resolve(
        new Response(
          JSON.stringify({ items: pageItems, total, page: Number(requestedPage), page_size: 20 }),
          { status: 200 },
        ),
      );
    }
    if (url.endsWith('/api/v1/roles')) {
      return Promise.resolve(new Response(JSON.stringify(ROLES), { status: 200 }));
    }
    return Promise.reject(new Error(`unexpected fetch: ${url}`));
  });
  return { fn, calls };
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('ApplicationsSection decisions (#217)', () => {
  function stubDecisions(patch: (id: string) => Promise<Response>) {
    const { fn } = mockFetch({
      items: [pendingItem({ id: 'app-1' }), pendingItem({ id: 'app-2', steam_id64: '2' })],
    });
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const target = /\/applications\/([^/?]+)$/.exec(url)?.[1];
        if (init?.method === 'PATCH' && target) return patch(target);
        return fn(input, init);
      }),
    );
  }

  it(
    'explains an already-decided application in Russian instead of a bare status code',
    async () => {
      stubDecisions(() =>
        Promise.resolve(
          new Response(JSON.stringify({ error: 'application_not_pending' }), { status: 409 }),
        ),
      );
      render(<ApplicationsSection canEdit={true} canManageRoles={true} />);
      await screen.findByText('76561198000000001');

      fireEvent.click(screen.getAllByRole('button', { name: /одобрить/i })[0] as HTMLElement);

      expect(await screen.findByText(/уже обработана/)).toBeInTheDocument();
      expect(screen.queryByText(/код 409/)).not.toBeInTheDocument();
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'keeps a row busy until its own request settles, even when another row finishes first',
    async () => {
      const releases: Record<string, (response: Response) => void> = {};
      stubDecisions(
        (id) =>
          new Promise<Response>((resolve) => {
            releases[id] = resolve;
          }),
      );
      render(<ApplicationsSection canEdit={true} canManageRoles={true} />);
      await screen.findByText('76561198000000001');

      const [firstApprove, secondApprove] = screen.getAllByRole('button', { name: /одобрить/i });
      fireEvent.click(firstApprove as HTMLElement);
      fireEvent.click(secondApprove as HTMLElement);
      await waitFor(() => expect(Object.keys(releases)).toHaveLength(2));
      releases['app-2']?.(new Response(JSON.stringify({ id: 'app-2' }), { status: 200 }));

      await waitFor(() => expect(screen.getByText(/заявка одобрена/i)).toBeInTheDocument());
      expect(screen.getAllByRole('button', { name: /одобрить/i })[0]).toBeDisabled();
    },
    TEST_TIMEOUT_MS,
  );
});

describe('ApplicationsSection', () => {
  it(
    'lists pending applications',
    async () => {
      const { fn } = mockFetch();
      vi.stubGlobal('fetch', fn);
      render(<ApplicationsSection canEdit={true} canManageRoles={true} />);
      expect(await screen.findByText('76561198000000001')).toBeInTheDocument();
      expect(screen.getByText(/пустите меня/)).toBeInTheDocument();
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'marks whether the applicant proved ownership of the SteamID64 (#52)',
    async () => {
      const { fn } = mockFetch({
        items: [
          pendingItem(),
          pendingItem({ id: 'app-2', steam_id64: '76561198000000002', verified: true }),
        ],
      });
      vi.stubGlobal('fetch', fn);
      render(<ApplicationsSection canEdit={true} canManageRoles={true} />);
      await screen.findByText('76561198000000002');
      expect(screen.getByText('SteamID не подтверждён')).toBeInTheDocument();
      expect(screen.getByText('SteamID подтверждён входом через Steam')).toBeInTheDocument();
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'renders the empty state when there are no applications',
    async () => {
      const { fn } = mockFetch({ items: [] });
      vi.stubGlobal('fetch', fn);
      render(<ApplicationsSection canEdit={true} canManageRoles={true} />);
      expect(await screen.findByText(/заявок нет/i)).toBeInTheDocument();
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'shows the true total, not just the current page size, and paginates beyond the first page (#722)',
    async () => {
      const firstPage = Array.from({ length: 20 }, (_, i) =>
        pendingItem({
          id: `app-${i + 1}`,
          steam_id64: `7656119800000${String(i + 1).padStart(4, '0')}`,
        }),
      );
      const secondPageItem = pendingItem({ id: 'app-21', steam_id64: '76561198000099999' });
      const { fn, calls } = mockFetch({
        items: firstPage,
        total: 21,
        pages: { '1': firstPage, '2': [secondPageItem] },
      });
      vi.stubGlobal('fetch', fn);
      render(<ApplicationsSection canEdit={true} canManageRoles={true} />);

      // The header count must reflect the API's `total`, not `items.length`
      // (which is capped at the page size).
      expect(await screen.findByText('21')).toBeInTheDocument();
      expect(screen.queryByText('76561198000099999')).not.toBeInTheDocument();

      fireEvent.click(screen.getByRole('button', { name: 'Вперёд' }));

      expect(await screen.findByText('76561198000099999')).toBeInTheDocument();
      const listCalls = calls.filter((c) => c.url.includes('/api/v1/whitelist/applications?'));
      expect(listCalls.at(-1)?.url).toContain('page=2');
      expect(listCalls.at(-1)?.url).toContain('page_size=20');
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'hides approve/reject controls without whitelist:edit',
    async () => {
      const { fn } = mockFetch();
      vi.stubGlobal('fetch', fn);
      render(<ApplicationsSection canEdit={false} canManageRoles={false} />);
      await screen.findByText('76561198000000001');
      expect(screen.queryByRole('button', { name: /одобрить/i })).toBeNull();
      expect(screen.queryByRole('button', { name: /отклонить/i })).toBeNull();
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'sends role + explicit expires_at when approving with a term preset',
    async () => {
      const { fn, calls } = mockFetch();
      vi.stubGlobal('fetch', fn);
      render(<ApplicationsSection canEdit={true} canManageRoles={true} />);
      await screen.findByText('76561198000000001');

      // pick the 90-day term, then approve
      const termSelect = screen.getByDisplayValue('По умолчанию');
      fireEvent.change(termSelect, { target: { value: '90' } });
      fireEvent.click(screen.getByRole('button', { name: /одобрить/i }));

      await waitFor(() => expect(screen.getByText(/заявка одобрена/i)).toBeInTheDocument());
      const patch = calls.find((c) => c.init?.method === 'PATCH');
      expect(patch).toBeTruthy();
      const payload = JSON.parse(String(patch?.init?.body)) as Record<string, unknown>;
      expect(payload.status).toBe('approved');
      expect(payload.role_id).toBe('role-vip'); // defaulted to requested role
      expect(typeof payload.expires_at).toBe('string');
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'sends status rejected with the review note when rejecting',
    async () => {
      const { fn, calls } = mockFetch();
      vi.stubGlobal('fetch', fn);
      render(<ApplicationsSection canEdit={true} canManageRoles={true} />);
      await screen.findByText('76561198000000001');

      fireEvent.change(screen.getByLabelText(/комментарий/i), {
        target: { value: 'нет мест' },
      });
      fireEvent.click(screen.getByRole('button', { name: /отклонить/i }));

      await waitFor(() => expect(screen.getByText(/заявка отклонена/i)).toBeInTheDocument());
      const patch = calls.find((c) => c.init?.method === 'PATCH');
      const payload = JSON.parse(String(patch?.init?.body)) as Record<string, unknown>;
      expect(payload.status).toBe('rejected');
      expect(payload.review_note).toBe('нет мест');
      expect(payload.role_id).toBeUndefined();
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'surfaces an API error when a decision fails',
    async () => {
      const { fn } = mockFetch({ patchStatus: 409 });
      vi.stubGlobal('fetch', fn);
      render(<ApplicationsSection canEdit={true} canManageRoles={true} />);
      await screen.findByText('76561198000000001');

      fireEvent.click(screen.getByRole('button', { name: /одобрить/i }));
      await waitFor(() =>
        expect(screen.getByText(/не удалось обработать заявку/i)).toBeInTheDocument(),
      );
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'hides the role picker and sends no role_id without user:manage_roles (#8)',
    async () => {
      const { fn, calls } = mockFetch();
      vi.stubGlobal('fetch', fn);
      render(<ApplicationsSection canEdit={true} canManageRoles={false} />);
      await screen.findByText('76561198000000001');
      expect(screen.queryByDisplayValue('VIP')).toBeNull();

      fireEvent.click(screen.getByRole('button', { name: /одобрить/i }));

      await waitFor(() => expect(screen.getByText(/заявка одобрена/i)).toBeInTheDocument());
      const patch = calls.find((c) => c.init?.method === 'PATCH');
      const payload = JSON.parse(String(patch?.init?.body)) as Record<string, unknown>;
      expect(payload.status).toBe('approved');
      expect(payload.role_id).toBeUndefined();
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'keeps unsaved portal settings and skips refetching them when the status tab changes',
    async () => {
      const { fn, calls } = mockFetch();
      vi.stubGlobal('fetch', fn);
      render(<ApplicationsSection canEdit={true} canManageRoles={true} />);
      await screen.findByText('76561198000000001');

      const days = screen.getByDisplayValue('30');
      fireEvent.change(days, { target: { value: '45' } });
      fireEvent.click(screen.getByRole('tab', { name: 'Одобренные' }));
      await waitFor(() =>
        expect(calls.some((c) => c.url.includes('/applications?status=approved'))).toBe(true),
      );

      expect(screen.getByDisplayValue('45')).toBeInTheDocument();
      const settingsGets = calls.filter(
        (c) => c.url.includes('/applications/settings') && c.init?.method !== 'PUT',
      );
      expect(settingsGets).toHaveLength(1);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'shows Russian text, not the raw API code, when a decision fails',
    async () => {
      const { fn } = mockFetch({ patchStatus: 500 });
      vi.stubGlobal('fetch', fn);
      render(<ApplicationsSection canEdit={true} canManageRoles={true} />);
      await screen.findByText('76561198000000001');

      fireEvent.click(screen.getByRole('button', { name: /одобрить/i }));

      expect(await screen.findByText(/Сервер вернул ошибку \(код 500\)/)).toBeInTheDocument();
      expect(screen.queryByText(/boom/)).not.toBeInTheDocument();
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'labels the blank role option «по заявке» and sends no role_id for it',
    async () => {
      const { fn, calls } = mockFetch();
      vi.stubGlobal('fetch', fn);
      render(<ApplicationsSection canEdit={true} canManageRoles={true} />);
      await screen.findByText('76561198000000001');

      expect(screen.queryByRole('option', { name: '— роль whitelist —' })).toBeNull();
      fireEvent.change(screen.getByDisplayValue('VIP'), { target: { value: '' } });
      expect(screen.getByDisplayValue(/по заявке/)).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: /одобрить/i }));

      await waitFor(() => expect(screen.getByText(/заявка одобрена/i)).toBeInTheDocument());
      const patch = calls.find((c) => c.init?.method === 'PATCH');
      const payload = JSON.parse(String(patch?.init?.body)) as Record<string, unknown>;
      expect(payload.role_id).toBeUndefined();
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'shows «бессрочно» for a permanently approved application',
    async () => {
      const { fn } = mockFetch({
        items: [pendingItem({ status: 'approved', granted_role_name: 'VIP', granted_until: null })],
      });
      vi.stubGlobal('fetch', fn);
      render(<ApplicationsSection canEdit={true} canManageRoles={true} />);

      expect(await screen.findByText(/Одобрено \(VIP\), бессрочно/)).toBeInTheDocument();
      expect(screen.queryByText(/до —/)).toBeNull();
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'rejects a fractional default term instead of truncating it',
    async () => {
      const { fn, calls } = mockFetch();
      vi.stubGlobal('fetch', fn);
      render(<ApplicationsSection canEdit={true} canManageRoles={true} />);
      await screen.findByText('76561198000000001');

      fireEvent.change(screen.getByDisplayValue('30'), { target: { value: '1.9' } });
      fireEvent.click(screen.getByRole('button', { name: 'Сохранить настройки портала' }));

      expect(await screen.findByText(/положительным числом дней/)).toBeInTheDocument();
      expect(calls.some((c) => c.init?.method === 'PUT')).toBe(false);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'retries only the failed list request and keeps the typed portal term',
    async () => {
      const { fn, calls } = mockFetch({ failListTimes: 1 });
      vi.stubGlobal('fetch', fn);
      render(<ApplicationsSection canEdit={true} canManageRoles={true} />);
      await screen.findByText(/не удалось загрузить заявки/i);

      fireEvent.change(screen.getByDisplayValue('30'), { target: { value: '45' } });
      fireEvent.click(screen.getByRole('button', { name: 'Повторить' }));

      expect(await screen.findByText('76561198000000001')).toBeInTheDocument();
      expect(screen.getByDisplayValue('45')).toBeInTheDocument();
      const settingsGets = calls.filter(
        (c) => c.url.includes('/applications/settings') && c.init?.method !== 'PUT',
      );
      expect(settingsGets).toHaveLength(1);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'keeps the portal settings of the newest read when an older retry answers last',
    async () => {
      const { fn } = mockFetch();
      const slowRetry = deferred<Response>();
      let settingsReads = 0;
      let listReads = 0;
      vi.stubGlobal(
        'fetch',
        vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
          const url = String(input);
          if (url.endsWith('/applications/settings') && init?.method !== 'PUT') {
            settingsReads += 1;
            if (settingsReads === 1) return Promise.resolve(new Response(null, { status: 500 }));
            if (settingsReads === 2) return slowRetry.promise;
          } else if (url.includes('/applications?')) {
            listReads += 1;
            if (listReads === 2) return Promise.resolve(new Response(null, { status: 500 }));
          }
          return fn(input, init);
        }),
      );
      render(<ApplicationsSection canEdit={true} canManageRoles={true} />);

      // The first retry leaves its settings read pending while its list read fails, which
      // brings the banner back; the second retry starts a newer settings read.
      fireEvent.click(await screen.findByRole('button', { name: 'Повторить' }));
      fireEvent.click(await screen.findByRole('button', { name: 'Повторить' }));
      const save = screen.getByRole('button', { name: 'Сохранить настройки портала' });
      await waitFor(() => expect(save).toBeDisabled());
      slowRetry.resolve(
        new Response(JSON.stringify({ enabled: false, default_days: null }), { status: 200 }),
      );
      await act(async () => {});

      expect(save).toBeDisabled();
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'does not report the failure of an older settings retry once a newer read succeeded',
    async () => {
      const { fn } = mockFetch();
      const slowRetry = deferred<Response>();
      let settingsReads = 0;
      let listReads = 0;
      vi.stubGlobal(
        'fetch',
        vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
          const url = String(input);
          if (url.endsWith('/applications/settings') && init?.method !== 'PUT') {
            settingsReads += 1;
            if (settingsReads === 1) return Promise.resolve(new Response(null, { status: 500 }));
            if (settingsReads === 2) return slowRetry.promise;
          } else if (url.includes('/applications?')) {
            listReads += 1;
            if (listReads === 2) return Promise.resolve(new Response(null, { status: 500 }));
          }
          return fn(input, init);
        }),
      );
      render(<ApplicationsSection canEdit={true} canManageRoles={true} />);

      // The first retry leaves its settings read pending while its list read fails, which
      // brings the banner back; the second retry starts a newer settings read.
      fireEvent.click(await screen.findByRole('button', { name: 'Повторить' }));
      fireEvent.click(await screen.findByRole('button', { name: 'Повторить' }));
      const save = screen.getByRole('button', { name: 'Сохранить настройки портала' });
      await waitFor(() => expect(save).toBeDisabled());
      slowRetry.resolve(new Response(null, { status: 500 }));
      await act(async () => {});

      expect(screen.queryByText(/Не удалось загрузить заявки/)).toBeNull();
    },
    TEST_TIMEOUT_MS,
  );
});
