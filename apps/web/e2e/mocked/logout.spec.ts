import { expect, test } from './fixtures';

test.describe('logout (mocked API)', () => {
  test('«Выйти» отправляет POST и уводит на страницу входа, где сессия больше не подхватывается', async ({
    panel,
  }) => {
    const { page, api } = panel;
    await api.respond('POST', '/api/v1/auth/logout', () => {
      // The session ends with the call: the login page's own probe must now get a 401.
      void api.respond('GET', '/api/v1/me', { status: 401, json: { error: 'unauthorized' } });
      return { json: { ok: true } };
    });

    await page.goto('/servers');
    await page.getByRole('button', { name: 'Меню пользователя' }).click();
    await page.getByRole('menuitem', { name: 'Выйти' }).click();

    await expect(page).toHaveURL(/\/login$/);
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    expect(api.callsTo('POST', '/api/v1/auth/logout')).toHaveLength(1);
    // The login page probed the ended session and stayed where it is.
    await expect.poll(() => api.callsTo('GET', '/api/v1/me').length).toBeGreaterThan(0);
    await expect(page).toHaveURL(/\/login$/);
  });

  test('если сервер отказал в выходе, вход открывается с ошибкой и не возвращает в панель', async ({
    panel,
  }) => {
    const { page, api } = panel;
    await api.respond('POST', '/api/v1/auth/logout', {
      status: 500,
      json: { error: 'internal_error' },
    });

    await page.goto('/servers');
    await page.getByRole('button', { name: 'Меню пользователя' }).click();
    await page.getByRole('menuitem', { name: 'Выйти' }).click();

    await expect(page).toHaveURL(/\/login\?error=logout_failed$/);
    await expect(page.getByText('Не удалось завершить сессию на сервере')).toBeVisible();
    await expect(page).toHaveURL(/\/login\?error=logout_failed$/);
  });
});
