// @vitest-environment happy-dom
import { act, cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EffectiveAdminsSection } from './EffectiveAdminsSection';
import { byTextContent } from './textContent';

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
    expect(
      await screen.findByText(byTextContent(/а не из чтения Admins\.cfg/)),
    ).toBeInTheDocument();
    expect(screen.getByText(/Loaded N Unique Admins/)).toBeInTheDocument();
  });

  describe('entries of Admins.cfg outside the block of the panel', () => {
    const OUTSIDE_ADMIN = {
      id: '76561198000000009',
      id_kind: 'steam',
      steam_id64: '76561198000000009',
      eos_id: '0002d8c200e54d8f8ec2706a6af59a99',
      player_id: 'pl-9',
      name: 'Hand Added',
      group: 'HandMods',
      permissions: ['kick', 'ban'],
      comment: 'by hand',
    };

    beforeEach(() => {
      body = {
        ...body,
        file_observation: 'container',
        file_state: 'read',
        unmanaged_groups: [{ name: 'HandMods', permissions: ['kick', 'ban'], comment: null }],
        unmanaged_admins: [
          OUTSIDE_ADMIN,
          {
            ...OUTSIDE_ADMIN,
            id: 'ffff0000ffff0000ffff0000ffff0001',
            id_kind: 'eos',
            steam_id64: null,
            eos_id: 'ffff0000ffff0000ffff0000ffff0001',
            player_id: null,
            name: null,
            group: 'Nowhere',
            permissions: [],
            comment: null,
          },
        ],
      };
    });

    it('lists them as not from the panel, with the player when the panel knows the id', async () => {
      await renderSection();
      const table = await screen.findByRole('table', { name: 'Записи вне блока панели' });
      const known = within(table).getByText('Hand Added').closest('tr') as HTMLElement;
      expect(within(known).getByText('HandMods')).toBeInTheDocument();
      expect(within(known).getByText('kick, ban')).toBeInTheDocument();
      expect(within(known).getByText('by hand')).toBeInTheDocument();
      expect(within(known).getByText('Не из панели')).toBeInTheDocument();
      // Длинный EOS ID показан с обрезкой посередине (§1.2); полный — в имени кнопки копирования.
      const unknown = within(table)
        .getByRole('button', { name: 'Скопировать ffff0000ffff0000ffff0000ffff0001' })
        .closest('tr') as HTMLElement;
      expect(within(unknown).getByText('игрок неизвестен панели')).toBeInTheDocument();
      expect(within(unknown).getByText('Nowhere')).toBeInTheDocument();
      expect(
        screen.getByText(/Группы вне блока панели: HandMods \(kick, ban\)/),
      ).toBeInTheDocument();
      expect(
        screen.queryByText(byTextContent('Вне блока панели в Admins.cfg записей нет.')),
      ).toBeNull();
      expect(
        screen.queryByText(byTextContent('Показана только часть записей Admins.cfg')),
      ).toBeNull();
    });

    it('does not say nothing is outside the block when only groups are', async () => {
      body = { ...(body as object), unmanaged_admins: [] };
      await renderSection();
      expect(await screen.findByText(/Группы вне блока панели: HandMods/)).toBeInTheDocument();
      expect(
        screen.queryByText(byTextContent('Вне блока панели в Admins.cfg записей нет.')),
      ).toBeNull();
    });

    it('warns that only part of a long file is listed, with the counts', async () => {
      body = {
        ...(body as object),
        unmanaged_admins_total: 70_002,
        unmanaged_groups_total: 1,
        unmanaged_truncated: true,
      };
      await renderSection();
      expect(
        await screen.findByText(byTextContent('Показана только часть записей Admins.cfg')),
      ).toBeInTheDocument();
      expect(
        screen.getByText(/Admin=: показано 2 из 70002; Group=: показано 1 из 1/),
      ).toBeInTheDocument();
    });

    it('says so when nothing is outside the block', async () => {
      body = { ...(body as object), unmanaged_groups: [], unmanaged_admins: [] };
      await renderSection();
      expect(
        await screen.findByText(byTextContent('Вне блока панели в Admins.cfg записей нет.')),
      ).toBeInTheDocument();
      expect(screen.queryByRole('table', { name: 'Записи вне блока панели' })).toBeNull();
    });

    it('says the file does not exist yet', async () => {
      body = {
        ...(body as object),
        file_state: 'missing',
        unmanaged_groups: [],
        unmanaged_admins: [],
      };
      await renderSection();
      expect(
        await screen.findByText(byTextContent('Файла Admins.cfg у сервера ещё нет.')),
      ).toBeInTheDocument();
    });

    it('warns that the entries are unknown when the file could not be read', async () => {
      body = {
        ...(body as object),
        file_state: 'unreadable',
        unmanaged_groups: [],
        unmanaged_admins: [],
      };
      await renderSection();
      expect(
        await screen.findByText(byTextContent('Не удалось прочитать Admins.cfg')),
      ).toBeInTheDocument();
    });

    it('says an external server file is not read', async () => {
      body = {
        ...(body as object),
        runtime: 'external',
        delivery: 'none',
        file_observation: 'none',
        file_state: null,
        unmanaged_groups: [],
        unmanaged_admins: [],
      };
      await renderSection();
      expect(
        await screen.findByText(byTextContent(/Admins\.cfg внешнего сервера панель не читает/)),
      ).toBeInTheDocument();
    });

    it('shows nothing about the file for an API that does not report it', async () => {
      body = Object.fromEntries(
        Object.entries(body).filter(
          ([key]) => !key.startsWith('unmanaged_') && !key.startsWith('file_'),
        ),
      );
      await renderSection();
      await screen.findByRole('table', { name: 'Действующие админы' });
      expect(screen.queryByText(byTextContent('Записи Admins.cfg вне блока панели'))).toBeNull();
    });
  });

  it('shows the file path for a default container server', async () => {
    await renderSection();
    expect(await screen.findByText('Блок в Admins.cfg')).toBeInTheDocument();
    expect(
      screen.getByText(byTextContent(/Config-sync записывает в Admins\.cfg/)),
    ).toBeInTheDocument();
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
    expect(screen.getByText(byTextContent(/config-sync не пишет Admins\.cfg/))).toBeInTheDocument();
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
    expect(
      screen.getByText(byTextContent(/по-прежнему пишет блок в Admins\.cfg/)),
    ).toBeInTheDocument();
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

  it('names the reserved role name as a reason a role is left out', async () => {
    body = {
      ...body,
      groups: [
        {
          name: 'ClanPriority',
          permissions: ['ban'],
          in_list: false,
          skip_reason: 'unsafe_role_name',
        },
      ],
    };
    await renderSection();
    expect(
      await screen.findByText(
        byTextContent(/ClanPriority: имя роли нельзя записать в Admins\.cfg/),
      ),
    ).toHaveTextContent('зарезервировано (ClanPriority)');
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
