// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { LiveEvent } from '@/lib/live-bus';

const replace = vi.fn();
let currentSearchParams = new URLSearchParams();

vi.mock('next/navigation', () => ({
  useRouter: vi.fn(() => ({ replace })),
  usePathname: vi.fn(() => '/combat-log'),
  useSearchParams: vi.fn(() => currentSearchParams),
}));

type LiveHandler = (event: Extract<LiveEvent, { type: 'combat.event' }>) => void;
let liveHandlers: Partial<Record<string, LiveHandler>> = {};
let liveSubscriptionEnabled: Partial<Record<string, boolean>> = {};
vi.mock('@/lib/use-live-bus', () => ({
  useLiveSubscription: (type: string, handler: LiveHandler, enabled = true) => {
    liveHandlers[type] = handler;
    liveSubscriptionEnabled[type] = enabled;
  },
}));

import { CombatLog } from './CombatLog';
import type { CombatListResponse } from './helpers';

function combatEvent(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    type: 'combat.event' as const,
    ts: '2026-07-09T10:00:00.000Z',
    data: {
      server_id: '00000000-0000-0000-0000-000000000001',
      match_id: null,
      kind: 'combat_damage',
      attacker_player_id: 'attacker-1',
      victim_player_id: 'victim-1',
      weapon: 'BP_M4A1',
      damage: 30,
      is_teamkill: false,
      is_suicide: false,
      occurred_at: '2026-07-09T10:05:00.000Z',
      ...overrides,
    },
  } as Extract<LiveEvent, { type: 'combat.event' }>;
}

function historyRow(id: number) {
  return {
    id,
    eventType: 'death',
    serverId: 'srv-1',
    matchId: null,
    weapon: 'BP_AK74',
    damage: null,
    attackerKit: null,
    isTeamkill: false,
    occurredAt: '2026-09-25T10:00:00.000Z',
    attacker: null,
    victim: null,
  };
}

/** A first history page of 300 rows with more pages behind it. */
function mockFetchWithHistory() {
  return vi.fn((input: RequestInfo | URL) => {
    const url = typeof input === 'string' ? input : input.toString();
    if (url.startsWith('/api/v1/combat-events')) {
      const body: CombatListResponse = {
        rows: Array.from({ length: 300 }, (_, i) => historyRow(300 - i)),
        nextCursor: 'cursor-after-300',
        approxTotal: 1000,
      };
      return Promise.resolve(new Response(JSON.stringify(body), { status: 200 }));
    }
    if (url.startsWith('/api/v1/servers')) {
      return Promise.resolve(new Response(JSON.stringify({ items: [] }), { status: 200 }));
    }
    return Promise.resolve(new Response('{}', { status: 404 }));
  });
}

function mockFetch() {
  return vi.fn((input: RequestInfo | URL) => {
    const url = typeof input === 'string' ? input : input.toString();
    if (url.startsWith('/api/v1/combat-events')) {
      return Promise.resolve(
        new Response(JSON.stringify({ rows: [], nextCursor: null, approxTotal: 0 }), {
          status: 200,
        }),
      );
    }
    if (url.startsWith('/api/v1/servers')) {
      return Promise.resolve(new Response(JSON.stringify({ items: [] }), { status: 200 }));
    }
    return Promise.reject(new Error(`unexpected fetch: ${url}`));
  });
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  replace.mockClear();
  liveHandlers = {};
  liveSubscriptionEnabled = {};
  currentSearchParams = new URLSearchParams();
});

describe('CombatLog — live feed ignores non-matching events under a narrow facet (#528)', () => {
  it('drops a non-teamkill live event while the "Тимкиллы" facet is selected', async () => {
    currentSearchParams = new URLSearchParams({ facet: 'teamkills' });
    vi.stubGlobal('fetch', mockFetch());
    render(<CombatLog />);

    fireEvent.click(await screen.findByRole('checkbox', { name: 'Живая лента' }));

    act(() => {
      liveHandlers['combat.event']?.(combatEvent({ is_teamkill: false, weapon: 'NOT_A_TEAMKILL' }));
    });
    expect(screen.queryAllByText('NOT_A_TEAMKILL')).toHaveLength(0);

    act(() => {
      liveHandlers['combat.event']?.(combatEvent({ is_teamkill: true, weapon: 'IS_A_TEAMKILL' }));
    });
    expect((await screen.findAllByText('IS_A_TEAMKILL')).length).toBeGreaterThan(0);
  });
});

