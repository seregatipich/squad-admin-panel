// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('react', async () => {
  const actual = await vi.importActual<typeof import('react')>('react');
  return { ...actual, use: vi.fn(() => ({ id: 'srv-1' })) };
});
vi.mock('@/components/TagInput', () => ({ TagInput: () => null }));
vi.mock('next/navigation', () => ({ useRouter: vi.fn(() => ({ push: vi.fn() })) }));
vi.mock('@/lib/use-live-bus', () => ({ useLiveSubscription: vi.fn() }));

import SettingsPage from './page';

const settings = {
  server_id: 'srv-1',
  game_port: 7787,
  query_port: 27165,
  beacon_port: 15000,
  rcon_port: 21114,
  max_players: 100,
  tickrate: 50,
  multihome: null,
  extra_args: '',
  cpu_affinity: null,
  cpu_weight: null,
  niceness: null,
  memory_high_mb: null,
  memory_max_mb: null,
  io_weight: null,
  seed_live_at: 60,
  seed_hysteresis: 5,
  chat_commands_enabled: true,
  rules_text: null,
  archive_logs_to_backup: false,
};

type Call = { url: string; init?: RequestInit };

function stubFetch(
  runtime: 'external' | 'container',
  panelPermissions: string[] = ['server:edit_settings', 'server:seeding_settings'],
) {
  const calls: Call[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, init });
      if (url === '/api/v1/servers/srv-1' && !init?.method) {
        return new Response(
          JSON.stringify({
            server: {
              status: 'stopped',
              display_name: 'RAAS #1',
              tags: [],
              runtime,
              license: {
                configured: true,
                license_id: 'LIC-1',
                updated_at: null,
                restart_required: false,
              },
            },
            settings,
            container: null,
            host: null,
            connection: runtime === 'external' ? { rcon_host: 'h', rcon_port: 21114 } : null,
          }),
          { status: 200 },
        );
      }
      if (url === '/api/v1/me') {
        return new Response(
          JSON.stringify({ squad_permissions: ['manageserver'], permissions: panelPermissions }),
          {
            status: 200,
          },
        );
      }
      if (url === '/api/v1/servers/srv-1/log-source' && !init?.method) {
        return new Response(JSON.stringify({ configured: false, status: null }), { status: 200 });
      }
      if (url === '/api/v1/servers/srv-1' && init?.method === 'PATCH') {
        return new Response('{}', { status: 200 });
      }
      return new Response('not found', { status: 404 });
    }),
  );
  return calls;
}

const writes = (calls: Call[], method: string) =>
  calls.filter((call) => call.init?.method === method);

async function renderSettings() {
  await act(async () => {
    render(<SettingsPage params={Promise.resolve({ id: 'srv-1' })} />);
  });
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('SettingsPage — числовые поля не уходят нулём', () => {
  it('пустой порт блокирует сохранение и называет поле', async () => {
    const calls = stubFetch('container');
    await renderSettings();
    await screen.findByText('Сеть');

    fireEvent.change(screen.getByLabelText('Игровой порт'), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }));

    expect(await screen.findByText('«Игровой порт»: поле не заполнено.')).toBeInTheDocument();
    expect(writes(calls, 'PUT')).toHaveLength(0);
  });

  it('число вне диапазона отклоняется русским сообщением', async () => {
    const calls = stubFetch('container');
    await renderSettings();
    await screen.findByText('Сеть');

    fireEvent.change(screen.getByLabelText('Максимум игроков'), { target: { value: '150' } });
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }));

    expect(
      await screen.findByText('«Максимум игроков»: введите целое число от 1 до 100.'),
    ).toBeInTheDocument();
    expect(writes(calls, 'PUT')).toHaveLength(0);
  });

  it('отправляет изменённый порт числом', async () => {
    const calls = stubFetch('container');
    await renderSettings();
    await screen.findByText('Сеть');

    fireEvent.change(screen.getByLabelText('Игровой порт'), { target: { value: '7800' } });
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }));

    await waitFor(() => expect(writes(calls, 'PUT')).toHaveLength(1));
    expect(JSON.parse(String(writes(calls, 'PUT')[0]?.init?.body))).toEqual({ game_port: 7800 });
  });
});

