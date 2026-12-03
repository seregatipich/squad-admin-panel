// @vitest-environment happy-dom
import type { LogSourceState } from '@squad/shared-types';
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

let permissions: string[] = [];

vi.mock('@/lib/me-context', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/me-context')>()),
  useMe: () => ({ me: { permissions }, loading: false, refresh: async () => {} }),
}));

import {
  LogSourceBadge,
  LogSourceBanner,
  LogSourceEmptyState,
  type LogSourceServer,
  latestByServer,
  scopeLogSources,
  toLogSourceServers,
} from './LogSourceNotice';

afterEach(() => {
  cleanup();
  permissions = [];
});

const SERVER_ID = 'srv-1';
const LAST_LINE = '2026-09-15T10:00:00.000Z';
const LAST_DATA = { [SERVER_ID]: '2026-09-15T09:30:00.000Z' };

function serverIn(state: LogSourceState, error: string | null = null): LogSourceServer {
  return {
    id: SERVER_ID,
    name: 'Alpha',
    logSource: { state, last_line_at: state === 'stale' ? LAST_LINE : null, error },
  };
}

const Fallback = <p>существующий текст</p>;

const BADGES: Array<[LogSourceState, string]> = [
  ['not_configured', 'логи не подключены'],
  ['disabled', 'логи отключены'],
  ['no_report', 'нет отчёта'],
  ['connecting', 'подключение'],
  ['error', 'ошибка'],
  ['stale', 'нет новых строк'],
  ['connected', 'читается'],
];

describe('LogSourceBadge', () => {
  it.each(BADGES)('shows the %s badge text', (state, text) => {
    render(<LogSourceBadge logSource={serverIn(state).logSource} />);

    expect(screen.getByText(text)).toBeInTheDocument();
  });

  it('renders nothing for a container server', () => {
    const { container } = render(<LogSourceBadge logSource={null} />);

    expect(container).toBeEmptyDOMElement();
  });
});

const EMPTY_STATES: Array<[LogSourceState, string, string | RegExp, string | null]> = [
  [
    'not_configured',
    'Нет данных из SquadGame.log',
    'Бои, матчи и подключения игроков берутся только из SquadGame.log. Для сервера «Alpha» источник логов не настроен, поэтому они не записываются.',
    'Настроить источник логов',
  ],
  [
    'disabled',
    'Нет данных из SquadGame.log',
    'Источник логов сервера «Alpha» отключён: новые бои и матчи не записываются.',
    'Включить',
  ],
  [
    'no_report',
    'Нет данных из SquadGame.log',
    'Источник логов включён, но worker-log-ingest не прислал статус. Возможные причины: настройки сохранены меньше минуты назад, worker не запущен, не задан или сменился APP_ENCRYPTION_KEY.',
    'Проверить настройки',
  ],
  [
    'connecting',
    'Подключение к игровому хосту',
    'Панель подключается к хосту сервера «Alpha» по SSH. Данные появятся после подключения.',
    null,
  ],
  [
    'error',
    'Не удаётся читать SquadGame.log',
    'Сервер «Alpha»: Permission denied',
    'Проверить настройки',
  ],
  [
    'stale',
    'Нет новых данных',
    /На сервере «Alpha» есть игроки, но новых строк в SquadGame.log нет с \d{2}\.\d{2}/,
    'Проверить',
  ],
];