describe('CombatLog — damage sort is applied by the API (#532)', () => {
  it('requests sort=damage and re-queries with the flipped direction when the header is clicked', async () => {
    currentSearchParams = new URLSearchParams({ facet: 'damage' });
    const fetchSpy = vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith('/api/v1/combat-events')) {
        const body: CombatListResponse = {
          rows: [{ ...historyRow(1), eventType: 'damage', damage: '50' }],
          nextCursor: null,
          approxTotal: 1,
        };
        return Promise.resolve(new Response(JSON.stringify(body), { status: 200 }));
      }
      return Promise.resolve(new Response(JSON.stringify({ items: [] }), { status: 200 }));
    });
    vi.stubGlobal('fetch', fetchSpy);
    render(<CombatLog />);

    const header = (await screen.findAllByRole('button', { name: /Урон/ }))[0] as HTMLElement;
    const listUrls = () =>
      fetchSpy.mock.calls
        .map(([input]) => String(input))
        .filter((url) => url.startsWith('/api/v1/combat-events?'));
    expect(listUrls()[0]).toContain('sort=damage&dir=desc');

    fireEvent.click(header);
    await screen.findAllByRole('button', { name: /Урон/ });
    await vi.waitFor(() => expect(listUrls().at(-1)).toContain('sort=damage&dir=asc'));
  });
});

describe('CombatLog — PlayerAutocomplete blur only commits on an actual change (#530)', () => {
  it('does not clear a deep-linked attackerPlayerId when the "Кто" field is blurred without typing', async () => {
    currentSearchParams = new URLSearchParams({
      facet: 'teamkills',
      attackerPlayerId: '019dbac8-0000-0000-0000-000000000001',
    });
    vi.stubGlobal('fetch', mockFetch());
    render(<CombatLog />);

    const field = (await screen.findAllByLabelText('Кто'))[0]!;
    fireEvent.focus(field);
    fireEvent.blur(field);

    expect(replace).not.toHaveBeenCalled();
  });

  it('does commit (and clears the id) when the operator actually types a new name', async () => {
    currentSearchParams = new URLSearchParams({
      attackerPlayerId: '019dbac8-0000-0000-0000-000000000001',
    });
    vi.stubGlobal('fetch', mockFetch());
    render(<CombatLog />);

    const field = (await screen.findAllByLabelText('Кто'))[0]!;
    fireEvent.change(field, { target: { value: 'NewName' } });
    fireEvent.blur(field);

    expect(replace).toHaveBeenCalled();
    const lastUrl = String(replace.mock.calls.at(-1)?.[0]);
    expect(lastUrl).toContain('attacker=NewName');
    expect(lastUrl).not.toContain('attackerPlayerId');
  });
});

describe('CombatLog — COMBAT-529 live cap does not create a pagination gap', () => {
  it('keeps every loaded history row when a live event arrives after 300 rows are loaded', async () => {
    vi.stubGlobal('fetch', mockFetchWithHistory());
    render(<CombatLog />);

    // Wait for the 300-row history page to load.
    await screen.findByText(/1\s*000/);

    fireEvent.click(screen.getByLabelText('Живая лента'));

    act(() => {
      liveHandlers['combat.event']?.(
        combatEvent({
          server_id: 'srv-1',
          kind: 'combat_death',
          attacker_player_id: null,
          victim_player_id: null,
          weapon: 'BP_M4',
          damage: null,
          occurred_at: '2026-09-25T10:05:00.000Z',
        }),
      );
    });

    // All 300 history rows must still be present: the live-row cap must never
    // trim rows the loaded page's nextCursor still expects to find.
    const rows = screen.getAllByRole('row');
    // header row + 300 history rows + 1 live row
    expect(rows.length).toBe(302);
    // Renders and re-renders a 300-row table, so the default 5s is too tight under coverage load.
  }, 20_000);
});

function listResponse(
  rows: ReturnType<typeof historyRow>[],
  nextCursor: string | null,
  total: number | null = 5,
) {
  const body: CombatListResponse = { rows, nextCursor, approxTotal: total };
  return Promise.resolve(new Response(JSON.stringify(body), { status: 200 }));
}

function combatFetch(handle: (url: string) => Promise<Response> | null) {
  return vi.fn((input: RequestInfo | URL) => {
    const url = typeof input === 'string' ? input : input.toString();
    if (url.startsWith('/api/v1/combat-events')) {
      return handle(url) ?? listResponse([], null, 0);
    }
    return Promise.resolve(new Response(JSON.stringify({ items: [] }), { status: 200 }));
  });
}

function combatListCalls(fetchMock: ReturnType<typeof vi.fn>): string[] {
  return fetchMock.mock.calls
    .map(([input]) => String(input))
    .filter((url) => url.startsWith('/api/v1/combat-events?'));
}

