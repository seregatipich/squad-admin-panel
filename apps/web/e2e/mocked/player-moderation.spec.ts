import type { Page } from '@playwright/test';
import { expect, type PanelApi, SERVER_ID, serverDetail, test } from './fixtures';

const PLAYER_ID = '019dc169-7777-7000-a000-000000000777';
const PLAYER_NAME = 'Mocked Trooper';
const BULK_PATH = '/api/v1/moderation-actions/bulk';

const ROSTER = {
  polled_at: '2026-04-20T10:00:00.000Z',
  players: [
    {
      player_id: PLAYER_ID,
      rcon_id: 7,
      eos_id: '0002aaaabbbbccccddddeeeeffff0007',
      steam_id64: '76561199000000777',
      name: PLAYER_NAME,
      team_id: 1,
      squad_id: 1,
      is_leader: false,
      role: null,
      first_seen_at: '2026-04-20T09:00:00.000Z',
      played_seconds: 360_000,
    },
  ],
};

const APPLIED = {
  applied: 1,
  failed: 0,
  results: [{ player_id: PLAYER_ID, status: 'applied' }],
};

/**
 * Opens the player card the way a user with a clipboard does: the nickname opens
 * a menu, and its «Открыть карточку» item opens the card. Asserts the card is up
 * so a UI drift fails here in seconds instead of as a 120 s locator timeout.
 */
async function openPlayerCard(page: Page) {
  await page.getByRole('button', { name: PLAYER_NAME, exact: true }).click();
  await page.getByRole('menuitem', { name: 'Открыть карточку' }).click();
  await expect(page.getByRole('button', { name: 'Кикнуть', exact: true })).toBeVisible();
}

/** Mocks the server page's reads and opens it; leaves the roster with the one player. */
async function openRoster({ page, api }: { page: Page; api: PanelApi }) {
  await api.respond('GET', `/api/v1/servers/${SERVER_ID}`, { json: serverDetail('running', 1) });
  await api.respond('GET', `/api/v1/servers/${SERVER_ID}/roster`, { json: ROSTER });
  await api.respond('GET', '/api/v1/marks/active-summary', { json: { items: [] } });
  await api.respond('GET', '/api/v1/message-templates', { json: [] });
  await api.respond('GET', `/api/v1/players/${PLAYER_ID}/moderation-actions`, {
    json: { actions: [] },
  });
  await page.goto(`/servers/${SERVER_ID}`);
}