describe('SettingsPage — пороги сидинга', () => {
  // Squad `manageserver` alone is not enough: a role in explicit mode needs the panel key (#213).
  it('скрыты без панельного права server:seeding_settings', async () => {
    stubFetch('container', []);
    await renderSettings();
    await screen.findByText('Максимум игроков');

    expect(screen.queryByText('Пороги сидинга')).toBeNull();
  });

  it('пустой порог не уходит нулём', async () => {
    const calls = stubFetch('container');
    await renderSettings();
    await screen.findByText('Пороги сидинга');

    fireEvent.change(screen.getByLabelText('Порог live (игроков)'), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить пороги' }));

    expect(await screen.findByText('«Порог live»: поле не заполнено.')).toBeInTheDocument();
    expect(writes(calls, 'PUT')).toHaveLength(0);
  });

  it('гистерезис не меньше порога live объясняется по-русски без запроса', async () => {
    const calls = stubFetch('container');
    await renderSettings();
    await screen.findByText('Пороги сидинга');

    fireEvent.change(screen.getByLabelText('Порог live (игроков)'), { target: { value: '40' } });
    fireEvent.change(screen.getByLabelText('Гистерезис (игроков)'), { target: { value: '45' } });
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить пороги' }));

    expect(
      await screen.findByText('Гистерезис должен быть меньше порога live.'),
    ).toBeInTheDocument();
    expect(writes(calls, 'PUT')).toHaveLength(0);
  });
});

describe('SettingsPage — внешний сервер', () => {
  it('пустой порт RCON не сохраняется нулём', async () => {
    const calls = stubFetch('external');
    await renderSettings();
    await screen.findByText('RCON-подключение');

    fireEvent.change(screen.getByLabelText('Порт RCON'), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить подключение' }));

    expect(await screen.findByText('«Порт RCON»: поле не заполнено.')).toBeInTheDocument();
    expect(writes(calls, 'PUT')).toHaveLength(0);
  });

  it('пустой порт SSH не уходит нулём', async () => {
    const calls = stubFetch('external');
    await renderSettings();
    await screen.findByText('Источник логов (SSH)');

    fireEvent.change(screen.getByLabelText('Хост SSH'), { target: { value: 'game.example.org' } });
    fireEvent.change(screen.getByLabelText('Порт SSH'), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Создать источник и ключ' }));

    expect(await screen.findByText('«Порт SSH»: поле не заполнено.')).toBeInTheDocument();
    expect(writes(calls, 'PUT')).toHaveLength(0);
  });
});

describe('SettingsPage — лицензия', () => {
  it('«Отвязать» стирает ключ только после подтверждения', async () => {
    const calls = stubFetch('container');
    await renderSettings();
    await screen.findByText('Лицензия');

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Отвязать' }));
    });
    expect(await screen.findByText(/ключ придётся ввести заново/)).toBeInTheDocument();
    expect(writes(calls, 'PATCH')).toHaveLength(0);

    await act(async () => {
      const dialog = screen.getByRole('dialog', { name: 'Отвязать лицензию' });
      fireEvent.click(within(dialog).getByRole('button', { name: 'Отвязать' }));
    });
    await waitFor(() => expect(writes(calls, 'PATCH')).toHaveLength(1));
    expect(JSON.parse(String(writes(calls, 'PATCH')[0]?.init?.body))).toEqual({
      license_id: null,
      license_key: null,
    });
  });

  it('отмена подтверждения ничего не стирает', async () => {
    const calls = stubFetch('container');
    await renderSettings();
    await screen.findByText('Лицензия');

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Отвязать' }));
    });
    await screen.findByText(/ключ придётся ввести заново/);
    await act(async () => {
      const dialog = screen.getByRole('dialog', { name: 'Отвязать лицензию' });
      fireEvent.click(within(dialog).getAllByRole('button', { name: 'Отмена' })[0] as HTMLElement);
    });

    expect(writes(calls, 'PATCH')).toHaveLength(0);
  });
});
