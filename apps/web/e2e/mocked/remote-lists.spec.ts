import { expect, test } from './fixtures';

const TOKENS_PATH = '/api/v1/remote-lists/tokens';
const SECRET_URL =
  'https://panel.example/api/v1/public/remote-lists/bans.cfg?token=rl_mocked_secret_value';

const EXISTING_TOKEN = {
  id: '019dc169-7777-7000-a000-000000000001',
  kind: 'admins',
  label: 'Training server',
  created_at: '2026-10-17T10:00:00.000Z',
  last_fetched_at: null,
  revoked_at: null,
};

test.describe('remote list tokens (mocked API)', () => {
  test('создание показывает ссылку один раз, отзыв требует подтверждения', async ({ panel }) => {
    const { page, api } = panel;
    let tokens: unknown[] = [EXISTING_TOKEN];
    await api.respond('GET', TOKENS_PATH, () => ({ json: { tokens } }));
    await api.respond('POST', TOKENS_PATH, (call) => {
      const { kind, label } = call.body as { kind: string; label: string };
      tokens = [
        {
          id: '019dc169-7777-7000-a000-000000000002',
          kind,
          label,
          created_at: '2026-10-19T10:00:00.000Z',
          last_fetched_at: null,
          revoked_at: null,
        },
        ...tokens,
      ];
      return { status: 201, json: { id: 'new', kind, label, token: 'rl_mocked', url: SECRET_URL } };
    });
    await api.respond('DELETE', `${TOKENS_PATH}/${EXISTING_TOKEN.id}`, () => {
      tokens = [{ ...EXISTING_TOKEN, revoked_at: '2026-10-19T11:00:00.000Z' }];
      return { status: 204 };
    });

    await page.goto('/settings/remote-lists');
    const table = page.getByRole('table', { name: 'Токены списков' });
    await expect(table.getByText('Training server')).toBeVisible();

    await page.getByLabel('Список').selectOption('bans');
    await page.getByLabel('Подпись').fill('Main server');
    await page.getByRole('button', { name: 'Создать токен' }).click();

    await expect(page.getByText(SECRET_URL)).toBeVisible();
    await expect(page.getByText('повторно она не показывается')).toBeVisible();
    expect(api.callsTo('POST', TOKENS_PATH)[0]?.body).toEqual({
      kind: 'bans',
      label: 'Main server',
    });
    await expect(table.getByText('Main server')).toBeVisible();

    await page.getByRole('button', { name: 'Скрыть ссылку' }).click();
    await expect(page.getByText(SECRET_URL)).toHaveCount(0);

    const row = table.getByRole('row').filter({ hasText: 'Training server' });
    await row.getByRole('button', { name: 'Отозвать' }).click();
    const dialog = page.getByRole('dialog', { name: 'Отозвать токен' });
    await expect(dialog).toContainText('Training server');
    expect(api.callsTo('DELETE', `${TOKENS_PATH}/${EXISTING_TOKEN.id}`)).toHaveLength(0);
    await dialog.getByRole('button', { name: 'Отозвать токен' }).click();

    await expect(row.getByText('отозван')).toBeVisible();
    expect(api.callsTo('DELETE', `${TOKENS_PATH}/${EXISTING_TOKEN.id}`)).toHaveLength(1);
  });
});
