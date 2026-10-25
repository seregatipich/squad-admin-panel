import { describe, expect, it } from 'vitest';
import {
  ALLOWED_CONFIG_FILES,
  BRIDGE_MAX_FRAME_BYTES,
  BRIDGE_METHOD_POLICY,
  BRIDGE_METHODS,
  BRIDGE_SOCKET_DEFAULT,
  BRIDGE_SOCKET_DISABLED,
  BRIDGE_STREAMING_METHODS,
  configFileClass,
  DEPOT_INIT_IMAGE,
  DEPOT_VOLUME_NAME,
  HOT_RELOAD_FILES,
  PANEL_CONFIGS_ROOT,
  PANEL_DATA_ROOT,
  PANEL_SAVED_ROOT,
  ROTATION_FILES,
  resolveBridgeSocket,
  SERVER_CONTAINER_PREFIX,
  SERVER_CONTAINER_REGEX,
  SERVER_IMAGE,
  SQUAD_APP_ID,
} from '../src/bridge-methods.js';

describe('bridge methods constants', () => {
  it('lists exactly the methods the bridge whitelists', () => {
    expect(BRIDGE_METHODS).toEqual([
      'ping',
      'host_info',
      'host_metrics',
      'file_read',
      'file_atomic_write',
      'directory_delete',
      'list_panel_dirs',
      'list_squad_containers',
      'ufw_rule',
      'container_run',
      'container_run_rnsquadjs',
      'container_start',
      'container_stop',
      'container_rm',
      'container_inspect',
      'container_inspect_batch',
      'container_stats',
      'container_stats_batch',
      'container_logs_follow',
      'depot_update',
      'docker_prune',
      'backup_snapshots',
      'backup_run',
      'backup_restore',
      'panel_disk_usage',
      'squad_log_retention_sweep',
      'squad_log_list',
      'file_read_stream',
      'host_agent_restart',
    ]);
  });

  // Regression for #45 (findings #1342, #400): these RPCs had no production
  // caller and only widened the root bridge's attack surface.
  it('does not allow the removed process_info, file_read_tail and file_write RPCs', () => {
    for (const removed of ['process_info', 'file_read_tail', 'file_write']) {
      expect(BRIDGE_METHODS as readonly string[]).not.toContain(removed);
    }
  });

  it('exposes the streaming subset that the multiplexer must serialize', () => {
    expect(BRIDGE_STREAMING_METHODS).toEqual([
      'container_logs_follow',
      'depot_update',
      'docker_prune',
      'backup_run',
      'backup_restore',
      'file_read_stream',
    ]);
    for (const m of BRIDGE_STREAMING_METHODS) {
      expect(BRIDGE_METHODS).toContain(m);
    }
  });

  it('has exactly one client policy per method', () => {
    expect(Object.keys(BRIDGE_METHOD_POLICY).sort()).toEqual([...BRIDGE_METHODS].sort());
  });

  it('marks the side-effecting methods whose timeout leaves the outcome unknown', () => {
    const outcomeUnknown = BRIDGE_METHODS.filter((m) => BRIDGE_METHOD_POLICY[m].outcomeUnknown);
    expect(outcomeUnknown).toEqual([
      'container_run',
      'container_run_rnsquadjs',
      'container_start',
      'container_stop',
      'container_rm',
      'depot_update',
      'docker_prune',
      'backup_run',
      'backup_restore',
      'squad_log_retention_sweep',
      'host_agent_restart',
    ]);
  });

  it('never retries a streaming or side-effecting method on a transport failure', () => {
    for (const method of BRIDGE_METHODS) {
      const policy = BRIDGE_METHOD_POLICY[method];
      if (policy.streaming || policy.outcomeUnknown) expect(policy.retry, method).toBe(false);
    }
  });

  it('retries the read-only batch methods and gives them a bounded timeout', () => {
    for (const method of ['container_inspect_batch', 'container_stats_batch'] as const) {
      expect(BRIDGE_METHOD_POLICY[method].retry, method).toBe(true);
      expect(BRIDGE_METHOD_POLICY[method].timeoutMs, method).toBeGreaterThan(0);
    }
  });

  it('exposes the bridge socket path the host daemon binds to', () => {
    expect(BRIDGE_SOCKET_DEFAULT).toBe('/run/panel-host-bridge/bridge.sock');
  });

  it('caps frames at 16 MiB to match the Go-side decoder limit', () => {
    expect(BRIDGE_MAX_FRAME_BYTES).toBe(16 * 1024 * 1024);
  });

  it('uses the Squad public dedicated-server SteamCMD app id', () => {
    expect(SQUAD_APP_ID).toBe(403_240);
  });

  it('roots panel state under /var/lib/squad-panel', () => {
    expect(PANEL_DATA_ROOT).toBe('/var/lib/squad-panel');
    expect(PANEL_CONFIGS_ROOT).toBe('/var/lib/squad-panel/configs');
    expect(PANEL_SAVED_ROOT).toBe('/var/lib/squad-panel/saved');
  });

  it('exposes the depot volume + image identifiers', () => {
    expect(DEPOT_VOLUME_NAME).toBe('squad-depot');
    expect(SERVER_IMAGE).toBe('squad-server:latest');
    expect(DEPOT_INIT_IMAGE).toBe('squad-panel/depot-init:latest');
  });

  it('matches a properly-named per-server container', () => {
    expect(SERVER_CONTAINER_PREFIX).toBe('squad-');
    expect(SERVER_CONTAINER_REGEX.test('squad-01999999-9999-7999-8999-999999999999')).toBe(true);
    expect(SERVER_CONTAINER_REGEX.test('squad-not-a-uuid')).toBe(false);
    expect(SERVER_CONTAINER_REGEX.test('postgres')).toBe(false);
  });
});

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

describe('resolveBridgeSocket (#209)', () => {
  it('returns the real socket only to a production process with nothing configured', () => {
    expect(resolveBridgeSocket(undefined, 'production')).toBe(BRIDGE_SOCKET_DEFAULT);
    expect(resolveBridgeSocket('  ', 'production')).toBe(BRIDGE_SOCKET_DEFAULT);
  });

  it.each(['development', 'test', undefined, ''])(
    'returns the disabled socket outside production (NODE_ENV=%s)',
    (nodeEnv) => {
      expect(resolveBridgeSocket(undefined, nodeEnv)).toBe(BRIDGE_SOCKET_DISABLED);
      expect(resolveBridgeSocket('', nodeEnv)).toBe(BRIDGE_SOCKET_DISABLED);
    },
  );

  it('keeps an explicitly configured socket in every environment', () => {
    expect(resolveBridgeSocket('/tmp/fake.sock', 'development')).toBe('/tmp/fake.sock');
    expect(resolveBridgeSocket(BRIDGE_SOCKET_DEFAULT, 'production')).toBe(BRIDGE_SOCKET_DEFAULT);
  });

  it('points the disabled socket under a character device, where no socket can exist', () => {
    expect(BRIDGE_SOCKET_DISABLED.startsWith('/dev/null/')).toBe(true);
  });
});
