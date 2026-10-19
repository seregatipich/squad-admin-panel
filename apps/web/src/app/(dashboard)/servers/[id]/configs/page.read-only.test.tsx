// @vitest-environment happy-dom
/**
 * The configs page of an external server (issue #212): a read-only copy pushed by the game host.
 * No write, restore, reset, restart or drift action is offered; history and blame still work.
 */
import { act, cleanup, render, screen } from '@testing-library/react';
import { Suspense } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({
  redirect: vi.fn(),
  useRouter: vi.fn(() => ({ push: vi.fn(), refresh: vi.fn() })),
  usePathname: vi.fn(() => '/servers/ext/configs'),
  useSearchParams: vi.fn(() => new URLSearchParams()),
}));

vi.mock('next/dynamic', () => ({
  __esModule: true,
  default: () =>
    function MonacoStub(props: { value?: string; options?: { readOnly?: boolean } }) {
      return (
        <div
          data-testid="monaco-stub"
          data-readonly={String(Boolean(props.options?.readOnly))}
          data-value={props.value ?? ''}
        />
      );
    },
}));

import ConfigsPage from './page';

const PERMISSIONS = ['config:view', 'config:edit', 'config:rollback', 'server:restart'];
const CONTENT = 'ServerName="Host"\nMaxPlayers=100\n';

interface Call {
  method: string;
  url: string;
}

function installFetch(opts: {
  snapshotAt: string | null;
  exists?: boolean;
  drift?: unknown[];
}): Call[] {
  const calls: Call[] = [];
  const json = (payload: unknown, status = 200) =>
    Promise.resolve(new Response(JSON.stringify(payload), { status }));
  const exists = opts.exists ?? true;
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string, init?: RequestInit) => {
      const method = (init?.method ?? 'GET').toUpperCase();
      calls.push({ method, url });
      if (url.endsWith('/api/v1/me')) return json({ permissions: PERMISSIONS });
      if (url.endsWith('/configs/drift')) {
        return json({ items: opts.drift ?? [], checked_at: '2026-10-19T10:00:00Z' });
      }
      if (url.includes('/history')) {
        return json({
          items: [
            {
              id: 'ver-2',
              sha256: 'sha-2',
              parent_version_id: 'ver-1',
              author_player_id: null,
              author_canonical_name: 'игровой хост',
              author_ip: null,
              message: 'снимок с игрового хоста',
              size: CONTENT.length,
              created_at: '2026-10-19T10:00:00.000Z',
            },
            {
              id: 'ver-1',
              sha256: 'sha-1',
              parent_version_id: null,
              author_player_id: null,
              author_canonical_name: 'игровой хост',
              author_ip: null,
              message: 'снимок с игрового хоста',
              size: 10,
              created_at: '2026-10-19T09:00:00.000Z',
            },
          ],
        });
      }
      if (url.includes('/blame')) {
        return json({
          lines: [
            {
              text: 'ServerName="Host"',
              version_id: 'ver-1',
              author_player_id: null,
              created_at: '2026-10-19T09:00:00.000Z',
            },
          ],
          authors: {},
          truncated: false,
        });
      }
      if (url.endsWith('/configs')) {
        return json({
          items: [
            {
              name: 'Server.cfg',
              size: exists ? CONTENT.length : 0,
              sha256: exists ? 'sha-2' : null,
              behavior: 'requires_restart',
              exists,
              unreadable: false,
              source: 'snapshot',
              snapshot_at: exists ? opts.snapshotAt : null,
              writable: false,
            },
          ],
          read_only: true,
          snapshot_at: opts.snapshotAt,
        });
      }
      if (url.endsWith('/configs/Server.cfg')) {
        if (!exists) return json({ error: 'file_not_found' }, 404);
        return json({
          name: 'Server.cfg',
          content: CONTENT,
          sha256: 'sha-2',
          behavior: 'requires_restart',
          source: 'snapshot',
          snapshot_at: opts.snapshotAt,
          writable: false,
        });
      }
      return Promise.resolve(new Response('not found', { status: 404 }));
    }),
  );
  return calls;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

async function renderPage() {
  await act(async () => {
    render(
      <Suspense fallback={null}>
        <ConfigsPage params={Promise.resolve({ id: 'ext' })} />
      </Suspense>,
    );
  });
}

