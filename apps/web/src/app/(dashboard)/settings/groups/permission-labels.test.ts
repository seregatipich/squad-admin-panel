import { PERMISSIONS, type PermissionDef } from '@squad/shared-config/permissions';
import { describe, expect, it } from 'vitest';
import { permissionLabel } from './permission-labels';

describe('permissionLabel', () => {
  it('replaces English and raw-code labels with Russian ones', () => {
    expect(permissionLabel({ key: 'server:stop', label: 'Stop (graceful)' })).toBe(
      'Остановка сервера (штатная)',
    );
    expect(permissionLabel({ key: 'events:view', label: 'Game events log' })).toBe(
      'Журнал игровых событий',
    );
  });

  it('keeps the shared label when there is no override', () => {
    expect(permissionLabel({ key: 'server:view', label: 'Видеть серверы и их статус' })).toBe(
      'Видеть серверы и их статус',
    );
  });

  it('leaves no English UI words or raw codes in any panel permission label', () => {
    const allowed =
      /Admins\.cfg|SteamID|SteamCMD|Squad|Discord|Monaco|RCON|IP|API|CPU|RAM|Disk|Net|depot|bridge|kill|whitelist|\.cfg/g;
    for (const permission of PERMISSIONS as readonly PermissionDef[]) {
      const label = permissionLabel(permission);
      expect(label.replace(allowed, ''), permission.key).not.toMatch(/[A-Za-z]{3,}|_/);
    }
  });
});
