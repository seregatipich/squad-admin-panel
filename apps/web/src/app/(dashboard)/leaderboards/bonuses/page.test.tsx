// @vitest-environment happy-dom
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const push = vi.fn();

vi.mock('next/navigation', () => ({
  redirect: vi.fn(),
  useRouter: vi.fn(() => ({ push, replace: vi.fn(), refresh: vi.fn() })),
  usePathname: vi.fn(() => '/leaderboards/bonuses'),
  useSearchParams: vi.fn(() => new URLSearchParams()),
}));

import { useSearchParams } from 'next/navigation';
import BonusLeaderboardPage from './page';

const ROWS = [
  {
    rank: 1,
    player_id: 'p-rich',
    current_name: 'BonusRich',
    steam_id64: '76561198000000001',
    eos_id: 'eos-rich',
    value: 500,
    online_seconds: 9000,
  },
  {
    rank: 2,
    player_id: 'p-eos',
    current_name: 'BonusEosOnly',
    steam_id64: null,
    eos_id: 'eos-only',
    value: 300,
    online_seconds: 3600,
  },
];

function mockFetch(body: unknown) {
  vi.stubGlobal(
    'fetch',
    vi.fn(() => Promise.resolve(new Response(JSON.stringify(body), { status: 200 }))),
  );
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  push.mockReset();
});

async function renderPage() {
  await act(async () => {
    render(<BonusLeaderboardPage />);
  });
}

describe('BonusLeaderboardPage', () => {
  it('renders rows with rank, name, value and online', async () => {
    mockFetch({
      period: 'all',
      available: true,
      economy_enabled: true,
      total_rows: 2,
      rows: ROWS,
    });
    await renderPage();

    const rich = await screen.findByRole('link', { name: 'BonusRich' });
    expect(rich).toHaveAttribute('href', '/all-players/p-rich');
    expect(screen.getByRole('link', { name: 'BonusEosOnly' })).toBeInTheDocument();
    expect(screen.getByText('500')).toBeInTheDocument();
    expect(screen.getByText('300')).toBeInTheDocument();
    // 9000s → 2ч 30м; 3600s → 1ч 0м.
    expect(screen.getByText('2ч 30м')).toBeInTheDocument();
    expect(screen.getByText('1ч 0м')).toBeInTheDocument();
    expect(screen.getByText('#1')).toBeInTheDocument();
    expect(screen.getByText('Баланс')).toBeInTheDocument();
  });

  it('reaches the player card through a real link, not a row click handler', async () => {
    mockFetch({
      period: 'all',
      available: true,
      economy_enabled: true,
      total_rows: 2,
      rows: ROWS,
    });
    await renderPage();

    const link = await screen.findByRole('link', { name: 'BonusRich' });
    expect(link).toHaveAttribute('href', '/all-players/p-rich');

    // Обычная ячейка никуда не ведёт: переход принадлежит ссылке в строке,
    // а не обработчику клика на `<tr>`.
    const cell = screen.getByText('500');
    await act(async () => {
      cell.click();
    });
    expect(push).not.toHaveBeenCalled();
  });

  it('renders degrade state when available:false', async () => {
    mockFetch({
      period: 'all',
      available: false,
      economy_enabled: false,
      total_rows: 0,
      rows: [],
    });
    await renderPage();

    expect(
      await screen.findByText('Экономика отключена — лидерборд бонусов недоступен.'),
    ).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'BonusRich' })).not.toBeInTheDocument();
  });

  it('shows an empty state when nobody earned bonuses yet', async () => {
    mockFetch({
      period: 'all',
      available: true,
      economy_enabled: true,
      total_rows: 0,
      rows: [],
    });
    await renderPage();

    expect(await screen.findByText('Пока никто не заработал бонусов.')).toBeInTheDocument();
  });
  it('drops the previous period rows when the next period fails to load', async () => {
    const ok = { period: 'all', available: true, economy_enabled: true, total_rows: 2, rows: ROWS };
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValueOnce(new Response(JSON.stringify(ok), { status: 200 }))
        .mockResolvedValue(new Response('', { status: 500 })),
    );
    let view!: ReturnType<typeof render>;
    await act(async () => {
      view = render(<BonusLeaderboardPage />);
    });
    await screen.findByRole('link', { name: 'BonusRich' });

    vi.mocked(useSearchParams).mockReturnValue(new URLSearchParams('period=30d') as never);
    await act(async () => {
      view.rerender(<BonusLeaderboardPage />);
    });

    expect(await screen.findByText('Сервер вернул ошибку (код 500).')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'BonusRich' })).not.toBeInTheDocument();
    vi.mocked(useSearchParams).mockReturnValue(new URLSearchParams() as never);
  });

  it('explains a missing permission instead of showing a bare HTTP status', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify({ error: 'forbidden' }), { status: 403 })),
    );
    await renderPage();

    expect(
      await screen.findByText('Недостаточно прав для просмотра лидербордов.'),
    ).toBeInTheDocument();
    expect(screen.queryByText(/HTTP/)).not.toBeInTheDocument();
  });

  it('reports a malformed body as an error instead of an empty leaderboard', async () => {
    mockFetch({ error: 'boom' });
    await renderPage();

    expect(await screen.findByText('Не удалось загрузить лидерборд бонусов')).toBeInTheDocument();
    expect(screen.queryByText('Пока никто не заработал бонусов.')).not.toBeInTheDocument();
  });
});
