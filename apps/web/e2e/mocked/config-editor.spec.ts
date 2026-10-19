import { createHash } from 'node:crypto';
import type { Page } from '@playwright/test';
import { expect, type PanelApi, SERVER_ID, serverDetail, test } from './fixtures';

const CONFIGS_PATH = `/api/v1/servers/${SERVER_ID}/configs`;
const SERVER_CFG_PATH = `${CONFIGS_PATH}/Server.cfg`;
const MOTD_CFG_PATH = `${CONFIGS_PATH}/MOTD.cfg`;

const BOM = '﻿';
/** Squad ships Server.cfg with a BOM and CRLF line breaks. */
const SERVER_CFG = `${BOM}[SquadName]\r\nServerName="Mocked"\r\nMaxPlayers=80\r\n`;
const MOTD_CFG = 'добро пожаловать\n';

const sha256 = (content: string) => createHash('sha256').update(content, 'utf8').digest('hex');

/** Serves the two files as a disk whose content tests can change underneath the editor. */
async function mountConfigs(page: Page, api: PanelApi, disk: Record<string, string>) {
  await api.respond('GET', `/api/v1/servers/${SERVER_ID}`, { json: serverDetail('running') });
  await api.respond('GET', `${CONFIGS_PATH}/drift`, { json: { items: [] } });
  await api.respond('GET', CONFIGS_PATH, () => ({
    json: {
      items: Object.entries(disk).map(([name, content]) => ({
        name,
        size: content.length,
        sha256: sha256(content),
        behavior: 'hot_reload',
        exists: true,
      })),
    },
  }));
  for (const name of Object.keys(disk)) {
    await api.respond('GET', `${CONFIGS_PATH}/${name}`, () => ({
      json: {
        name,
        content: disk[name] ?? '',
        sha256: sha256(disk[name] ?? ''),
        behavior: 'hot_reload',
      },
    }));
  }
  await page.goto(`/servers/${SERVER_ID}/configs`);
}

/** Opens a file from the list and waits for Monaco to hold its text. */
async function openFile(page: Page, name: string) {
  await page.getByRole('button', { name }).click();
  await expect(page.locator('.monaco-editor').first()).toBeVisible();
}

/** Arms editing and waits until Monaco really accepts keystrokes (its readOnly option lands a tick later). */
async function startEditing(page: Page) {
  await page.getByRole('button', { name: 'Изменить' }).click();
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (
            window as unknown as {
              monaco: {
                editor: {
                  getEditors: () => Array<{ getRawOptions: () => { readOnly?: boolean } }>;
                };
              };
            }
          ).monaco.editor
            .getEditors()[0]
            ?.getRawOptions().readOnly,
      ),
    )
    .toBe(false);
}

/**
 * Puts the caret at the end of the Monaco document and inserts `text` in one input event: key-by-key
 * typing races the controlled editor's value round trip (each keystroke re-renders the page).
 */
async function typeAtEnd(page: Page, text: string) {
  await page.locator('.monaco-editor .view-lines').first().click();
  await page.keyboard.press('Control+End');
  await page.keyboard.insertText(text);
}

