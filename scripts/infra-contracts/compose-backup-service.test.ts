import { describe, expect, it } from 'vitest';
import { composeService, DEPLOYMENTS, environmentOf, listOf } from './compose-model';

// Regression guard against silent drift of the INFRA-8 backup service: it must
// keep backing up the LOGICAL dumps (pg_dump + redis-cli --rdb) rather than the
// raw data directories, on every deployment.

describe.each(DEPLOYMENTS)('%s backup service (INFRA-8)', (file) => {
  const backup = composeService(file, 'backup');
  const environment = environmentOf(backup);

  it('is gated behind the `backup` profile', () => {
    expect(backup.profiles).toEqual(['backup']);
  });

  it('builds the custom restic image (pg_dump/redis-cli tooling)', () => {
    expect(backup.build).toMatchObject({ dockerfile: 'docker/restic.Dockerfile' });
    expect(backup.image).toBe('squad-panel/restic:latest');
  });

  it('dumps Postgres and Redis via PRE_COMMANDS', () => {
    expect(environment.PRE_COMMANDS).toMatch(/pg_dump[^\n]*-Fc[^\n]*\/data\/postgres\/admin\.dump/);
    expect(environment.PRE_COMMANDS).toMatch(/redis-cli[^\n]*--rdb[^\n]*\/data\/redis\/dump\.rdb/);
  });

  it('writes the dumps owner-only, tightening a staging tree left by an older release', () => {
    const lines = (environment.PRE_COMMANDS ?? '').split('\n').map((line) => line.trim());
    expect(lines[0]).toBe('umask 077');
    const chmodDirsAt = lines.indexOf('chmod 0700 /data /data/postgres /data/redis');
    expect(chmodDirsAt).toBeGreaterThan(0);
    expect(chmodDirsAt).toBeLessThan(lines.findIndex((line) => line.includes('pg_dump')));
    expect(lines).toContain('chmod 0600 /data/postgres/admin.dump /data/redis/dump.rdb');
  });

  it('backs up the dump staging dir, not the raw data volumes', () => {
    expect(environment.RESTIC_BACKUP_SOURCES).toBe('/data /media');
    const volumes = listOf(backup, 'volumes');
    expect(volumes).toContain('backup_dump:/data');
    expect(volumes.join('\n')).not.toMatch(/postgres|redis/);
  });

  it('waits for postgres and redis to be healthy', () => {
    expect(backup.depends_on).toEqual({
      postgres: { condition: 'service_healthy' },
      redis: { condition: 'service_healthy' },
    });
  });
});
