import { describe, expect, it } from 'vitest';
import {
  ALLOWED_CONFIG_FILES,
  configFileClass,
  HOT_RELOAD_FILES,
  ROTATION_FILES,
} from '../src/config-files.js';

describe('configFileClass', () => {
  it('classifies hot-reload files', () => {
    for (const f of HOT_RELOAD_FILES) {
      expect(configFileClass(f)).toBe('hot_reload');
    }
  });

  it('classifies rotation files', () => {
    for (const f of ROTATION_FILES) {
      expect(configFileClass(f)).toBe('rotation');
    }
  });

  it('classifies the files the game reads at match start as rotation, not hot_reload or requires_restart (#264)', () => {
    expect(configFileClass('Bans.cfg')).toBe('rotation');
    expect(configFileClass('RemoteBanListHosts.cfg')).toBe('rotation');
    expect(configFileClass('ServerMessages.cfg')).toBe('rotation');
  });

  it('keeps the admin files hot-reloaded', () => {
    expect([...HOT_RELOAD_FILES]).toEqual(['Admins.cfg', 'RemoteAdminListHosts.cfg']);
  });

  it('falls through to requires_restart for everything else', () => {
    expect(configFileClass('Server.cfg')).toBe('requires_restart');
    expect(configFileClass('Rcon.cfg')).toBe('requires_restart');
    expect(configFileClass('License.cfg')).toBe('requires_restart');
    expect(configFileClass('MOTD.cfg')).toBe('requires_restart');
    expect(configFileClass('CustomOptions.cfg')).toBe('requires_restart');
  });

  it('classifies every entry in ALLOWED_CONFIG_FILES exactly once', () => {
    for (const f of ALLOWED_CONFIG_FILES) {
      const c = configFileClass(f);
      expect(['hot_reload', 'rotation', 'requires_restart']).toContain(c);
    }
  });
});