describe('CombatLog — живая лента подписывается только по включению', () => {
  it('не подписывается на combat.event, пока «Живая лента» выключена', async () => {
    vi.stubGlobal('fetch', mockFetch());
    render(<CombatLog />);
    const toggle = await screen.findByRole('checkbox', { name: 'Живая лента' });
    expect(liveSubscriptionEnabled['combat.event']).toBe(false);

    fireEvent.click(toggle);
    expect(liveSubscriptionEnabled['combat.event']).toBe(true);
  });

  it('склеивает пачку живых строк: первая сразу, остальные одним добавлением', async () => {
    vi.stubGlobal('fetch', mockFetch());
    render(<CombatLog />);
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Живая лента' }));

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const send = (weapon: string) =>
        act(() => {
          liveHandlers['combat.event']?.(combatEvent({ weapon, kind: 'combat_death' }));
        });

      send('FIRST_BURST');
      expect(screen.queryAllByText('FIRST_BURST').length).toBeGreaterThan(0);

      send('SECOND_BURST');
      send('THIRD_BURST');
      expect(screen.queryAllByText('SECOND_BURST')).toHaveLength(0);
      expect(screen.queryAllByText('THIRD_BURST')).toHaveLength(0);

      await act(async () => {
        await vi.advanceTimersByTimeAsync(1100);
      });
      expect(screen.queryAllByText('SECOND_BURST').length).toBeGreaterThan(0);
      expect(screen.queryAllByText('THIRD_BURST').length).toBeGreaterThan(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('предупреждает, что фильтр по оружию отсекает живые строки', async () => {
    currentSearchParams = new URLSearchParams({ weapon: 'AK74' });
    vi.stubGlobal('fetch', mockFetch());
    render(<CombatLog />);
    await screen.findByRole('checkbox', { name: 'Живая лента' });
    expect(screen.queryByText('Живая лента не показывает новые события')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('checkbox', { name: 'Живая лента' }));
    expect(screen.getByText('Живая лента не показывает новые события')).toBeInTheDocument();
  });
});

describe('CombatLog — ошибки и пагинация', () => {
  it('показывает русское описание ошибки и не выдаёт её за пустой лог', async () => {
    vi.stubGlobal(
      'fetch',
      combatFetch(() => Promise.resolve(new Response(null, { status: 500 }))),
    );
    render(<CombatLog />);

    expect(await screen.findByText('Сервер вернул ошибку (код 500).')).toBeInTheDocument();
    expect(screen.queryByText('Боевых событий пока нет')).not.toBeInTheDocument();
    expect(screen.queryByText(/HTTP 500/)).not.toBeInTheDocument();
  });

  it('показывает «неизвестно», когда API не смог посчитать итог для фильтра', async () => {
    vi.stubGlobal(
      'fetch',
      combatFetch(() => listResponse([historyRow(1)], null, null)),
    );
    render(<CombatLog />);

    expect(await screen.findByText('Всего: неизвестно')).toBeInTheDocument();
  });

  it('сбрасывает курсор и занятость подгрузки при смене фильтра посреди загрузки', async () => {
    const fetchMock = combatFetch((url) => {
      if (url.includes('cursor=c1')) return new Promise<Response>(() => {});
      if (url.includes('cursor=c2')) return listResponse([historyRow(50)], null);
      if (!url.includes('excludeTeamkills=')) return listResponse([historyRow(20)], 'c2');
      return listResponse([historyRow(10)], 'c1');
    });
    vi.stubGlobal('fetch', fetchMock);
    const { rerender } = render(<CombatLog />);
    fireEvent.click(await screen.findByRole('button', { name: 'Показать ещё' }));
    await vi.waitFor(() =>
      expect(combatListCalls(fetchMock).some((u) => u.includes('cursor=c1'))).toBe(true),
    );

    currentSearchParams = new URLSearchParams({ facet: 'deaths' });
    rerender(<CombatLog />);
    await vi.waitFor(() =>
      expect(
        combatListCalls(fetchMock).some(
          (u) =>
            u.includes('type=death') && !u.includes('excludeTeamkills=') && !u.includes('cursor='),
        ),
      ).toBe(true),
    );
    const button = await screen.findByRole('button', { name: 'Показать ещё' });
    await vi.waitFor(() => expect(button).not.toHaveAttribute('aria-busy'));

    fireEvent.click(button);
    await vi.waitFor(() =>
      expect(combatListCalls(fetchMock).some((u) => u.includes('cursor=c2'))).toBe(true),
    );
  });

  it('не повторяет провалившуюся подгрузку сама, пока не нажата «Показать ещё»', async () => {
    let observerCallback: IntersectionObserverCallback | undefined;
    class CapturingIntersectionObserver {
      constructor(callback: IntersectionObserverCallback) {
        observerCallback = callback;
      }
      observe() {}
      disconnect() {}
      unobserve() {}
    }
    vi.stubGlobal('IntersectionObserver', CapturingIntersectionObserver);
    const fetchMock = combatFetch((url) =>
      url.includes('cursor=')
        ? Promise.resolve(new Response(null, { status: 500 }))
        : listResponse([historyRow(1)], 'c1'),
    );
    vi.stubGlobal('fetch', fetchMock);
    render(<CombatLog />);
    await vi.waitFor(() => expect(observerCallback).toBeDefined());
    const moreCalls = () => combatListCalls(fetchMock).filter((u) => u.includes('cursor=')).length;

    await act(async () => {
      observerCallback?.([{ isIntersecting: true } as IntersectionObserverEntry], {} as never);
    });
    await vi.waitFor(() => expect(moreCalls()).toBe(1));
    await screen.findByText('Сервер вернул ошибку (код 500).');

    await act(async () => {
      observerCallback?.([{ isIntersecting: true } as IntersectionObserverEntry], {} as never);
    });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(moreCalls()).toBe(1);

    fireEvent.click(screen.getByRole('button', { name: 'Показать ещё' }));
    await vi.waitFor(() => expect(moreCalls()).toBe(2));
  });
});
