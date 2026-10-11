// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({
  redirect: vi.fn(),
  useRouter: vi.fn(() => ({ push: vi.fn(), refresh: vi.fn() })),
  usePathname: vi.fn(() => '/settings/account'),
  useSearchParams: vi.fn(() => new URLSearchParams()),
}));
vi.mock('@/lib/use-live-bus', () => ({ useLiveSubscription: vi.fn() }));
// Оба блока статистики ходят в свои маршруты и покрыты собственными тестами;
// здесь проверяется только то, что страница отдаёт им нужного игрока.
// Идентификатор проверяется атрибутом, а не текстом: страница обязана нигде
// не печатать uuid игрока, и на этом стоит соседний тест.
vi.mock('@/components/DossierSection', () => ({
  DossierSection: ({
    playerId,
    title,
    serverFilter = true,
  }: {
    playerId: string;
    title?: string;
    serverFilter?: boolean;
  }) => (
    <div
      data-testid="dossier"
      data-player-id={playerId}
      data-title={title ?? 'Досье'}
      data-server-filter={String(serverFilter)}
    />
  ),
}));
vi.mock('@/components/RecentMatchesSection', () => ({
  RecentMatchesSection: ({ playerId }: { playerId: string }) => (
    <div data-testid="recent-matches" data-player-id={playerId} />
  ),
}));

import AccountPage from './page';

const ME = {
  player_id: 'player-1',
  steam_id64: '76561198000000001',
  canonical_name: 'Alpha',
  avatar_url: null,
  permissions: ['role:view', 'user:view'],
};

const NAMES = {
  canonical_name: 'Alpha',
  persona_name: 'AlphaOnSteam',
  history: [
    {
      name: 'Alpha',
      first_seen_at: '2026-06-01T00:00:00.000Z',
      last_seen_at: '2026-08-01T00:00:00.000Z',
    },
    {
      name: 'AlphaOld',
      first_seen_at: '2026-01-01T00:00:00.000Z',
      last_seen_at: '2026-06-01T00:00:00.000Z',
    },
  ],
};

const SESSIONS = [
  {
    id: 'sess-current',
    ip: '10.0.0.1',
    user_agent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)',
    last_activity_at: '2026-07-24T10:00:00.000Z',
    expires_at: '2126-07-24T10:00:00.000Z',
    current: true,
  },
  {
    id: 'sess-other',
    ip: null,
    user_agent: null,
    last_activity_at: '2026-07-23T10:00:00.000Z',
    expires_at: '2126-07-23T10:00:00.000Z',
    current: false,
  },
];

interface FetchOptions {
  meStatus?: number;
  sessionsStatus?: number;
  deleteStatus?: number;
}

function installFetch(options: FetchOptions = {}) {
  const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? 'GET').toUpperCase();
    if (method === 'DELETE') {
      return Promise.resolve(new Response('{}', { status: options.deleteStatus ?? 200 }));
    }
    if (url === '/api/v1/me') {
      const status = options.meStatus ?? 200;
      return Promise.resolve(new Response(status === 200 ? JSON.stringify(ME) : 'no', { status }));
    }
    if (url === '/api/v1/me/sessions') {
      const status = options.sessionsStatus ?? 200;
      return Promise.resolve(
        new Response(status === 200 ? JSON.stringify(SESSIONS) : 'no', { status }),
      );
    }
    if (url === '/api/v1/me/names') {
      return Promise.resolve(new Response(JSON.stringify(NAMES), { status: 200 }));
    }
    return Promise.resolve(new Response('{}', { status: 200 }));
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

async function renderPage(options: FetchOptions = {}) {
  const fetchMock = installFetch(options);
  await act(async () => {
    render(<AccountPage />);
  });
  return fetchMock;
}

