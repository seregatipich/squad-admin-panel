import { expect, SERVER_ID, SERVER_NAME, serverDetail, test } from './fixtures';

const DETAIL_PATH = `/api/v1/servers/${SERVER_ID}`;

test.describe('server stop / restart confirmation (mocked API)', () => {
  test.beforeEach(async ({ panel }) => {
    const { page, api } = panel;
    await api.respond('GET', DETAIL_PATH, serverDetailReply('running'));
    await page.goto(`/servers/${SERVER_ID}/settings`);
    await expect(page.getByRole('button', { name: 'Стоп', exact: true })).toBeEnabled();
  });

  test('«Стоп» сначала спрашивает, называет число игроков и шлёт POST только после подтверждения', async ({
    panel,
  }) => {
    const { page, api } = panel;
    let status = 'running';
    await api.respond('GET', DETAIL_PATH, () => serverDetailReply(status)());
    await api.respond('POST', `${DETAIL_PATH}/stop`, () => {
      status = 'stopped';
      return { json: { status: 'stopped' } };
    });

    await page.getByRole('button', { name: 'Стоп', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Остановить сервер' });
    await expect(dialog).toContainText(`Сервер «${SERVER_NAME}» будет остановлен.`);
    await expect(dialog).toContainText('игроков: 12');
    expect(api.callsTo('POST', `${DETAIL_PATH}/stop`)).toHaveLength(0);

    await dialog.getByRole('button', { name: 'Остановить', exact: true }).click();

    await expect(dialog).toBeHidden();
    await expect.poll(() => api.callsTo('POST', `${DETAIL_PATH}/stop`).length).toBe(1);
    // The refreshed snapshot says "stopped": Start is available again, Stop is not.
    await expect(page.getByRole('button', { name: 'Старт', exact: true })).toBeEnabled();
    await expect(page.getByRole('button', { name: 'Стоп', exact: true })).toBeDisabled();
  });

  test('«Отмена» в диалоге остановки закрывает его и ничего не отправляет', async ({ panel }) => {
    const { page, api } = panel;
    await api.respond('POST', `${DETAIL_PATH}/stop`, { json: {} });

    await page.getByRole('button', { name: 'Стоп', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Остановить сервер' });
    await dialog.getByRole('button', { name: 'Отмена' }).last().click();

    await expect(dialog).toBeHidden();
    await expect(page.getByRole('button', { name: 'Стоп', exact: true })).toBeEnabled();
    expect(api.callsTo('POST', `${DETAIL_PATH}/stop`)).toHaveLength(0);
  });

  test('«Рестарт» подтверждается отдельным диалогом и отправляет POST /restart', async ({
    panel,
  }) => {
    const { page, api } = panel;
    await api.respond('POST', `${DETAIL_PATH}/restart`, { json: { status: 'restarting' } });

    await page.getByRole('button', { name: 'Рестарт', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Перезапустить сервер' });
    await expect(dialog).toContainText('будет перезапущен');
    await dialog.getByRole('button', { name: 'Перезапустить', exact: true }).click();

    await expect(dialog).toBeHidden();
    await expect.poll(() => api.callsTo('POST', `${DETAIL_PATH}/restart`).length).toBe(1);
  });

  test('«Отмена» в диалоге рестарта не перезапускает сервер', async ({ panel }) => {
    const { page, api } = panel;
    await api.respond('POST', `${DETAIL_PATH}/restart`, { json: {} });

    await page.getByRole('button', { name: 'Рестарт', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Перезапустить сервер' });
    await dialog.getByRole('button', { name: 'Отмена' }).last().click();

    await expect(dialog).toBeHidden();
    expect(api.callsTo('POST', `${DETAIL_PATH}/restart`)).toHaveLength(0);
  });

  test('отказ API при остановке показывается понятной строкой, статус не меняется', async ({
    panel,
  }) => {
    const { page, api } = panel;
    await api.respond('POST', `${DETAIL_PATH}/stop`, {
      status: 409,
      json: { error: 'server_not_stoppable' },
    });

    await page.getByRole('button', { name: 'Стоп', exact: true }).click();
    await page
      .getByRole('dialog', { name: 'Остановить сервер' })
      .getByRole('button', { name: 'Остановить', exact: true })
      .click();

    await expect(
      page.getByText(
        'Не удалось выполнить «Стоп»: Сервер сейчас нельзя остановить: он не запущен.',
      ),
    ).toBeVisible();
    await expect(page.getByRole('button', { name: 'Стоп', exact: true })).toBeEnabled();
  });
});

function serverDetailReply(status: string) {
  return () => ({ json: { ...serverDetail(status, 12) } });
}
