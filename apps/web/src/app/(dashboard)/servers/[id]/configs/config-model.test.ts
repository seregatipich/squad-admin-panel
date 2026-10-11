import { describe, expect, it } from 'vitest';
import { ApiError } from '@/lib/api';
import { describeConfigError, writeBlockedReason } from './config-model';

function apiError(status: number, body: unknown): ApiError {
  return new ApiError('/api/v1/servers/s/configs/Server.cfg', status, JSON.stringify(body));
}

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
    const text = describeConfigError(apiError(413, { code: 'FST_ERR_CTP_BODY_TOO_LARGE' }));
    expect(text).toContain('Файл слишком большой');
  });

  it('explains a failed request validation', () => {
    const text = describeConfigError(
      apiError(400, { statusCode: 400, code: 'FST_ERR_VALIDATION', message: 'body/content' }),
    );
    expect(text).toContain('Запрос отклонён проверкой данных');
  });

  it('keeps server errors free of the response body', () => {
    const text = describeConfigError(apiError(500, { error: 'internal_error', requestId: 'r1' }));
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
