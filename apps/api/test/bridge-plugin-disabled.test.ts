/**
 * An api whose BRIDGE_SOCKET resolved to the disabled path (unset outside
 * production, #209) says so at startup and cannot reach any bridge.
 */
import { BRIDGE_SOCKET_DISABLED } from '@squad/shared-config';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';
import bridgePlugin from '../src/plugins/bridge.js';

let app: FastifyInstance | undefined;

afterEach(async () => {
  await app?.close();
  app = undefined;
});

async function appWithSocket(socket: string) {
  const instance = Fastify();
  app = instance;
  const warn = vi.spyOn(instance.log, 'warn');
  await instance.register(bridgePlugin, {
    config: { BRIDGE_SOCKET: socket, NODE_ENV: 'development' } as never,
  });
  await instance.ready();
  return { instance, warn };
}

describe('bridge plugin with the disabled socket (#209)', () => {
  it('logs that the host bridge is disabled and fails every call without connecting', async () => {
    const { instance, warn } = await appWithSocket(BRIDGE_SOCKET_DISABLED);

    expect(warn).toHaveBeenCalledWith(
      { node_env: 'development' },
      expect.stringContaining('host bridge disabled'),
    );
    await expect(instance.bridge.ping()).rejects.toThrow(/ENOTDIR/);
  });

  it('stays quiet for an explicitly configured socket', async () => {
    const { warn } = await appWithSocket('/tmp/panel-test-explicit.sock');

    expect(warn).not.toHaveBeenCalledWith(
      expect.anything(),
      expect.stringContaining('host bridge disabled'),
    );
  });
});
