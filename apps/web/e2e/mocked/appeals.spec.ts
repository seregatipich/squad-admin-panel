import { expect, test } from './fixtures';

const APPEAL_ID = '019dc169-8888-7000-a000-000000000888';
const APPEALS_PATH = '/api/v1/appeals';

type AppealStatus = 'pending' | 'in_review' | 'approved' | 'rejected';

function appeal(status: AppealStatus, overrides: Record<string, unknown> = {}) {
  return {
    id: APPEAL_ID,
    number: 41,
    status,
    steam_id64: '76561199000000888',
    body: 'Меня забанили по ошибке, я не использовал читы.',
    contact: null,
    decision_note: null,
    internal_note: null,
    created_at: '2026-04-20T10:00:00.000Z',
    updated_at: '2026-04-20T10:00:00.000Z',
    decided_at: status === 'approved' || status === 'rejected' ? '2026-04-20T11:00:00.000Z' : null,
    player: {
      id: '019dc169-9999-7000-a000-000000000999',
      name: 'Banned Trooper',
      steam_id64: null,
    },
    moderation_action: {
      id: '019dc169-aaaa-7000-a000-000000000aaa',
      action_type: 'ban',
      reason: 'читы',
      created_at: '2026-04-19T10:00:00.000Z',
      ban_length: '7d',
    },
    handler: status === 'approved' || status === 'rejected' ? { id: 'h1', name: 'Mod' } : null,
    ...overrides,
  };
}

function listOf(items: unknown[]) {
  return { json: { items, total: items.length, page: 1, page_size: 20 } };
}

test.describe('appeal decisions (mocked API)', () => {
  test('«Одобрить» отправляет решение с ответом заявителю и показывает заявку решённой', async ({
    panel,
  }) => {
    const { page, api } = panel;
    let current = appeal('pending');
    await api.respond('GET', APPEALS_PATH, () => listOf([current]));
    await api.respond('PATCH', `${APPEALS_PATH}/${APPEAL_ID}`, (call) => {
      const body = call.body as { status: AppealStatus; decision_note?: string };
      current = appeal(body.status, { decision_note: body.decision_note ?? null });
      return { json: { ok: true } };
    });

    await page.goto('/appeals');
    await expect(page.getByText('Меня забанили по ошибке')).toBeVisible();
    await page.getByLabel('Ответ заявителю').fill('Бан снят, приносим извинения');
    await page.getByRole('button', { name: 'Одобрить' }).click();

    await expect(page.getByText(/Решение от .*«Бан снят, приносим извинения»/)).toBeVisible();
    await expect(page.getByRole('button', { name: 'Одобрить' })).toHaveCount(0);
    expect(api.callsTo('PATCH', `${APPEALS_PATH}/${APPEAL_ID}`)).toHaveLength(1);
    expect(api.callsTo('PATCH', `${APPEALS_PATH}/${APPEAL_ID}`)[0]?.body).toEqual({
      status: 'approved',
      decision_note: 'Бан снят, приносим извинения',
    });
  });

  test('конфликт 409: другой модератор успел раньше — очередь обновляется, причина показана', async ({
    panel,
  }) => {
    const { page, api } = panel;
    let current = appeal('pending');
    await api.respond('GET', APPEALS_PATH, () => listOf([current]));
    await api.respond('PATCH', `${APPEALS_PATH}/${APPEAL_ID}`, () => {
      // The other moderator's decision is what the refreshed queue shows.
      current = appeal('rejected', { decision_note: 'Бан обоснован' });
      return { status: 409, json: { error: 'appeal_status_changed' } };
    });

    await page.goto('/appeals');
    await page.getByRole('button', { name: 'Одобрить' }).click();

    await expect(
      page.getByText('Статус заявки уже изменил другой модератор. Список обновлён.'),
    ).toBeVisible();
    await expect(page.getByText(/Решение от .*«Бан обоснован»/)).toBeVisible();
    await expect(page.getByRole('button', { name: 'Одобрить' })).toHaveCount(0);
    expect(api.callsTo('PATCH', `${APPEALS_PATH}/${APPEAL_ID}`)).toHaveLength(1);
  });

  test('«Отклонить» отправляет статус rejected', async ({ panel }) => {
    const { page, api } = panel;
    let current = appeal('pending');
    await api.respond('GET', APPEALS_PATH, () => listOf([current]));
    await api.respond('PATCH', `${APPEALS_PATH}/${APPEAL_ID}`, () => {
      current = appeal('rejected');
      return { json: { ok: true } };
    });

    await page.goto('/appeals');
    await page.getByRole('button', { name: 'Отклонить' }).click();

    await expect(page.getByText(/Решение от /)).toBeVisible();
    expect(api.callsTo('PATCH', `${APPEALS_PATH}/${APPEAL_ID}`)[0]?.body).toEqual({
      status: 'rejected',
    });
  });
});
