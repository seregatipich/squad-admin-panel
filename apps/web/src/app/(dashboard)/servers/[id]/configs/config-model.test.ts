import { ALLOWED_CONFIG_FILES, GAME_WRITTEN_FILES } from '@squad/shared-config/bridge-methods';
import { describe, expect, it } from 'vitest';
import { ApiError } from '@/lib/api';
import { apiError } from '@/test-support';
import {
  confirmationText,
  decodeFile,
  describeConfigError,
  encodeFile,
  gameWrittenBlockedReason,
  mixedEolNotice,
  writeBlockedReason,
} from './config-model';

describe('describeConfigError', () => {
  it('names the missing permission instead of showing the raw 403 body', () => {
    const text = describeConfigError(
      apiError(403, { error: 'forbidden', required_permission: 'mod:ban_perm' }),
    );
    expect(text).toBe('Недостаточно прав: нужно право mod:ban_perm.');
  });

  it('explains a 403 without a JSON body', () => {
    const text = describeConfigError(new ApiError('/x', 403, ''));
    expect(text).toBe('Недостаточно прав для этого действия.');
  });

  it.each([
    ['stale_base', 409, 'Файл изменился на диске'],
    ['rcon_credentials_managed', 422, 'Password и Port в Rcon.cfg задаёт панель'],
    ['panel_managed_file', 400, 'Файл управляется панелью'],
    ['file_not_found', 404, 'Файла нет на диске.'],
    ['depot_default_unavailable', 422, 'Шаблон файла из поставки недоступен.'],
  ])('maps the API code %s to a Russian sentence', (code, status, expected) => {
    expect(describeConfigError(apiError(status, { error: code }))).toContain(expected);
  });

  it('explains a body over the request size limit', () => {
    const text = describeConfigError(apiError(413, { error: 'payload_too_large' }));
    expect(text).toContain('Файл слишком большой');
  });

  it('explains a failed request validation', () => {
    const text = describeConfigError(
      apiError(400, { error: 'validation_failed', message: 'body/content' }),
    );
    expect(text).toContain('Запрос отклонён проверкой данных');
  });

  it('keeps server errors free of the response body', () => {
    const text = describeConfigError(apiError(500, { error: 'internal_error', request_id: 'r1' }));
    expect(text).toBe('Ошибка сервера (HTTP 500). Повторите позже.');
  });

  it('falls back to the status for an unknown code', () => {
    expect(describeConfigError(apiError(418, { error: 'teapot' }))).toBe('HTTP 418');
  });

  it('shows the message of a non-HTTP failure', () => {
    expect(describeConfigError(new Error('network down'))).toBe('network down');
  });
});

describe('writeBlockedReason', () => {
  it('allows everything while the permissions are unknown', () => {
    expect(writeBlockedReason(undefined, 'Admins.cfg', 'edit')).toBeNull();
  });

  it('requires config:edit for editing and config:rollback for restoring', () => {
    expect(writeBlockedReason(['config:rollback'], 'Server.cfg', 'edit')).toContain('config:edit');
    expect(writeBlockedReason(['config:edit'], 'Server.cfg', 'rollback')).toContain(
      'config:rollback',
    );
    expect(writeBlockedReason(['config:edit'], 'Server.cfg', 'edit')).toBeNull();
  });

  it.each([
    ['Bans.cfg', 'mod:ban_perm'],
    ['RemoteBanListHosts.cfg', 'mod:ban_perm'],
    ['Admins.cfg', 'user:manage_roles'],
    ['RemoteAdminListHosts.cfg', 'user:manage_roles'],
  ])('also requires the file permission for %s', (name, permission) => {
    expect(writeBlockedReason(['config:edit', 'config:rollback'], name, 'edit')).toContain(
      permission,
    );
    expect(writeBlockedReason(['config:edit', 'config:rollback'], name, 'rollback')).toContain(
      permission,
    );
    expect(writeBlockedReason(['config:edit', permission], name, 'edit')).toBeNull();
  });
});

