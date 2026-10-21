// @vitest-environment happy-dom
import { act, cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EffectiveAdminsSection } from './EffectiveAdminsSection';

const URL_PATH = '/api/v1/servers/srv-1/admins/effective';

const LISTED_ADMIN = {
  eos_id: '0002d8c200e54d8f8ec2706a6af59a9e',
  steam_id64: '76561198000000001',
  player_id: 'pl-1',
  name: 'Head Admin',
  role: 'Admin',
  permissions: ['ban', 'kick'],
  comment: 'head',
  source: 'role',
  in_list: true,
  skip_reason: null,
};

let permissions: string[];
let body: Record<string, unknown>;
let urls: string[];

beforeEach(() => {
  permissions = ['admin_group:view'];
  body = {
    server_id: 'srv-1',
    generated_at: '2026-10-21T12:00:00.000Z',
    runtime: 'container',
    delivery: 'file',
    admins_via_remote_list: false,
    pull: { token_count: 0, last_fetched_at: null, pulling: false },
    groups_count: 1,
    admins_count: 1,
    groups: [{ name: 'Admin', permissions: ['ban', 'kick'], in_list: true, skip_reason: null }],
    admins: [LISTED_ADMIN],
  };
  urls = [];
  vi.stubGlobal(
    'fetch',
    vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      urls.push(url);
      if (url === '/api/v1/me') {
        return Promise.resolve(new Response(JSON.stringify({ permissions }), { status: 200 }));
      }
      if (url === URL_PATH)
        return Promise.resolve(new Response(JSON.stringify(body), { status: 200 }));
      return Promise.resolve(new Response('{}', { status: 404 }));
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function renderSection() {
  await act(async () => {
    render(<EffectiveAdminsSection serverId="srv-1" />);
  });
}

describe('EffectiveAdminsSection', () => {
  it('lists an admin with identity, group, permissions and the in-list mark', async () => {
    await renderSection();
    const table = await screen.findByRole('table', { name: 'Действующие админы' });
    const row = within(table).getByText('Head Admin').closest('tr') as HTMLElement;
    expect(within(row).getByText(/76561198000000001/)).toBeInTheDocument();
    expect(within(row).getByText('Admin')).toBeInTheDocument();
    expect(within(row).getByText('ban, kick')).toBeInTheDocument();
    expect(within(row).getByText('head')).toBeInTheDocument();
    expect(within(row).getByText('Да')).toBeInTheDocument();
    expect(screen.getByText(/1 админов в 1 группах/)).toBeInTheDocument();
  });

  it('says that the view is not a read of Admins.cfg and names the log line to compare with', async () => {
    await renderSection();
    expect(await screen.findByText(/а не из чтения Admins\.cfg/)).toBeInTheDocument();
    expect(screen.getByText(/Loaded N Unique Admins/)).toBeInTheDocument();
  });

  it('shows the file path for a default container server', async () => {
    await renderSection();
    expect(await screen.findByText('Блок в Admins.cfg')).toBeInTheDocument();
    expect(screen.getByText(/Config-sync записывает в Admins\.cfg/)).toBeInTheDocument();
    expect(screen.queryByText('Админы идут только через список панели')).toBeNull();
  });

  it('shows the list path with the last fetch and the unmeasured-failure caveat', async () => {
    body = {
      ...body,
      delivery: 'remote_list',
      admins_via_remote_list: true,
      pull: { token_count: 1, last_fetched_at: '2026-10-21T11:55:00.000Z', pulling: true },
    };
    await renderSection();
    expect(await screen.findByText('Из списка панели')).toBeInTheDocument();
    expect(screen.getByText(/config-sync не пишет Admins\.cfg/)).toBeInTheDocument();
    expect(screen.getByText('Админы идут только через список панели')).toBeInTheDocument();
    expect(screen.getByText(/по умолчанию он выключен/)).toBeInTheDocument();
    expect(screen.getByText(/список банов загружается пустым/)).toBeInTheDocument();
  });

  it('warns that nothing delivers the entries to an external server that does not pull', async () => {
    body = { ...body, runtime: 'external', delivery: 'none' };
    await renderSection();
    expect(await screen.findByText('Не доставляются')).toBeInTheDocument();
    expect(screen.getByText(/Записи ниже панель на этот сервер не доставляет/)).toBeInTheDocument();
  });

  it('warns when the switch is on but the server is not seen pulling', async () => {
    body = { ...body, admins_via_remote_list: true };
    await renderSection();
    expect(
      await screen.findByText('Переключатель включён, но сервер не скачивает список'),
    ).toBeInTheDocument();
    expect(screen.getByText(/по-прежнему пишет блок в Admins\.cfg/)).toBeInTheDocument();
  });

  it('gives the reason for an entry and a role the list leaves out', async () => {
    body = {
      ...body,
      groups: [
        { name: 'Admin', permissions: ['ban'], in_list: true, skip_reason: null },
        { name: 'Empty', permissions: [], in_list: false, skip_reason: 'no_permissions' },
      ],
      admins: [
        LISTED_ADMIN,
        {
          ...LISTED_ADMIN,
          player_id: 'pl-2',
          eos_id: null,
          name: 'No Eos',
          steam_id64: '76561198000000002',
          in_list: false,
          skip_reason: 'no_eos_id',
        },
      ],
    };
    await renderSection();
    const table = await screen.findByRole('table', { name: 'Действующие админы' });
    const row = within(table).getByText('No Eos').closest('tr') as HTMLElement;
    expect(within(row).getByText('Нет')).toBeInTheDocument();
    expect(within(row).getByText(/нет EOS ID/)).toBeInTheDocument();
    expect(screen.getByText('Часть ролей не попадает в список')).toBeInTheDocument();
    expect(screen.getByText(/Empty: у роли нет прав Squad/)).toBeInTheDocument();
  });

  it('marks clan-priority entries as such', async () => {
    body = {
      ...body,
      admins: [
        {
          ...LISTED_ADMIN,
          role: 'ClanPriority',
          permissions: ['reserve'],
          comment: 'clan:Wolves',
          source: 'clan_priority',
        },
      ],
    };
    await renderSection();
    expect(await screen.findByText('Клан (приоритет)')).toBeInTheDocument();
    expect(screen.getByText('clan:Wolves')).toBeInTheDocument();
  });

  it('says so when the panel has no admins', async () => {
    body = { ...body, admins: [], admins_count: 0, groups_count: 0, groups: [] };
    await renderSection();
    expect(await screen.findByText('В панели нет админов с ролью.')).toBeInTheDocument();
  });

  it('shows no access and makes no request without admin_group:view', async () => {
    permissions = ['server:view'];
    await renderSection();
    expect(await screen.findByText('Нет доступа')).toBeInTheDocument();
    expect(urls).not.toContain(URL_PATH);
  });
});
