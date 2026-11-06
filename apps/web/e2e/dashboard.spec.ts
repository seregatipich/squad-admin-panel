import { expect, test } from './_fixtures';

test.describe('dashboard page', () => {
  test('Owner sees every sidebar section, and nested pages once a section is open', async ({
    ownerPage,
  }) => {
    await ownerPage.goto('/dashboard');
    const nav = ownerPage.getByRole('navigation', { name: 'Основная навигация' });
    for (const section of [
      'Серверы',
      'Игроки',
      'Инструменты',
      'Сообщество',
      'Аудит',
      'Настройки',
    ]) {
      await expect(nav.getByText(section, { exact: true })).toBeVisible();
    }

    await expect(nav.getByRole('link', { name: 'Журнал действий' })).toBeVisible();
    await expect(nav.getByRole('link', { name: 'Администрация' })).toBeVisible();
    await nav.getByRole('button', { name: 'Панель' }).click();
    await expect(nav.getByRole('link', { name: 'Группы' })).toBeVisible();
  });

  test('dashboard page name is visible in the shell breadcrumb', async ({ ownerPage }) => {
    await ownerPage.goto('/dashboard');
    const trail = ownerPage.getByRole('navigation', { name: 'Вы здесь' });
    await expect(trail.getByText('Панель', { exact: true })).toBeVisible();
    await expect(ownerPage.locator('main h1')).toHaveCount(0);
  });

  test('unauthed request redirects to /login', async ({ unauthedPage }) => {
    await unauthedPage.goto('/dashboard', { waitUntil: 'domcontentloaded' });
    await expect(unauthedPage).toHaveURL(/\/login/);
  });
});
