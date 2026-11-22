// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const mockUsePathname = vi.fn(() => '/servers/a1');
const mockUseSearchParams = vi.fn(() => new URLSearchParams());
vi.mock('next/navigation', () => ({
  usePathname: () => mockUsePathname(),
  useSearchParams: () => mockUseSearchParams(),
}));
type LiveHandler = (event: { type: string; ts: string; data: Record<string, unknown> }) => void;
const liveHandlers = new Map<string, LiveHandler>();
vi.mock('@/lib/use-live-bus', () => ({
  useLiveSubscription: vi.fn((type: string, handler: LiveHandler) => {
    liveHandlers.set(type, handler);
  }),
}));

function emit(type: string, data: Record<string, unknown>) {
  act(() => {
    liveHandlers.get(type)?.({ type, ts: new Date().toISOString(), data });
  });
}

const fetchMock = vi.fn();
vi.stubGlobal('fetch', fetchMock);

import { ServerBar } from './ServerBar';

const SERVERS = [
  { id: 'a1', display_name: 'Main #1', status: 'running', player_count: 78 },
  { id: 'b2', display_name: 'Seed #2', status: 'stopped', player_count: null },
];

function respondWith(items: unknown[]) {
  fetchMock.mockResolvedValue(new Response(JSON.stringify({ items }), { status: 200 }));
}

/**
 * Fakes only the timers, so the bar's 500 ms refresh debounce is driven by hand
 * while the mocked fetches and React keep running on real microtasks.
 */
function fakeTimers() {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
}

function advance(ms: number) {
  return act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

function renderBar() {
  return render(<ServerBar />);
}

async function openSwitcher() {
  // Base UI opens this menu on mousedown, and happy-dom gives the anchor no
  // box, so the popup stays out of the default accessibility tree.
  const trigger = await screen.findByRole('button', { name: /^Переключатель серверов/ });
  fireEvent.mouseDown(trigger);
  await screen.findByRole('menu', { hidden: true });
  return trigger;
}

function menuItem(name: string | RegExp) {
  return screen.getByRole('menuitem', { name, hidden: true });
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  mockUsePathname.mockReturnValue('/servers/a1');
  mockUseSearchParams.mockReturnValue(new URLSearchParams());
  fetchMock.mockReset();
  liveHandlers.clear();
});

