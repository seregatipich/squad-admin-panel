// @vitest-environment happy-dom
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { Suspense } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const pathnameMock = vi.fn(() => '/servers/srv-1');
vi.mock('next/navigation', () => ({
  usePathname: () => pathnameMock(),
}));

import ServerSectionLayout from './ServerSectionLayout';

const SERVER_ID = 'srv-1';

function stubServerFetch(displayName = 'Squad EU #1', runtime = 'container') {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () =>
      Promise.resolve(
        new Response(JSON.stringify({ server: { display_name: displayName, runtime } }), {
          status: 200,
        }),
      ),
    ),
  );
}

async function renderLayout() {
  let result!: ReturnType<typeof render>;
  await act(async () => {
    result = render(
      <Suspense fallback={null}>
        <ServerSectionLayout params={Promise.resolve({ id: SERVER_ID })}>
          <p>содержимое подраздела</p>
        </ServerSectionLayout>
      </Suspense>,
    );
  });
  return result;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  pathnameMock.mockReturnValue(`/servers/${SERVER_ID}`);
});

describe('ServerSectionLayout', () => {
  it('holds the section width itself, so the header and the page share one left edge', async () => {
    pathnameMock.mockReturnValue(`/servers/${SERVER_ID}/settings`);
    stubServerFetch();
    const { container } = await renderLayout();

    const shell = container.firstElementChild;
    expect(shell).toHaveClass('max-w-6xl');
    expect(shell).toHaveClass('mx-auto');
    expect(shell).toContainElement(screen.getByRole('heading', { level: 1 }));
    expect(shell).toContainElement(screen.getByText('содержимое подраздела'));
    expect(shell).toContainElement(screen.getByRole('navigation', { name: 'Разделы сервера' }));
  });

  it('widens the overview to the full grid so the live roster can spread', async () => {
    stubServerFetch();
    const { container } = await renderLayout();

    const shell = container.firstElementChild;
    expect(shell).toHaveClass('max-w-[1600px]');
    expect(shell).not.toHaveClass('mx-auto');
  });

  it('renders the server name as the section heading', async () => {
    stubServerFetch();
    await renderLayout();

    await waitFor(() =>
      expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Squad EU #1'),
    );
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    expect(screen.queryByText(SERVER_ID)).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Все серверы' })).not.toBeInTheDocument();
  });

  it('keeps a placeholder heading and still renders the subsection when the name cannot be loaded', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Promise.resolve(new Response('nope', { status: 500 }))),
    );
    await renderLayout();

    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Сервер');
    expect(screen.getByText('содержимое подраздела')).toBeInTheDocument();
  });

  it('links to every subsection, including the combat log', async () => {
    stubServerFetch();
    await renderLayout();
    await screen.findByRole('link', { name: 'Конфиги' });

    const nav = screen.getByRole('navigation', { name: 'Разделы сервера' });
    const links = Array.from(nav.querySelectorAll('a'));
    expect(links.map((link) => link.textContent)).toEqual([
      'Обзор',
      'Конфиги',
      'Планировщик',
      'События',
      'Боевой лог',
      'Мониторинг',
      'Настройки',
    ]);
    expect(screen.getByRole('link', { name: 'Боевой лог' })).toHaveAttribute(
      'href',
      `/servers/${SERVER_ID}/combat-log`,
    );
  });

  it('marks the open subsection with aria-current, and only it', async () => {
    pathnameMock.mockReturnValue(`/servers/${SERVER_ID}/schedule`);
    stubServerFetch();
    await renderLayout();

    expect(screen.getByRole('link', { name: 'Планировщик' })).toHaveAttribute(
      'aria-current',
      'page',
    );
    expect(screen.getByRole('link', { name: 'Конфиги' })).not.toHaveAttribute('aria-current');
    expect(screen.getByRole('link', { name: 'Обзор' })).not.toHaveAttribute('aria-current');
  });

  it('marks the overview tab on the section root', async () => {
    stubServerFetch();
    await renderLayout();

    expect(screen.getByRole('link', { name: 'Обзор' })).toHaveAttribute('aria-current', 'page');
  });
});

describe('ServerSectionLayout — внешний сервер', () => {
  it('прячет контейнерный подраздел, оставляет конфиги и помечает сервер бейджем', async () => {
    // У внешнего сервера нет контейнера — API отвечает на мониторинг 409, поэтому этой вкладки
    // нет. Конфиги есть: копия с игрового хоста, только для чтения (#212).
    stubServerFetch('RAAS/AAS #1', 'external');
    await renderLayout();
    await waitFor(() => expect(screen.getByText('внешний')).toBeInTheDocument());

    const nav = screen.getByRole('navigation', { name: 'Разделы сервера' });
    const labels = Array.from(nav.querySelectorAll('a')).map((a) => a.textContent);
    expect(labels).toEqual([
      'Обзор',
      'Конфиги',
      'Планировщик',
      'События',
      'Боевой лог',
      'Настройки',
    ]);
  });

  it('у контейнерного сервера показывает все подразделы и не вешает бейдж', async () => {
    stubServerFetch('Squad EU #1', 'container');
    await renderLayout();
    await waitFor(() =>
      expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Squad EU #1'),
    );
    const nav = screen.getByRole('navigation', { name: 'Разделы сервера' });
    const labels = Array.from(nav.querySelectorAll('a')).map((a) => a.textContent);
    expect(labels).toContain('Конфиги');
    expect(labels).toContain('Мониторинг');
    expect(screen.queryByText('внешний')).not.toBeInTheDocument();
  });

  it('не показывает контейнерные вкладки, пока тип сервера неизвестен', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Promise.resolve(new Response('nope', { status: 500 }))),
    );
    await renderLayout();

    const nav = screen.getByRole('navigation', { name: 'Разделы сервера' });
    const labels = Array.from(nav.querySelectorAll('a')).map((a) => a.textContent);
    expect(labels).not.toContain('Мониторинг');
    expect(labels).toContain('Конфиги');
    expect(labels).toContain('Обзор');
  });
});