describe('LogSourceEmptyState', () => {
  it.each(EMPTY_STATES)(
    'words the %s state and links to the settings anchor',
    (state, title, description, action) => {
      permissions = ['server:view', 'server:edit_settings'];
      render(
        <LogSourceEmptyState
          servers={[serverIn(state, state === 'error' ? 'Permission denied' : null)]}
          fallback={Fallback}
        />,
      );

      expect(screen.getByText(title)).toBeInTheDocument();
      expect(screen.getByText(description)).toBeInTheDocument();
      expect(screen.queryByText('существующий текст')).not.toBeInTheDocument();
      if (action === null) {
        expect(screen.queryByRole('link')).not.toBeInTheDocument();
        return;
      }
      expect(screen.getByRole('link', { name: action })).toHaveAttribute(
        'href',
        `/servers/${SERVER_ID}/settings#log-source`,
      );
    },
  );

  it('shows the text without the link to a viewer lacking server:edit_settings', () => {
    permissions = ['server:view'];
    render(<LogSourceEmptyState servers={[serverIn('not_configured')]} fallback={Fallback} />);

    expect(screen.getByText('Нет данных из SquadGame.log')).toBeInTheDocument();
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
  });

  it('keeps the page text for a connected source and for no external server', () => {
    const { rerender } = render(
      <LogSourceEmptyState servers={[serverIn('connected')]} fallback={Fallback} />,
    );
    expect(screen.getByText('существующий текст')).toBeInTheDocument();

    rerender(<LogSourceEmptyState servers={[]} fallback={Fallback} />);
    expect(screen.getByText('существующий текст')).toBeInTheDocument();
  });

  it('renders an error as plain text capped at 200 characters', () => {
    render(
      <LogSourceEmptyState
        servers={[serverIn('error', `<b>boom</b>${'x'.repeat(300)}`)]}
        fallback={Fallback}
      />,
    );

    const text = screen.getByText(/^Сервер «Alpha»: <b>boom<\/b>/).textContent ?? '';
    expect(text.length).toBeLessThanOrEqual('Сервер «Alpha»: '.length + 200);
    expect(document.querySelector('b')).toBeNull();
  });

  it('lists every unhealthy server on its own line and never mentions chat', () => {
    permissions = ['server:edit_settings'];
    render(
      <LogSourceEmptyState
        servers={[
          serverIn('not_configured'),
          { ...serverIn('disabled'), id: 'srv-2', name: 'Bravo' },
          { ...serverIn('connected'), id: 'srv-3', name: 'Charlie' },
        ]}
        fallback={Fallback}
      />,
    );

    expect(screen.getAllByRole('listitem')).toHaveLength(2);
    expect(screen.getByText(/«Alpha»: источник логов не настроен/)).toBeInTheDocument();
    expect(screen.getByText(/«Bravo»: источник логов отключён/)).toBeInTheDocument();
    expect(screen.queryByText(/Charlie/)).not.toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/чат/i);
  });

  it('does not attribute a shared aggregate to the viewed player', () => {
    render(
      <LogSourceEmptyState shared servers={[serverIn('not_configured')]} fallback={Fallback} />,
    );

    expect(
      screen.getByText(/Статистика по оружию и технике общая для всех серверов/),
    ).toBeInTheDocument();
    expect(screen.getByText(/«Alpha»: источник логов не настроен/)).toBeInTheDocument();
  });
});

const BANNERS: Array<[LogSourceState, string, RegExp, string | null]> = [
  [
    'not_configured',
    'Данные не обновляются',
    /^Сервер «Alpha»: источник логов не настроен\. Последние данные: 15\.09/,
    'Настроить источник логов',
  ],
  [
    'disabled',
    'Данные не обновляются',
    /^Сервер «Alpha»: источник логов отключён\. Последние данные: 15\.09/,
    'Включить',
  ],
  [
    'no_report',
    'Статус логов неизвестен',
    /^Сервер «Alpha»: нет отчёта от worker-log-ingest\.$/,
    'Проверить настройки',
  ],
  [
    'error',
    'Логи не читаются',
    /^Сервер «Alpha»: Permission denied\. Последние данные: 15\.09/,
    'Проверить настройки',
  ],
  [
    'stale',
    'Нет новых данных',
    /^На сервере «Alpha» есть игроки, но новых строк в SquadGame\.log нет с /,
    'Проверить',
  ],
];

