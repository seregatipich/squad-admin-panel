import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  a2sStatus,
  SERVER_MEMORY_MB_MAX,
  SERVER_MEMORY_MB_MIN,
  SERVER_PIDS_LIMIT_MAX,
  SERVER_PIDS_LIMIT_MIN,
  serverPatch,
  serverSettingsUpdate,
} from '../src/server-settings.js';

describe('serverSettingsUpdate port uniqueness', () => {
  it('accepts distinct optional ports', () => {
    expect(
      serverSettingsUpdate.safeParse({
        game_port: 7787,
        query_port: 27_165,
        beacon_port: 15_000,
        rcon_port: 21_114,
      }).success,
    ).toBe(true);
  });

  it('rejects duplicate ports', () => {
    const result = serverSettingsUpdate.safeParse({ game_port: 7787, rcon_port: 7787 });

    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues).toContainEqual(
        expect.objectContaining({ message: 'Ports must be unique' }),
      );
    }
  });
});

describe('serverSettingsUpdate multihome (#52 finding 1170)', () => {
  it('accepts an IP literal and an explicit null', () => {
    expect(serverSettingsUpdate.safeParse({ multihome: '192.168.1.20' }).success).toBe(true);
    expect(serverSettingsUpdate.safeParse({ multihome: '::' }).success).toBe(true);
    expect(serverSettingsUpdate.safeParse({ multihome: null }).success).toBe(true);
  });

  it('rejects anything that is not an IP literal', () => {
    for (const multihome of ['0.0.0.0 -SomeFlag', 'not-an-ip', '']) {
      expect(serverSettingsUpdate.safeParse({ multihome }).success, multihome).toBe(false);
    }
  });
});

describe('serverSettingsUpdate launch/resource knobs (#53)', () => {
  // #1186: none of these ever reached `docker run`, so accepting them told the
  // operator a limit was in force when the container ran unlimited.
  it.each([
    ['extra_args', '-log'],
    ['cpu_affinity', '0-3'],
    ['cpu_weight', 100],
    ['niceness', 5],
    ['io_weight', 100],
  ])('rejects the never-applied knob %s', (key, value) => {
    expect(serverSettingsUpdate.safeParse({ [key]: value }).success).toBe(false);
  });

  it('still accepts the unset value of each knob', () => {
    expect(
      serverSettingsUpdate.safeParse({
        extra_args: '',
        cpu_affinity: null,
        cpu_weight: null,
        niceness: null,
        memory_high_mb: null,
        memory_max_mb: null,
        io_weight: null,
      }).success,
    ).toBe(true);
  });
});

describe('resource limit bounds against the bridge (#157)', () => {
  it('match the bounds validate/server.go enforces', () => {
    const goSource = readFileSync(
      path.resolve(
        path.dirname(fileURLToPath(import.meta.url)),
        '../../../apps/bridge/internal/validate/server.go',
      ),
      'utf8',
    );
    const goInt = (name: string) =>
      Number(new RegExp(`\\b${name}\\s*=\\s*(\\d+)`).exec(goSource)?.[1]);
    expect(goInt('MinServerMemoryMB')).toBe(SERVER_MEMORY_MB_MIN);
    expect(goInt('MaxServerMemoryMB')).toBe(SERVER_MEMORY_MB_MAX);
    expect(goInt('MinServerPids')).toBe(SERVER_PIDS_LIMIT_MIN);
    expect(goInt('MaxServerPids')).toBe(SERVER_PIDS_LIMIT_MAX);
  });
});