describe('decodeFile / encodeFile', () => {
  const BOM = '\uFEFF';

  it.each([
    ['LF', 'a=1\nb=2\n', 'LF', false],
    ['CRLF', 'a=1\r\nb=2\r\n', 'CRLF', false],
    ['a file without line breaks', 'a=1', 'LF', false],
    ['an empty file', '', 'LF', false],
  ] as const)('round-trips %s byte for byte', (_name, raw, eol, mixed) => {
    const { text, format } = decodeFile(raw);
    expect(format).toEqual({ hasBom: false, eol, mixed });
    expect(text).toBe(raw);
    expect(encodeFile(text, format)).toBe(raw);
  });

  it('strips the BOM from the editor text and puts it back on save', () => {
    const raw = `${BOM}[Server]\r\nName=x\r\n`;
    const { text, format } = decodeFile(raw);
    expect(format).toEqual({ hasBom: true, eol: 'CRLF', mixed: false });
    expect(text).toBe('[Server]\r\nName=x\r\n');
    expect(encodeFile(text, format)).toBe(raw);
  });

  it('treats a BOM-only file as an empty editor text', () => {
    const { text, format } = decodeFile(BOM);
    expect(text).toBe('');
    expect(format).toEqual({ hasBom: true, eol: 'LF', mixed: false });
    expect(encodeFile(text, format)).toBe(BOM);
  });

  it('keeps an edit to one line and nothing else', () => {
    const raw = `${BOM}a=1\r\nb=2\r\nc=3\r\n`;
    const { text, format } = decodeFile(raw);
    expect(encodeFile(text.replace('b=2', 'b=22'), format)).toBe(`${BOM}a=1\r\nb=22\r\nc=3\r\n`);
  });

  it('applies the original EOL to text that Monaco returned with another one', () => {
    const { format } = decodeFile('a\r\nb\r\n');
    expect(encodeFile('a\nb\nc', format)).toBe('a\r\nb\r\nc');
  });

  it('flags mixed endings and normalizes to the majority style', () => {
    const crlfMajority = decodeFile('a\r\nb\r\nc\nd');
    expect(crlfMajority.format).toEqual({ hasBom: false, eol: 'CRLF', mixed: true });
    expect(crlfMajority.text).toBe('a\r\nb\r\nc\r\nd');

    const lfMajority = decodeFile('a\nb\r\nc\nd');
    expect(lfMajority.format).toEqual({ hasBom: false, eol: 'LF', mixed: true });
    expect(lfMajority.text).toBe('a\nb\nc\nd');
  });

  it('picks LF when CRLF is exactly half of the line breaks', () => {
    expect(decodeFile('a\r\nb\nc').format.eol).toBe('LF');
  });

  it('counts a lone CR as a different line terminator', () => {
    const { text, format } = decodeFile('a\rb\nc');
    expect(format.mixed).toBe(true);
    expect(text).toBe('a\nb\nc');
  });

  it('keeps a BOM on a mixed file and names the target style in the notice', () => {
    const { format } = decodeFile(`${BOM}a\r\nb\r\nc\n`);
    expect(format).toEqual({ hasBom: true, eol: 'CRLF', mixed: true });
    expect(mixedEolNotice(format.eol).description).toContain('приведены к CRLF');
  });
});

describe('files the game writes to (#200)', () => {
  it('refuses whole-file overwrites of Bans.cfg with a reason that points to unban and accept', () => {
    const reason = gameWrittenBlockedReason('Bans.cfg');
    expect(reason).toContain('разбан');
    expect(reason).toContain('Принять');
  });

  it.each(ALLOWED_CONFIG_FILES)(
    'blocks %s exactly when the list shared with the API names it',
    (name) => {
      const listed = (GAME_WRITTEN_FILES as readonly string[]).includes(name);
      expect(gameWrittenBlockedReason(name) !== null).toBe(listed);
    },
  );

  it('leaves every other file overwritable', () => {
    expect(gameWrittenBlockedReason('Server.cfg')).toBeNull();
    expect(gameWrittenBlockedReason('RemoteBanListHosts.cfg')).toBeNull();
  });

  it('translates the API code game_written_file', () => {
    const text = describeConfigError(apiError(409, { error: 'game_written_file' }));
    expect(text).toContain('дописывает сама игра');
    expect(text).not.toContain('game_written_file');
  });

  it('tells the operator the disk bytes are kept in history before they are overwritten', () => {
    expect(confirmationText({ kind: 'drift', name: 'MOTD.cfg', action: 'revert' }).body).toContain(
      'сохранит их в историю',
    );
    expect(confirmationText({ kind: 'overwrite-disk-version' }).body).toContain(
      'сохранит их в историю',
    );
    expect(
      confirmationText({ kind: 'restore', versionId: 'v1', name: 'Server.cfg' }).body,
    ).not.toContain('восстановить будет нечем');
  });

  it('says the managed block of Admins.cfg is kept on restore, and only for that file', () => {
    const admins = confirmationText({ kind: 'restore', versionId: 'v1', name: 'Admins.cfg' });
    expect(admins.body).toContain('Блок панели');
    const other = confirmationText({ kind: 'restore', versionId: 'v1', name: 'Server.cfg' });
    expect(other.body).not.toContain('Блок панели');
  });
});