describe('ServerBar', () => {
  it('lists every server in the switcher, linking to its page', async () => {
    respondWith(SERVERS);
    renderBar();
    await openSwitcher();

    const chip = menuItem(/Main #1/);
    expect(chip).toHaveAttribute('href', '/servers/a1');
    expect(chip).not.toHaveTextContent('78');
    expect(menuItem(/Seed #2/)).toHaveAttribute('href', '/servers/b2');
  });

  it('does not put the player count on the switcher trigger or menu', async () => {
    respondWith(SERVERS);
    renderBar();

    const trigger = await screen.findByRole('button', { name: /^Переключатель серверов/ });
    expect(trigger).toHaveTextContent('Main #1');
    expect(trigger).not.toHaveTextContent('78');
    // Полное имя доступно и при обрезке на телефоне.
    expect(trigger).toHaveAccessibleName('Переключатель серверов: Main #1');
    expect(trigger).toHaveAttribute('title', 'Main #1');
    await openSwitcher();
    expect(menuItem(/Main #1/)).not.toHaveTextContent('78');
  });

  it('marks the server whose page is open as the current one', async () => {
    mockUsePathname.mockReturnValue('/servers/b2/monitoring');
    respondWith(SERVERS);
    renderBar();

    expect(
      await screen.findByRole('button', { name: /^Переключатель серверов/ }),
    ).toHaveTextContent('Seed #2');
    await openSwitcher();
    expect(menuItem(/Seed #2/)).toHaveAttribute('aria-current', 'page');
    expect(menuItem(/Main #1/)).not.toHaveAttribute('aria-current');
  });

  it('offers the create-server link in the menu', async () => {
    respondWith(SERVERS);
    renderBar();
    await openSwitcher();
    expect(menuItem('Добавить сервер')).toHaveAttribute('href', '/servers/new');
  });

  it('renders nothing at all on a page where no server is the subject', () => {
    mockUsePathname.mockReturnValue('/settings/account');
    respondWith(SERVERS);
    const { container } = renderBar();
    expect(container).toBeEmptyDOMElement();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('renders nothing on statistics until one server is chosen', () => {
    mockUsePathname.mockReturnValue('/statistics');
    respondWith(SERVERS);
    const { container } = renderBar();
    expect(container).toBeEmptyDOMElement();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('keeps the switcher on statistics and only changes the server', async () => {
    mockUsePathname.mockReturnValue('/statistics');
    mockUseSearchParams.mockReturnValue(new URLSearchParams('server=a1&days=7'));
    respondWith(SERVERS);
    renderBar();

    expect(
      await screen.findByRole('button', { name: /^Переключатель серверов/ }),
    ).toHaveTextContent('Main #1');
    await openSwitcher();
    expect(menuItem(/Main #1/)).toHaveAttribute('href', '/statistics?server=a1&days=7');
    expect(menuItem(/Seed #2/)).toHaveAttribute('href', '/statistics?server=b2&days=7');
  });

  it('renders nothing on the fleet dashboard', () => {
    mockUsePathname.mockReturnValue('/dashboard');
    respondWith(SERVERS);
    const { container } = renderBar();
    expect(container).toBeEmptyDOMElement();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('renders nothing while the panel has no servers', async () => {
    respondWith([]);
    const { container } = renderBar();
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(container).toBeEmptyDOMElement();
  });

  it('stays silent when the servers request fails', async () => {
    fetchMock.mockResolvedValue(new Response('nope', { status: 500 }));
    const { container } = renderBar();
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(container).toBeEmptyDOMElement();
  });

  it('не добавляет вторую полосу к высоте хромы: переключатель живёт в шапке', async () => {
    respondWith(SERVERS);
    renderBar();
    await screen.findByRole('button', { name: /^Переключатель серверов/ });

    // Шапка одна, её высота — `--nav-h`. Отдельная переменная под перенос
    // переключателя больше не нужна, иначе липкие шапки таблиц уезжают вниз.
    expect(document.documentElement.style.getPropertyValue('--chrome-h')).toBe('');
  });

  it('ignores rcon.status without refetching the server list', async () => {
    respondWith(SERVERS);
    renderBar();
    await screen.findByRole('button', { name: /^Переключатель серверов/ });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    fakeTimers();

    emit('rcon.status', { server_id: 'a1', state: 'connected', player_count: 91 });

    await advance(700);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('ignores live events on pages where the bar is hidden', async () => {
    mockUsePathname.mockReturnValue('/settings/account');
    respondWith(SERVERS);
    fakeTimers();
    renderBar();

    emit('server.status', { server_id: 'a1', status: 'stopped', source: 'reconciler' });
    emit('rcon.status', { server_id: 'a1', state: 'connected', player_count: 5 });

    await advance(700);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('coalesces a burst of status events into one refetch', async () => {
    respondWith(SERVERS);
    renderBar();
    await screen.findByRole('button', { name: /^Переключатель серверов/ });
    fakeTimers();

    for (let i = 0; i < 5; i += 1) {
      emit('server.status', { server_id: 'a1', status: 'running', source: 'reconciler' });
    }

    await advance(1000);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await advance(700);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('keeps the switcher when a later refresh fails', async () => {
    respondWith(SERVERS);
    renderBar();
    await openSwitcher();
    expect(menuItem(/Main #1/)).toBeInTheDocument();
    fakeTimers();

    fetchMock.mockResolvedValue(new Response('nope', { status: 500 }));
    emit('server.status', { server_id: 'a1', status: 'running', source: 'reconciler' });
    await advance(1000);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await advance(50);

    expect(menuItem(/Main #1/)).toBeInTheDocument();
  });

  it('never lets an older response overwrite a newer one', async () => {
    respondWith(SERVERS);
    renderBar();
    await openSwitcher();
    expect(menuItem(/Seed #2/)).toBeInTheDocument();
    fakeTimers();

    const pending: Array<(items: unknown[]) => void> = [];
    fetchMock.mockImplementation(
      () =>
        new Promise<Response>((resolve) => {
          pending.push((items) =>
            resolve(new Response(JSON.stringify({ items }), { status: 200 })),
          );
        }),
    );
    emit('server.deleted', { server_id: 'b2', deleted_at: '', by: null });
    await advance(1000);
    expect(pending).toHaveLength(1);
    emit('server.status', { server_id: 'a1', status: 'stopped', source: 'reconciler' });
    await advance(1000);
    expect(pending).toHaveLength(2);

    const newest = [{ id: 'a1', display_name: 'Main #1', status: 'stopped', player_count: 0 }];
    await act(async () => {
      pending[1]?.(newest);
      await vi.advanceTimersByTimeAsync(20);
      pending[0]?.(SERVERS);
      await vi.advanceTimersByTimeAsync(20);
    });

    expect(screen.queryByRole('menuitem', { name: /Seed #2/, hidden: true })).toBeNull();
    expect(menuItem(/Main #1/)).toBeInTheDocument();
  });
});