describe('serverSettingsUpdate resource limits (#157)', () => {
  it('accepts limits inside the bounds and null (unlimited)', () => {
    expect(
      serverSettingsUpdate.safeParse({
        memory_max_mb: SERVER_MEMORY_MB_MAX,
        memory_high_mb: SERVER_MEMORY_MB_MIN,
        pids_limit: SERVER_PIDS_LIMIT_MIN,
      }).success,
    ).toBe(true);
    expect(
      serverSettingsUpdate.safeParse({
        memory_max_mb: null,
        memory_high_mb: null,
        pids_limit: null,
      }).success,
    ).toBe(true);
    expect(serverSettingsUpdate.safeParse({ pids_limit: SERVER_PIDS_LIMIT_MAX }).success).toBe(
      true,
    );
  });

  it.each([
    ['memory_max_mb', SERVER_MEMORY_MB_MIN - 1],
    ['memory_max_mb', SERVER_MEMORY_MB_MAX + 1],
    ['memory_max_mb', 1024.5],
    ['memory_max_mb', '8192'],
    ['memory_high_mb', 0],
    ['memory_high_mb', -1],
    ['pids_limit', SERVER_PIDS_LIMIT_MIN - 1],
    ['pids_limit', SERVER_PIDS_LIMIT_MAX + 1],
    ['pids_limit', 0],
  ])('rejects %s = %s', (key, value) => {
    expect(serverSettingsUpdate.safeParse({ [key]: value }).success).toBe(false);
  });

  it('rejects a soft limit above the hard limit sent together', () => {
    const result = serverSettingsUpdate.safeParse({ memory_high_mb: 8192, memory_max_mb: 4096 });

    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues).toContainEqual(
        expect.objectContaining({ path: ['memory_high_mb'] }),
      );
    }
    expect(
      serverSettingsUpdate.safeParse({ memory_high_mb: 4096, memory_max_mb: 4096 }).success,
    ).toBe(true);
  });
});

describe('serverPatch license pairing (SRV-6 #45)', () => {
  const incompleteMessages = (input: unknown): string[] => {
    const result = serverPatch.safeParse(input);
    return result.success ? [] : result.error.issues.map((i) => i.message);
  };

  it('accepts a full id+key pair', () => {
    expect(serverPatch.safeParse({ license_id: 'lic-1', license_key: 'k-secret' }).success).toBe(
      true,
    );
  });

  it('accepts a paired detach (both null) and a key-only detach', () => {
    expect(serverPatch.safeParse({ license_id: null, license_key: null }).success).toBe(true);
    expect(serverPatch.safeParse({ license_key: null }).success).toBe(true);
  });

  it('accepts an id-only edit (stored key untouched)', () => {
    expect(serverPatch.safeParse({ license_id: 'lic-2' }).success).toBe(true);
  });

  it('rejects a key without an id as license_incomplete', () => {
    expect(incompleteMessages({ license_key: 'k-secret' })).toContain('license_incomplete');
    expect(incompleteMessages({ license_id: null, license_key: 'k-secret' })).toContain(
      'license_incomplete',
    );
  });

  it('rejects clearing exactly one side as license_incomplete', () => {
    expect(incompleteMessages({ license_id: 'lic-1', license_key: null })).toContain(
      'license_incomplete',
    );
    expect(incompleteMessages({ license_id: null })).toContain('license_incomplete');
  });

  it('trims and rejects blank license values', () => {
    const parsed = serverPatch.safeParse({ license_id: '  lic-1  ', license_key: '  k  ' });
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.license_id).toBe('lic-1');
      expect(parsed.data.license_key).toBe('k');
    }
    expect(serverPatch.safeParse({ license_id: '   ', license_key: 'k' }).success).toBe(false);
  });
});

describe('a2sStatus (#127)', () => {
  const at = '2026-10-02T11:00:00.000Z';

  it('accepts an answered query with the time of the last success', () => {
    expect(
      a2sStatus.safeParse({ visible: true, players: 3, queried_at: at, last_success_at: at })
        .success,
    ).toBe(true);
  });

  it('accepts an unanswered query: visible null, a reason and the last success', () => {
    const parsed = a2sStatus.safeParse({
      visible: null,
      reason: 'timeout',
      queried_at: at,
      last_success_at: null,
    });
    expect(parsed.success).toBe(true);
  });

  it('still reads an entry of the previous worker, which has no last_success_at', () => {
    expect(a2sStatus.safeParse({ visible: false, reason: 'timeout', queried_at: at }).success).toBe(
      true,
    );
  });
});
