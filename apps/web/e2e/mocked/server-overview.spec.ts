import { expect, SERVER_ID, serverDetail, test } from './fixtures';

const DETAIL = `/api/v1/servers/${SERVER_ID}`;

const PLAYER = {
  player_id: '019dc169-0000-7000-a000-000000000901',
  rcon_id: 1,
  eos_id: 'eos-overview-1',
  steam_id64: '76561198000000901',
  name: 'Алексей Волк',
  team_id: 1,
  squad_id: 1,
  is_leader: true,
  role: 'SL',
  first_seen_at: '2026-11-07T08:00:00.000Z',
  played_seconds: 10_000,
};

async function installOverview(api: {
  respond: (method: string, path: string, reply: { json: unknown }) => Promise<void>;
}) {
  await api.respond('GET', DETAIL, { json: serverDetail('running', 1) });
  await api.respond('GET', `${DETAIL}/roster`, {
    json: {
      polled_at: '2026-11-07T12:00:00.000Z',
      players: [PLAYER],
      teams: [{ team_id: 1, name: '1st Battalion' }],
      squads: [
        {
          team_id: 1,
          squad_id: 1,
          name: 'Command',
          size: 1,
          locked: false,
          is_command_squad: true,
          creator_eos_id: null,
        },
      ],
      team_factions: [{ team_id: 1, faction: 'United States Army' }],
    },
  });
  await api.respond('GET', `${DETAIL}/map`, {
    json: { current: null, next: null, match_started_at: null },
  });
  await api.respond('GET', '/api/v1/chat/messages', { json: { items: [], next_cursor: null } });
  await api.respond('GET', '/api/v1/marks/active-summary', { json: { items: [] } });
  await api.respond('GET', '/api/v1/admins-cfg/drift', {
    json: {
      server_id: SERVER_ID,
      status: {
        state: 'in_sync',
        last_synced_at: null,
        last_segment_hash: null,
        last_db_hash: null,
      },
    },
  });
}

test.describe('server overview layout (mocked API)', () => {
  test('на широком экране чат виден без прокрутки к концу состава', async ({ panel }) => {
    const { page, api } = panel;
    await installOverview(api);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`/servers/${SERVER_ID}`);
    await expect(page.getByRole('region', { name: 'Чат сервера' })).toBeInViewport();
    await expect(page.getByRole('region', { name: 'Состояние матча' })).toBeVisible();
  });

  test('на телефоне тап по игроку открывает лист, а вкладка открывает чат', async ({ panel }) => {
    const { page, api } = panel;
    await installOverview(api);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`/servers/${SERVER_ID}`);
    await page.getByRole('button', { name: /Алексей Волк/ }).click();
    await expect(page.getByRole('button', { name: 'Предупредить' })).toBeVisible();
    await page.getByRole('button', { name: 'Закрыть' }).click();
    await page
      .getByRole('navigation', { name: 'Разделы обзора' })
      .getByRole('button', { name: 'Чат' })
      .click();
    await expect(page.getByRole('region', { name: 'Чат сервера' })).toBeVisible();
  });
});