test.describe('config editor (mocked API, real Monaco)', () => {
  test('правка одной строки файла с BOM и CRLF сохраняет BOM, CRLF и sha-основу', async ({
    panel,
  }) => {
    const { page, api } = panel;
    const disk: Record<string, string> = { 'Server.cfg': SERVER_CFG, 'MOTD.cfg': MOTD_CFG };
    await api.respond('PUT', SERVER_CFG_PATH, (call) => {
      const { content } = call.body as { content: string };
      disk['Server.cfg'] = content;
      return { json: { behavior: 'hot_reload', unchanged: false, sha256: sha256(content) } };
    });
    await mountConfigs(page, api, disk);

    await openFile(page, 'Server.cfg');
    await startEditing(page);
    await typeAtEnd(page, 'Extra=1');
    await expect(page.getByText('изменено')).toBeVisible();
    await page.getByRole('button', { name: 'Сохранить' }).click();

    await expect(page.getByText(/Сохранено/)).toBeVisible();
    const puts = api.callsTo('PUT', SERVER_CFG_PATH);
    expect(puts).toHaveLength(1);
    expect(puts[0]?.body).toMatchObject({
      content: `${SERVER_CFG}Extra=1`,
      base_sha256: sha256(SERVER_CFG),
    });
  });

  test('если вернуть текст как был, файл не считается изменённым и сохранить его нельзя', async ({
    panel,
  }) => {
    const { page, api } = panel;
    const disk: Record<string, string> = { 'Server.cfg': SERVER_CFG, 'MOTD.cfg': MOTD_CFG };
    await api.respond('PUT', SERVER_CFG_PATH, { json: { unchanged: false } });
    await mountConfigs(page, api, disk);

    await openFile(page, 'Server.cfg');
    await startEditing(page);
    await typeAtEnd(page, 'x');
    await expect(page.getByText('изменено')).toBeVisible();
    await page.keyboard.press('Backspace');

    await expect(page.getByText('изменено')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Сохранить' })).toBeDisabled();
    expect(api.callsTo('PUT', SERVER_CFG_PATH)).toHaveLength(0);
  });

  test('Monaco получает текст без BOM, а в модели остаётся CRLF', async ({ panel }) => {
    const { page, api } = panel;
    await mountConfigs(page, api, { 'Server.cfg': SERVER_CFG, 'MOTD.cfg': MOTD_CFG });

    await openFile(page, 'Server.cfg');

    const model = await page.evaluate(() => {
      const monaco = (
        window as unknown as {
          monaco: {
            editor: { getModels: () => Array<{ getValue: () => string; getEOL: () => string }> };
          };
        }
      ).monaco;
      const [first] = monaco.editor.getModels();
      return { value: first?.getValue(), eol: first?.getEOL() };
    });
    expect(model.value).toBe(SERVER_CFG.slice(BOM.length));
    expect(model.eol).toBe('\r\n');
  });

  test('смешанные переводы строк: предупреждение, сохранение только после подтверждения, весь файл в CRLF', async ({
    panel,
  }) => {
    const { page, api } = panel;
    const mixed = 'a=1\r\nb=2\r\nc=3\nd=4\r\n';
    const disk: Record<string, string> = { 'Server.cfg': mixed, 'MOTD.cfg': MOTD_CFG };
    await api.respond('PUT', SERVER_CFG_PATH, (call) => {
      const { content } = call.body as { content: string };
      return { json: { behavior: 'hot_reload', unchanged: false, sha256: sha256(content) } };
    });
    await mountConfigs(page, api, disk);

    await openFile(page, 'Server.cfg');
    await expect(page.getByText('В файле смешанные переводы строк')).toBeVisible();
    await expect(page.getByText(/При сохранении они будут приведены к CRLF/)).toBeVisible();
    await startEditing(page);
    await typeAtEnd(page, 'e=5');
    await expect(page.getByRole('button', { name: 'Сохранить' })).toBeDisabled();

    await page.getByRole('button', { name: 'Привести к CRLF' }).click();
    await page.getByRole('button', { name: 'Сохранить' }).click();

    await expect(page.getByText(/Сохранено/)).toBeVisible();
    expect(api.callsTo('PUT', SERVER_CFG_PATH)[0]?.body).toMatchObject({
      content: 'a=1\r\nb=2\r\nc=3\r\nd=4\r\ne=5',
      base_sha256: sha256(mixed),
    });
  });

  test('конфликт 409: баннер предлагает версию с диска, правки оператора остаются', async ({
    panel,
  }) => {
    const { page, api } = panel;
    const disk: Record<string, string> = { 'Server.cfg': SERVER_CFG, 'MOTD.cfg': MOTD_CFG };
    await api.respond('PUT', SERVER_CFG_PATH, () => {
      // Someone else edits the file between the editor's load and the save.
      disk['Server.cfg'] = `${BOM}[SquadName]\r\nServerName="Changed elsewhere"\r\n`;
      return {
        status: 409,
        json: { error: 'stale_base', current_sha256: sha256(disk['Server.cfg']) },
      };
    });
    await mountConfigs(page, api, disk);

    await openFile(page, 'Server.cfg');
    await startEditing(page);
    await typeAtEnd(page, 'Extra=1');
    await page.getByRole('button', { name: 'Сохранить' }).click();

    const banner = page.getByTestId('external-change-banner');
    await expect(banner).toContainText('Сохранение отклонено — файл изменён на диске');
    await expect(page.getByText('изменено')).toBeVisible();
    expect(api.callsTo('PUT', SERVER_CFG_PATH)).toHaveLength(1);

    // Loading the disk version asks first (there are unsaved edits), then replaces the text.
    await banner.getByRole('button', { name: 'Загрузить версию с диска' }).click();
    await page
      .getByRole('dialog', { name: 'Загрузить версию с диска?' })
      .getByRole('button', { name: 'Заменить мои правки версией с диска' })
      .click();
    await expect(banner).toBeHidden();
    await expect(page.getByText('Загружена новая версия с диска')).toBeVisible();
    await expect(page.getByText('изменено')).toHaveCount(0);
  });

  test('несохранённые правки: переход на другой файл спрашивает подтверждение', async ({
    panel,
  }) => {
    const { page, api } = panel;
    await mountConfigs(page, api, { 'Server.cfg': SERVER_CFG, 'MOTD.cfg': MOTD_CFG });

    await openFile(page, 'Server.cfg');
    await startEditing(page);
    await typeAtEnd(page, 'Extra=1');
    await expect(page.getByText('изменено')).toBeVisible();

    await page.getByRole('button', { name: 'MOTD.cfg' }).click();
    const dialog = page.getByRole('dialog', { name: 'Открыть другой файл?' });
    await expect(dialog).toContainText('несохранённые правки');

    // «Отмена»: the edit survives and the other file is not opened.
    await dialog.getByRole('button', { name: 'Отмена' }).last().click();
    await expect(dialog).toBeHidden();
    await expect(page.getByText('изменено')).toBeVisible();
    expect(api.callsTo('GET', MOTD_CFG_PATH)).toHaveLength(0);

    // Confirming drops the edit and opens the other file.
    await page.getByRole('button', { name: 'MOTD.cfg' }).click();
    await dialog.getByRole('button', { name: 'Открыть без сохранения' }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByText('изменено')).toHaveCount(0);
    await expect.poll(() => api.callsTo('GET', MOTD_CFG_PATH).length).toBeGreaterThan(0);
  });

  test('закрытие вкладки с несохранёнными правками перехватывается, без правок — нет', async ({
    panel,
  }) => {
    const { page, api } = panel;
    await mountConfigs(page, api, { 'Server.cfg': SERVER_CFG, 'MOTD.cfg': MOTD_CFG });
    const beforeUnloadIsBlocked = () =>
      page.evaluate(() => {
        const event = new Event('beforeunload', { cancelable: true });
        window.dispatchEvent(event);
        return event.defaultPrevented;
      });

    await openFile(page, 'Server.cfg');
    expect(await beforeUnloadIsBlocked()).toBe(false);

    await startEditing(page);
    await typeAtEnd(page, 'Extra=1');
    await expect(page.getByText('изменено')).toBeVisible();
    expect(await beforeUnloadIsBlocked()).toBe(true);
  });

  test('несохранённые правки: переход на другой раздел сервера спрашивает подтверждение', async ({
    panel,
  }) => {
    const { page, api } = panel;
    // `next dev` compiles a route on its first visit, which can take longer than the assertion
    // timeout; compiling the overview up front keeps the navigation check about the guard.
    await page.request.get(`/servers/${SERVER_ID}`, { timeout: 180_000 });
    await mountConfigs(page, api, { 'Server.cfg': SERVER_CFG, 'MOTD.cfg': MOTD_CFG });

    await openFile(page, 'Server.cfg');
    await startEditing(page);
    await typeAtEnd(page, 'Extra=1');
    await expect(page.getByText('изменено')).toBeVisible();

    await page
      .getByRole('navigation', { name: 'Разделы сервера' })
      .getByRole('link', { name: 'Обзор' })
      .click();
    const dialog = page.getByRole('dialog', { name: 'Уйти со страницы?' });
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: 'Отмена' }).last().click();
    await expect(page).toHaveURL(new RegExp(`/servers/${SERVER_ID}/configs\\?file=Server\\.cfg$`));
    await expect(page.getByText('изменено')).toBeVisible();

    await page
      .getByRole('navigation', { name: 'Разделы сервера' })
      .getByRole('link', { name: 'Обзор' })
      .click();
    await dialog.getByRole('button', { name: 'Уйти без сохранения' }).click();
    await expect(page).toHaveURL(new RegExp(`/servers/${SERVER_ID}$`));
  });

  test('«Показать изменения» открывает сравнение Monaco с правкой до сохранения', async ({
    panel,
  }) => {
    const { page, api } = panel;
    await mountConfigs(page, api, { 'Server.cfg': SERVER_CFG, 'MOTD.cfg': MOTD_CFG });

    await openFile(page, 'Server.cfg');
    await startEditing(page);
    await typeAtEnd(page, 'Extra=1');
    await page.getByRole('button', { name: 'Показать изменения' }).click();

    const diff = page.getByTestId('pending-changes-diff');
    await expect(diff.locator('.monaco-diff-editor')).toBeVisible();
    await expect(diff.locator('.modified-in-monaco-diff-editor')).toContainText('Extra=1');
    await page.getByRole('button', { name: 'К правке' }).click();
    await expect(diff).toBeHidden();
    await expect(page.getByText('изменено')).toBeVisible();
    expect(api.callsTo('PUT', SERVER_CFG_PATH)).toHaveLength(0);
  });
});

test.describe('config editor for an external server (mocked API)', () => {
  test('объясняет, что файлы внешнего сервера панели недоступны, и не показывает мёртвых кнопок', async ({
    panel,
  }) => {
    const { page, api } = panel;
    const detail = serverDetail('running');
    await api.respond('GET', `/api/v1/servers/${SERVER_ID}`, {
      json: { ...detail, server: { ...detail.server, runtime: 'external' } },
    });
    const external = {
      status: 409,
      json: { error: 'external_server', message: 'hosted outside the panel' },
    };
    await api.respond('GET', CONFIGS_PATH, external);
    await api.respond('GET', `${CONFIGS_PATH}/drift`, external);

    await page.goto(`/servers/${SERVER_ID}/configs`);

    await expect(page.getByText('Файлы этого сервера панели недоступны')).toBeVisible();
    await expect(page.getByText(/Сервер внешний/)).toBeVisible();
    await expect(page.getByRole('button', { name: 'Повторить' })).toHaveCount(0);
    await expect(page.getByText('Файл не выбран')).toHaveCount(0);
    await expect(page.locator('.monaco-editor')).toHaveCount(0);
  });
});
