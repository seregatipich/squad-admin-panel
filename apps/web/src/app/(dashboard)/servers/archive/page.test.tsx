// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({
  redirect: vi.fn(),
  useRouter: vi.fn(() => ({ push: vi.fn(), refresh: vi.fn() })),
  usePathname: vi.fn(() => '/servers/archive'),
  useSearchParams: vi.fn(() => new URLSearchParams()),
}));

import ArchivePage from './page';

const ROW = {
  id: 'arc-1',
  display_name: 'EU Main',
  slug: 'eu-main',
  description: 'Тестовый сервер',
  status: 'stopped',
  tags: ['eu'],
  created_at: '2026-06-01T00:00:00.000Z',
  deleted_at: '2026-07-01T00:00:00.000Z',
  deleted_by_steam_id64: '76561198000000000',
  deletion_backup_marker_id: 'mark-1',
};

const ROW_NO_BACKUP = {
  ...ROW,
  id: 'arc-2',
  display_name: 'NA Legacy',
  slug: 'na-legacy',
  tags: ['na'],
  deletion_backup_marker_id: null,
};

function mockArchiveFetch({
  permissions = ['server:view'],
  items = [ROW],
}: {
  permissions?: string[];
  items?: Array<typeof ROW>;
} = {}) {
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string) => {
      if (url === '/api/v1/servers/archive') {
        if (!permissions.includes('server:view')) {
          return Promise.resolve(new Response('{}', { status: 403 }));
        }
        return Promise.resolve(
          new Response(JSON.stringify({ items, total: items.length }), { status: 200 }),
        );
      }
      return Promise.resolve(new Response('not found', { status: 404 }));
    }),
  );
}

async function renderPage() {
  await act(async () => {
    render(<ArchivePage />);
  });
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('ArchivePage', () => {
  it('is a valid React component', () => {
    expect(ArchivePage).toBeDefined();
    expect(typeof ArchivePage).toBe('function');
  });

  it('держит один заголовок первого уровня с подзаголовком', async () => {
    mockArchiveFetch();
    await renderPage();

    const headings = screen.getAllByRole('heading', { level: 1 });
    expect(headings).toHaveLength(1);
    expect(headings[0]).toHaveTextContent('Архив серверов');
    expect(
      screen.getByText('Удалённые серверы, снимки настроек и восстановление.'),
    ).toBeInTheDocument();
  });

  it('«Восстановить» — ссылка, доступная без наведения мышью', async () => {
    mockArchiveFetch();
    await renderPage();

    const restore = await screen.findByRole('link', { name: 'Восстановить' });
    expect(restore).toHaveAttribute('href', '/servers/archive/arc-1/restore');
    expect(restore).toBeVisible();
  });

  it('строка архива показывает имя, slug и Steam удалившего', async () => {
    mockArchiveFetch();
    await renderPage();

    expect(await screen.findByText('EU Main')).toBeInTheDocument();
    expect(screen.getByText('eu-main')).toBeInTheDocument();
    expect(screen.getByText(/76561198000000000/)).toBeInTheDocument();
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
  });

  it('пустой архив объясняется карточкой, а не списком', async () => {
    mockArchiveFetch({ items: [] });
    await renderPage();

    const title = await screen.findByText('Удалённых серверов нет');
    expect(title.closest('[data-variant]')).toHaveAttribute('data-variant', 'initial');
    expect(screen.queryByRole('list', { name: 'Архив серверов' })).not.toBeInTheDocument();
  });

  it('без права server:view показывается полоса отказа, а не список', async () => {
    mockArchiveFetch({ permissions: [] });
    await renderPage();

    const banner = await screen.findByRole('alert');
    expect(banner).toHaveTextContent('Доступ запрещён');
    expect(banner).toHaveTextContent('server:view');
    expect(screen.queryByRole('list', { name: 'Архив серверов' })).not.toBeInTheDocument();
  });

  it('фильтр «Без бэкапа» скрывает записи с маркером бэкапа', async () => {
    mockArchiveFetch({ items: [ROW, ROW_NO_BACKUP] });
    await renderPage();
    await screen.findByText('EU Main');
    expect(screen.getByText('NA Legacy')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('tab', { name: /Без бэкапа/ }));

    expect(screen.queryByText('EU Main')).not.toBeInTheDocument();
    expect(screen.getByText('NA Legacy')).toBeInTheDocument();
  });

  it('не запрашивает /api/v1/me: отказ определяется ответом самого архива', async () => {
    mockArchiveFetch();
    await renderPage();
    await screen.findByText('EU Main');
    const urls = (fetch as unknown as { mock: { calls: unknown[][] } }).mock.calls.map(
      (call) => call[0],
    );
    expect(urls).toEqual(['/api/v1/servers/archive']);
  });
});