async function openServerCfg() {
  const button = await screen.findByText('Server.cfg');
  await act(async () => {
    button.click();
  });
  await act(async () => {});
}

async function openTab(name: string) {
  await act(async () => {
    screen.getByRole('tab', { name }).click();
  });
  await act(async () => {});
}

function minutesAgo(minutes: number): string {
  return new Date(Date.now() - minutes * 60_000).toISOString();
}

describe('ConfigsPage — внешний сервер, копия с игрового хоста', () => {
  it('объясняет, что копия ещё не приходила, и ведёт в настройки за токеном', async () => {
    installFetch({ snapshotAt: null });
    await renderPage();

    expect(await screen.findByText('Копия конфигов ещё не приходила')).toBeInTheDocument();
    const link = screen.getByRole('link', { name: 'Открыть настройки сервера' });
    expect(link).toHaveAttribute('href', '/servers/ext/settings#config-snapshots');
    expect(screen.queryByText('Server.cfg')).not.toBeInTheDocument();
  });

  it('показывает файл только для чтения, без правки, сброса, рестарта и дрейфа', async () => {
    const calls = installFetch({
      snapshotAt: minutesAgo(3),
      drift: [
        {
          name: 'Server.cfg',
          state: 'drift',
          disk_sha256: 'x',
          version_sha256: 'y',
          tip_version_id: 'ver-2',
        },
      ],
    });
    await renderPage();
    await openServerCfg();

    const banner = await screen.findByTestId('snapshot-banner');
    expect(banner).toHaveTextContent(
      'Только чтение: копия конфигов с игрового хоста, обновлена 3 мин назад. Изменять файлы можно только на самом хосте.',
    );
    expect(screen.queryByTestId('snapshot-stale')).not.toBeInTheDocument();

    const editor = await screen.findByTestId('monaco-stub');
    expect(editor).toHaveAttribute('data-readonly', 'true');
    expect(editor).toHaveAttribute('data-value', CONTENT);
    for (const name of ['Изменить', 'Сброс к дефолту', 'Рестарт сервера', 'Сохранить']) {
      expect(screen.queryByRole('button', { name })).not.toBeInTheDocument();
    }
    expect(screen.queryByTestId('file-drift-marker')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Принять/ })).not.toBeInTheDocument();
    expect(calls.filter((c) => c.method !== 'GET')).toEqual([]);
  });

  it('история и blame работают, но версию восстановить нельзя', async () => {
    const calls = installFetch({ snapshotAt: minutesAgo(1) });
    await renderPage();
    await openServerCfg();

    await openTab('История');
    expect(await screen.findByRole('table', { name: 'История версий файла' })).toBeInTheDocument();
    expect(screen.getAllByText('игровой хост').length).toBeGreaterThan(0);
    expect(screen.queryByRole('button', { name: 'Восстановить' })).not.toBeInTheDocument();
    expect(screen.queryByText(/Восстановление версий недоступно/)).not.toBeInTheDocument();

    await openTab('Blame');
    expect(calls.some((c) => c.url.includes('/configs/Server.cfg/blame'))).toBe(true);
    expect(calls.filter((c) => c.method !== 'GET')).toEqual([]);
  });

  it('предупреждает, когда копия старше 30 минут', async () => {
    installFetch({ snapshotAt: minutesAgo(45) });
    await renderPage();

    const stale = await screen.findByTestId('snapshot-stale');
    expect(stale).toHaveTextContent('Копия устарела: хост не присылал конфиги больше 30 минут');
    expect(screen.getByRole('link', { name: 'Настройки сервера' })).toHaveAttribute(
      'href',
      '/servers/ext/settings#config-snapshots',
    );
  });

  it('файл, которого не было в последней копии, не предлагают создать', async () => {
    installFetch({ snapshotAt: minutesAgo(2), exists: false });
    await renderPage();
    await openServerCfg();

    const notice = await screen.findByTestId('missing-file-notice');
    expect(notice).toHaveTextContent('Файла нет в последней копии с игрового хоста');
    expect(notice).not.toHaveTextContent('сохранение создаст файл');
    expect(screen.queryByRole('button', { name: 'Изменить' })).not.toBeInTheDocument();
  });
});
