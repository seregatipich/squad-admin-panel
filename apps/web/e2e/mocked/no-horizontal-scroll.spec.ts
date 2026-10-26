import type { Page } from '@playwright/test';
import { expect, test } from './fixtures';

/**
 * A page wider than the window scrolls sideways under a trackpad or touch swipe, so the
 * whole interface slides with the finger. Each case reproduces one element that once made
 * the page a few to a few hundred pixels too wide.
 */

const PHONE = { width: 390, height: 844 };
const LAPTOP = { width: 1280, height: 800 };

const LONG_SERVER = '[RU] Очень длинное имя сервера ★ ДЛЯ ПРОВЕРКИ ★ [МИКС]';
const LONG_NICK = 'ОченьДлинныйНикИгрокаБезПробелов_1234567890';
const LONG_WORD = 'https://example.org/'.padEnd(160, 'x');

/** How many CSS pixels the document is wider than the window (0 when it fits). */
async function horizontalOverflow(page: Page): Promise<number> {
  return page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
}

/**
 * Waits for the page to fit the window. `next dev` paints the first frame before its CSS
 * arrives, so a single early read can see an unstyled page; a real overflow never settles
 * and still fails after the poll timeout.
 */
async function expectFitsWindow(page: Page): Promise<void> {
  await expect.poll(() => horizontalOverflow(page)).toBe(0);
}

test('the page does not rubber-band at its top and bottom edges', async ({ panel }) => {
  const { page } = panel;
  await page.goto('/servers');
  await expect
    .poll(() => page.evaluate(() => getComputedStyle(document.documentElement).overscrollBehaviorY))
    .toBe('none');
});

test.describe('no page scrolls sideways (mocked API)', () => {
  test('top bar: the user menu stays inside the window at laptop width', async ({ panel }) => {
    const { page } = panel;
    await page.setViewportSize(LAPTOP);
    await page.goto('/servers');
    await expect(page.getByRole('button', { name: /Меню пользователя/ })).toBeVisible();
    await expectFitsWindow(page);
  });

  for (const width of [800, 1000, LAPTOP.width]) {
    test(`chat at ${width} px: long names and an unbroken message stay inside the window`, async ({
      panel,
    }) => {
      const { page, api } = panel;
      const serverId = '019dc169-5555-7000-a000-000000000777';
      await api.respond('GET', '/api/v1/servers', {
        json: { items: [{ id: serverId, display_name: LONG_SERVER }] },
      });
      await api.respond('GET', '/api/v1/chat/messages', {
        json: {
          items: [
            {
              id: 1,
              serverId,
              scope: 'ChatAll',
              message: LONG_WORD,
              source: 'rcon',
              isFlagged: false,
              teamId: 1,
              squadId: null,
              sentAt: '2026-10-26T12:00:00.000Z',
              player: { id: '019dc169-5555-7000-a000-000000000888', nickname: LONG_NICK },
            },
          ],
          next_cursor: null,
        },
      });
      await page.setViewportSize({ width, height: LAPTOP.height });
      await page.goto('/chat');
      await expect(page.getByRole('table', { name: 'Сообщения чата' })).toBeVisible();
      await expectFitsWindow(page);
    });
  }

  test('phone: the dashboard activity table does not widen the page grid', async ({ panel }) => {
    const { page, api } = panel;
    await api.respond('GET', '/api/v1/audit', {
      json: {
        items: Array.from({ length: 5 }, (_, i) => ({
          id: `a${i}`,
          created_at: '2026-10-26T12:00:00.000Z',
          actor_kind: 'player',
          action_type: 'server.log_source.update',
          target_type: 'server',
          target_id: '019dc169-5555-7000-a000-000000000777',
          status_code: 200,
        })),
      },
    });
    await page.setViewportSize(PHONE);
    await page.goto('/dashboard');
    // The rows, not the heading: the page only widened once the table had content.
    await expect(page.getByText('server.log_source.update').first()).toBeVisible();
    await expectFitsWindow(page);
  });

  test('phone: the reports status tabs scroll inside themselves', async ({ panel }) => {
    const { page } = panel;
    await page.setViewportSize(PHONE);
    await page.goto('/reports');
    await expect(page.getByRole('tablist').first()).toBeVisible();
    await expectFitsWindow(page);
  });

  for (const width of [PHONE.width, 800]) {
    test(`${width} px: a table with a minimum width scrolls inside its wrapper`, async ({
      panel,
    }) => {
      const { page, api } = panel;
      await api.respond('GET', '/api/v1/leaderboards', {
        json: {
          metric: 'online',
          period: 'alltime',
          period_start: '2026-01-01',
          season: null,
          server_id: null,
          available: true,
          combat_available: true,
          total_rows: 1,
          total_pages: 1,
          rows: [
            {
              rank: 1,
              player_id: '019dc169-5555-7000-a000-000000000999',
              current_name: LONG_NICK,
              steam_id64: '76561190000000001',
              eos_id: null,
              metric_value: 3600,
              secondary: {
                online_seconds: 3600,
                seeding_seconds: 0,
                kills: 1,
                deaths: 1,
                revives: 0,
                teamkills: 0,
                kd: 1,
                matches_played: 1,
              },
            },
          ],
        },
      });
      await page.setViewportSize({ width, height: PHONE.height });
      await page.goto('/leaderboards');
      await expect(page.getByRole('table', { name: 'Лидерборд' })).toBeVisible();
      await expectFitsWindow(page);
    });
  }
});