describe('LogSourceBanner', () => {
  it.each(BANNERS)(
    'words the %s state above a non-empty table',
    (state, title, description, action) => {
      permissions = ['server:edit_settings'];
      render(
        <LogSourceBanner
          servers={[serverIn(state, state === 'error' ? 'Permission denied' : null)]}
          lastDataAt={LAST_DATA}
        />,
      );

      expect(screen.getByText(title)).toBeInTheDocument();
      expect(screen.getByText(description)).toBeInTheDocument();
      expect(screen.getByRole('link', { name: action as string })).toHaveAttribute(
        'href',
        `/servers/${SERVER_ID}/settings#log-source`,
      );
    },
  );

  it('omits the date sentence when the last data is unknown', () => {
    render(<LogSourceBanner servers={[serverIn('not_configured')]} />);

    expect(screen.getByText('Сервер «Alpha»: источник логов не настроен.')).toBeInTheDocument();
  });

  it('renders nothing while connecting, while connected, and for no external server', () => {
    const { container, rerender } = render(<LogSourceBanner servers={[serverIn('connecting')]} />);
    expect(container).toBeEmptyDOMElement();

    rerender(<LogSourceBanner servers={[serverIn('connected')]} />);
    expect(container).toBeEmptyDOMElement();

    rerender(<LogSourceBanner servers={[]} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('hides the link from a viewer lacking server:edit_settings', () => {
    render(<LogSourceBanner servers={[serverIn('error', 'Permission denied')]} />);

    expect(screen.getByText('Логи не читаются')).toBeInTheDocument();
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
  });

  it('lists several unhealthy servers in one banner, each with its own line and link', () => {
    permissions = ['server:view', 'server:edit_settings'];
    render(
      <LogSourceBanner
        servers={[serverIn('disabled'), { ...serverIn('no_report'), id: 'srv-2', name: 'Bravo' }]}
      />,
    );

    const banner = screen.getByRole('alert');
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    expect(within(banner).getByText('Данные не обновляются')).toBeInTheDocument();
    expect(within(banner).getAllByRole('listitem')).toHaveLength(2);
    expect(within(banner).getByText(/Сервер «Alpha»: источник логов отключён/)).toBeInTheDocument();
    expect(within(banner).getByText(/Сервер «Bravo»: нет отчёта/)).toBeInTheDocument();
    expect(within(banner).getAllByRole('link')).toHaveLength(2);
  });
});

describe('helpers', () => {
  it('keeps only servers that carry a log source', () => {
    const servers = toLogSourceServers([
      {
        id: 'a',
        display_name: 'Alpha',
        log_source: { state: 'connected', last_line_at: null, error: null },
      },
      { id: 'b', display_name: 'Container', log_source: null },
      { id: 'c', display_name: 'Old API' },
    ]);

    expect(servers.map((server) => server.id)).toEqual(['a']);
  });

  it('drops a log_source that does not match the shared schema instead of trusting it', () => {
    const servers = toLogSourceServers([
      { id: 'a', log_source: { state: 'exploded', last_line_at: null, error: null } },
      { id: 'b', log_source: { state: 'error', error: 'no last_line_at' } },
      { id: 'c', log_source: 'error' },
      { id: 'd', log_source: { state: 'stale', last_line_at: null, error: null } },
    ]);

    expect(servers.map((server) => server.id)).toEqual(['d']);
  });

  it('narrows to the scope, and an empty scope means every server', () => {
    const servers = [serverIn('disabled'), { ...serverIn('disabled'), id: 'srv-2' }];

    expect(scopeLogSources(servers, ['srv-2']).map((server) => server.id)).toEqual(['srv-2']);
    expect(scopeLogSources(servers, [])).toHaveLength(2);
  });

  it('takes the newest timestamp per server', () => {
    const rows = [
      { server: 'a', at: '2026-09-01T00:00:00.000Z' },
      { server: 'a', at: '2026-09-03T00:00:00.000Z' },
      { server: 'b', at: '2026-09-02T00:00:00.000Z' },
    ];

    expect(
      latestByServer(
        rows,
        (row) => row.server,
        (row) => row.at,
      ),
    ).toEqual({ a: '2026-09-03T00:00:00.000Z', b: '2026-09-02T00:00:00.000Z' });
  });
});
