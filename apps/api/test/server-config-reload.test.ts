import type { FastifyInstance } from 'fastify';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const worker = vi.hoisted(() => ({ outcome: {} as unknown }));
vi.mock('../src/lib/rcon-worker-command.js', () => ({
  sendRconCommandViaWorker: vi.fn(async () => worker.outcome),
}));

const { reloadServerConfig } = await import('../src/lib/server-configs/reload.js');

/** A FastifyInstance with only what `reloadServerConfig` reads before any direct RCON send. */
function appWith(server: { status: string } | undefined, credentials?: object): FastifyInstance {
  return {
    redis: {},
    db: {
      query: {
        servers: { findFirst: async () => server },
        serverCredentials: { findFirst: async () => credentials },
      },
    },
  } as unknown as FastifyInstance;
}

describe('reloadServerConfig without a reachable reload', () => {
  beforeEach(() => {
    worker.outcome = { attempted: false, reason: 'worker_not_connected' };
  });

  it('reports an unknown server as not running', async () => {
    await expect(reloadServerConfig(appWith(undefined), 'srv-1')).resolves.toEqual({
      applied: false,
      reason: 'not_running',
      detail: 'unknown',
    });
  });

  it('names the worker reason when a failed worker command carries no detail', async () => {
    worker.outcome = {
      attempted: true,
      ok: false,
      requestId: 'req-1',
      reason: 'timeout',
      stage: 'indeterminate',
      via: 'worker-rcon',
    };
    await expect(reloadServerConfig(appWith({ status: 'running' }), 'srv-1')).resolves.toEqual({
      applied: false,
      reason: 'rcon_failed',
      detail: 'timeout',
    });
  });

  it('opens no direct connection while an operator paused the panel RCON', async () => {
    worker.outcome = { attempted: false, reason: 'rcon_paused' };
    await expect(reloadServerConfig(appWith({ status: 'running' }), 'srv-1')).resolves.toEqual({
      applied: false,
      reason: 'rcon_failed',
      detail: 'rcon_paused',
    });
  });

  it('reports a server without an RCON password as having no credentials', async () => {
    await expect(
      reloadServerConfig(appWith({ status: 'starting' }, { rconPasswordEncrypted: null }), 'srv-1'),
    ).resolves.toEqual({ applied: false, reason: 'no_credentials' });
  });
});
