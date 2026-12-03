// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const mockUsePathname = vi.fn(() => '/servers/a1');
const mockUseSearchParams = vi.fn(() => new URLSearchParams());
vi.mock('next/navigation', () => ({
  usePathname: () => mockUsePathname(),
  useSearchParams: () => mockUseSearchParams(),
}));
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
 * Fakes only the timers, so the bar's 5 s poll is driven by hand
 * while the mocked fetches and React keep running on real microtasks.
 */
function fakeTimers() {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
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

  it('re-reads the list every 5 s while the tab is visible', async () => {
    fakeTimers();
    respondWith(SERVERS);
    renderBar();
    await screen.findByRole('button', { name: /^Переключатель серверов/ });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    await advance(5000);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await advance(5000);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('does not poll in a hidden tab', async () => {
    fakeTimers();
    respondWith(SERVERS);
    renderBar();
    await screen.findByRole('button', { name: /^Переключатель серверов/ });
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
    try {
      await advance(15000);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    } finally {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
    }
  });

  it('neither fetches nor polls on pages where the bar is hidden', async () => {
    mockUsePathname.mockReturnValue('/settings/account');
    fakeTimers();
    respondWith(SERVERS);
    renderBar();

    await advance(15000);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('keeps the switcher when a later poll fails', async () => {
    fakeTimers();
    respondWith(SERVERS);
    renderBar();
    await openSwitcher();
    expect(menuItem(/Main #1/)).toBeInTheDocument();

    fetchMock.mockResolvedValue(new Response('nope', { status: 500 }));
    await advance(5000);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await advance(50);

    expect(menuItem(/Main #1/)).toBeInTheDocument();
  });

  it('does not start a new request while the previous one is unfinished', async () => {
    fakeTimers();
    respondWith(SERVERS);
    renderBar();
    await openSwitcher();

    fetchMock.mockImplementation(() => new Promise<Response>(() => {}));
    await advance(5000);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await advance(15000);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('shows the fresh list after a poll', async () => {
    fakeTimers();
    respondWith(SERVERS);
    renderBar();
    await openSwitcher();
    expect(menuItem(/Seed #2/)).toBeInTheDocument();

    respondWith([{ id: 'a1', display_name: 'Main #1', status: 'stopped', player_count: 0 }]);
    await advance(5000);
    await advance(50);

    expect(screen.queryByRole('menuitem', { name: /Seed #2/, hidden: true })).toBeNull();
    expect(menuItem(/Main #1/)).toBeInTheDocument();
  });
});