test.describe('kick and ban from the player card (mocked API)', () => {
  test.beforeEach(async ({ panel }) => {
    await openRoster(panel);
    await openPlayerCard(panel.page);
  });

  test('кик: карточка → окно с причиной → POST /moderation-actions/bulk → окно закрывается и ростер перечитывается', async ({
    panel,
  }) => {
    const { page, api } = panel;
    await api.respond('POST', BULK_PATH, { json: APPLIED });
    const rosterReads = api.callsTo('GET', `/api/v1/servers/${SERVER_ID}/roster`).length;

    await page.getByRole('button', { name: 'Кикнуть', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Кикнуть игрока' });
    await expect(dialog).toContainText(PLAYER_NAME);
    await dialog.getByLabel('Причина').fill('AFK в мейне');
    await dialog.getByRole('button', { name: 'Кик', exact: true }).click();

    await expect(dialog).toBeHidden();
    expect(api.callsTo('POST', BULK_PATH)).toHaveLength(1);
    expect(api.callsTo('POST', BULK_PATH)[0]?.body).toMatchObject({
      server_id: SERVER_ID,
      action_type: 'kick',
      player_ids: [PLAYER_ID],
      reason: 'AFK в мейне',
      confirm_bulk: true,
    });
    await expect
      .poll(() => api.callsTo('GET', `/api/v1/servers/${SERVER_ID}/roster`).length)
      .toBeGreaterThan(rosterReads);
  });

  test('кик без причины не уходит на сервер и объясняет, что нужна причина', async ({ panel }) => {
    const { page, api } = panel;
    await api.respond('POST', BULK_PATH, { json: APPLIED });

    await page.getByRole('button', { name: 'Кикнуть', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Кикнуть игрока' });
    await dialog.getByRole('button', { name: 'Кик', exact: true }).click();

    await expect(dialog.getByText('Укажите причину')).toBeVisible();
    expect(api.callsTo('POST', BULK_PATH)).toHaveLength(0);
  });

  test('кик: игрок уже ушёл — окно остаётся открытым и называет причину отказа', async ({
    panel,
  }) => {
    const { page, api } = panel;
    await api.respond('POST', BULK_PATH, {
      json: {
        applied: 0,
        failed: 1,
        results: [{ player_id: PLAYER_ID, status: 'failed', error: 'target_offline' }],
      },
    });

    await page.getByRole('button', { name: 'Кикнуть', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Кикнуть игрока' });
    await dialog.getByLabel('Причина').fill('AFK в мейне');
    await dialog.getByRole('button', { name: 'Кик', exact: true }).click();

    await expect(dialog.getByText('Игрок не в сети')).toBeVisible();
    await expect(dialog).toBeVisible();
  });

  test('бан: по умолчанию EOS на первый срок, POST несёт срок и вид бана', async ({ panel }) => {
    const { page, api } = panel;
    await api.respond('POST', BULK_PATH, { json: APPLIED });

    await page.getByRole('button', { name: 'Забанить', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Забанить игрока' });
    await dialog.getByLabel('Причина').fill('читы');
    await dialog.getByRole('button', { name: 'Забанить', exact: true }).click();

    await expect(dialog).toBeHidden();
    expect(api.callsTo('POST', BULK_PATH)).toHaveLength(1);
    expect(api.callsTo('POST', BULK_PATH)[0]?.body).toMatchObject({
      action_type: 'ban',
      player_ids: [PLAYER_ID],
      reason: 'читы',
      ban_subject: 'eos',
      ban_length: '1h',
      confirm_bulk: true,
    });
  });

  test('бан: отказ API по правам показывается в окне, а бан не считается применённым', async ({
    panel,
  }) => {
    const { page, api } = panel;
    await api.respond('POST', BULK_PATH, { status: 403, json: { error: 'forbidden' } });

    await page.getByRole('button', { name: 'Забанить', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Забанить игрока' });
    await dialog.getByLabel('Причина').fill('читы');
    await dialog.getByRole('button', { name: 'Забанить', exact: true }).click();

    await expect(dialog.getByText('Недостаточно прав для этого действия')).toBeVisible();
    await expect(dialog).toBeVisible();
    expect(api.callsTo('POST', BULK_PATH)).toHaveLength(1);
  });
});

test.describe('roster nickname menu (mocked API)', () => {
  test.use({ permissions: ['clipboard-read', 'clipboard-write'] });

  test('с клавиатуры: Enter открывает меню из трёх пунктов, Enter на первом копирует EOS ID и возвращает фокус', async ({
    panel,
  }) => {
    const { page } = panel;
    await openRoster(panel);

    const nickname = page.getByRole('button', { name: PLAYER_NAME, exact: true });
    await nickname.focus();
    await page.keyboard.press('Enter');

    const menu = page.getByRole('menu', { name: PLAYER_NAME });
    await expect(menu.getByRole('menuitem')).toHaveText([
      'Скопировать EOS ID',
      'Скопировать Steam ID',
      'Открыть карточку',
    ]);
    await expect(menu.getByRole('menuitem', { name: 'Скопировать EOS ID' })).toBeFocused();

    await page.keyboard.press('Enter');

    await expect(menu).toBeHidden();
    await expect(page.getByRole('status').filter({ hasText: 'EOS ID скопирован' })).toBeVisible();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
      ROSTER.players[0]?.eos_id,
    );
    await expect(nickname).toBeFocused();
  });

  test('Steam ID копируется вторым пунктом меню', async ({ panel }) => {
    const { page } = panel;
    await openRoster(panel);

    await page.getByRole('button', { name: PLAYER_NAME, exact: true }).click();
    await page.getByRole('menuitem', { name: 'Скопировать Steam ID' }).click();

    await expect(page.getByRole('status').filter({ hasText: 'Steam ID скопирован' })).toBeVisible();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
      ROSTER.players[0]?.steam_id64,
    );
  });
});

test.describe('roster nickname without a clipboard (mocked API)', () => {
  test('ник открывает карточку сразу, без меню', async ({ panel }) => {
    const { page } = panel;
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true });
    });
    await openRoster(panel);

    await page.getByRole('button', { name: PLAYER_NAME, exact: true }).click();

    await expect(page.getByRole('button', { name: 'Кикнуть', exact: true })).toBeVisible();
    await expect(page.getByRole('menu')).toHaveCount(0);
  });
});