function deleteCalls(fetchMock: ReturnType<typeof vi.fn>) {
  return fetchMock.mock.calls.filter(
    (call) => ((call[1] as RequestInit | undefined)?.method ?? 'GET') === 'DELETE',
  );
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('AccountPage', () => {
  it('shows the profile with the permission count declined in Russian', async () => {
    await renderPage();
    expect(await screen.findByText('76561198000000001')).toBeInTheDocument();
    expect(screen.getByText('Права')).toBeInTheDocument();
    expect(screen.getByText('2 ключа')).toBeInTheDocument();
    expect(screen.queryByText('Permissions')).not.toBeInTheDocument();
  });

  it('names the account in the header instead of in a profile row', async () => {
    await renderPage();
    expect(await screen.findByText('Alpha')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'ещё 1 ник' })).toBeInTheDocument();
    // Строки «Идентификатор игрока» и «Имя» убраны: внутренний UUID оператору
    // ничего не даёт, а имя переехало в шапку.
    expect(screen.queryByText('Идентификатор игрока')).not.toBeInTheDocument();
    expect(screen.queryByText('Имя')).not.toBeInTheDocument();
    expect(screen.queryByText('player-1')).not.toBeInTheDocument();
  });

  it('does not repeat the logout that already lives in the top navigation', async () => {
    await renderPage();
    await screen.findByText('10.0.0.1');
    expect(screen.queryByRole('button', { name: 'Выйти' })).not.toBeInTheDocument();
    expect(screen.queryByText('Выйти из панели')).not.toBeInTheDocument();
  });

  it('marks the current session and offers to end only the others', async () => {
    await renderPage();
    await screen.findByText('10.0.0.1');
    expect(screen.getByText('текущая')).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'Завершить' })).toHaveLength(1);
  });

  it('asks for confirmation before ending a single session', async () => {
    const fetchMock = await renderPage();
    await screen.findByText('10.0.0.1');

    fireEvent.click(screen.getByRole('button', { name: 'Завершить' }));

    const dialog = await screen.findByRole('dialog', { name: 'Завершить сессию' });
    expect(deleteCalls(fetchMock)).toHaveLength(0);

    await act(async () => {
      fireEvent.click(within(dialog).getByRole('button', { name: 'Завершить сессию' }));
    });

    const calls = deleteCalls(fetchMock);
    expect(calls).toHaveLength(1);
    expect(String(calls[0]![0])).toBe('/api/v1/me/sessions/sess-other');
    expect(await screen.findByText('Сессия завершена.')).toBeInTheDocument();
  });

  it('ends nothing when the confirmation is dismissed', async () => {
    const fetchMock = await renderPage();
    await screen.findByText('10.0.0.1');

    fireEvent.click(screen.getByRole('button', { name: 'Завершить' }));
    const dialog = await screen.findByRole('dialog', { name: 'Завершить сессию' });
    await act(async () => {
      fireEvent.click(within(dialog).getAllByRole('button', { name: 'Отмена' })[0]!);
    });

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(deleteCalls(fetchMock)).toHaveLength(0);
  });

  it('asks for confirmation before ending every session', async () => {
    const fetchMock = await renderPage();
    await screen.findByText('10.0.0.1');

    fireEvent.click(screen.getByRole('button', { name: 'Завершить все' }));
    const dialog = await screen.findByRole('dialog', { name: 'Завершить все сессии' });
    expect(deleteCalls(fetchMock)).toHaveLength(0);

    await act(async () => {
      fireEvent.click(within(dialog).getByRole('button', { name: 'Завершить все' }));
    });

    const calls = deleteCalls(fetchMock);
    expect(calls).toHaveLength(1);
    expect(String(calls[0]![0])).toBe('/api/v1/me/sessions');
  });

  it('reports a failed load and retries on demand', async () => {
    const fetchMock = await renderPage({ sessionsStatus: 503 });

    const banner = await screen.findByRole('alert');
    expect(banner).toHaveTextContent('Не удалось выполнить запрос');
    expect(banner).toHaveTextContent('Сервер вернул ошибку (код 503)');

    // Второй заход отвечает нормально — полоса ошибки должна уйти.
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url === '/api/v1/me') return Promise.resolve(new Response(JSON.stringify(ME)));
      if (url === '/api/v1/me/sessions')
        return Promise.resolve(new Response(JSON.stringify(SESSIONS)));
      if (url === '/api/v1/me/names') return Promise.resolve(new Response(JSON.stringify(NAMES)));
      return Promise.resolve(new Response('{}'));
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Повторить' }));
    });

    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
    expect(screen.getByText('10.0.0.1')).toBeInTheDocument();
  });

  it('показывает свою игровую статистику и последние матчи', async () => {
    await renderPage();

    const dossier = await screen.findByTestId('dossier');
    expect(dossier).toHaveAttribute('data-player-id', 'player-1');
    expect(dossier).toHaveAttribute('data-title', 'Игровая статистика');
    // Своя статистика считается по всем серверам сразу — выбирать нечего.
    expect(dossier).toHaveAttribute('data-server-filter', 'false');
    expect(screen.getByTestId('recent-matches')).toHaveAttribute('data-player-id', 'player-1');
  });

  it('ставит статистику выше профиля и не зажимает страницу в узкую колонку', async () => {
    installFetch();
    let container!: HTMLElement;
    await act(async () => {
      container = render(<AccountPage />).container;
    });

    const shell = container.firstElementChild;
    expect(shell).toHaveClass('max-w-[1600px]');
    expect(shell?.className).not.toContain('max-w-3xl');
    expect(shell?.className).not.toContain('mx-auto');

    const dossier = await screen.findByTestId('dossier');
    const profile = screen.getByText('Профиль');
    // SteamID64 и число ключей — справка, а не то, ради чего сюда заходят.
    expect(dossier.compareDocumentPosition(profile) & Node.DOCUMENT_POSITION_FOLLOWING).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
  });

  it('не рисует статистику, пока профиль не загружен', async () => {
    await renderPage({ meStatus: 503 });

    expect(screen.queryByTestId('dossier')).not.toBeInTheDocument();
    expect(screen.queryByTestId('recent-matches')).not.toBeInTheDocument();
  });

  it('loads the profile and names once, then polls only the session list (#426)', async () => {
    vi.useFakeTimers();
    try {
      const fetchMock = installFetch();
      render(<AccountPage />);
      // Initial mount: /me, /me/sessions and /me/names, once each.
      await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(3));
      act(() => {
        vi.advanceTimersByTime(30_000);
      });
      // The poll tick re-fetches only /me/sessions, not /me or /me/names.
      await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(4));
      const urls = fetchMock.mock.calls.map((call) => String(call[0]));
      expect(urls.filter((url) => url === '/api/v1/me')).toHaveLength(1);
      expect(urls.filter((url) => url === '/api/v1/me/names')).toHaveLength(1);
      expect(urls.filter((url) => url === '/api/v1/me/sessions')).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('skips the session poll tick while the tab is hidden (#426)', async () => {
    vi.useFakeTimers();
    const visibilitySpy = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    try {
      const fetchMock = installFetch();
      render(<AccountPage />);
      await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(3));
      act(() => {
        vi.advanceTimersByTime(30_000);
      });
      // No extra call: the tick observed a hidden tab and skipped itself.
      await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(3));
    } finally {
      visibilitySpy.mockRestore();
      vi.useRealTimers();
    }
  });

  it('does not resurrect a session that revokeOne just removed via a stale poll (#427)', async () => {
    vi.useFakeTimers();
    try {
      let sessionsCallCount = 0;
      let resolveStalePoll!: (response: Response) => void;
      const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = (init?.method ?? 'GET').toUpperCase();
        if (method === 'DELETE') return Promise.resolve(new Response('{}', { status: 200 }));
        if (url === '/api/v1/me') return Promise.resolve(new Response(JSON.stringify(ME)));
        if (url === '/api/v1/me/names') return Promise.resolve(new Response(JSON.stringify(NAMES)));
        if (url === '/api/v1/me/sessions') {
          sessionsCallCount += 1;
          // The first (mount) fetch resolves immediately; the second (the
          // 30s poll, triggered below) stays pending until the test
          // resolves it explicitly, *after* revokeOne has already landed —
          // reproducing a poll that started before the mutation.
          if (sessionsCallCount === 1) {
            return Promise.resolve(new Response(JSON.stringify(SESSIONS)));
          }
          return new Promise<Response>((resolve) => {
            resolveStalePoll = resolve;
          });
        }
        return Promise.resolve(new Response('{}'));
      });
      vi.stubGlobal('fetch', fetchMock);

      await act(async () => {
        render(<AccountPage />);
      });
      expect(screen.getByText('10.0.0.1')).toBeInTheDocument();

      // Fire the 30s poll: it starts a second /me/sessions request that we
      // hold pending via resolveStalePoll.
      await act(async () => {
        vi.advanceTimersByTime(30_000);
      });
      expect(sessionsCallCount).toBe(2);

      // Revoke sess-other through the UI while that poll is still in flight.
      fireEvent.click(screen.getByRole('button', { name: 'Завершить' }));
      const dialog = screen.getByRole('dialog', { name: 'Завершить сессию' });
      await act(async () => {
        fireEvent.click(within(dialog).getByRole('button', { name: 'Завершить сессию' }));
      });
      expect(screen.getByText('Сессия завершена.')).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Завершить' })).not.toBeInTheDocument();

      // The stale poll finally resolves with the pre-revoke list, which
      // still contains sess-other.
      await act(async () => {
        resolveStalePoll(new Response(JSON.stringify(SESSIONS)));
      });

      expect(screen.queryByRole('button', { name: 'Завершить' })).not.toBeInTheDocument();
      expect(screen.getByText('текущая')).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });
});
