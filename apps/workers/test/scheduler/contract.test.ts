import path from 'node:path';
import { BRIDGE_SOCKET_DISABLED } from '@squad/shared-config';
import Redis from 'ioredis';
import { workerContract } from '../_shared/contract.js';

workerContract({
  name: 'scheduler',
  entryPath: path.resolve(import.meta.dirname, '../../dist/scheduler/index.js'),
  expectedHeartbeatKey: 'worker:heartbeat:scheduler',
  createRedis: (url) => new Redis(url, { maxRetriesPerRequest: null }),
  envOverrides: {
    // `DATABASE_URL` comes from the shared harness. Only the socket name needs
    // saying here: this worker reads PANEL_BRIDGE_SOCKET, not BRIDGE_SOCKET —
    // that is the name its docker-compose service sets.
    PANEL_BRIDGE_SOCKET: process.env.PANEL_BRIDGE_SOCKET ?? BRIDGE_SOCKET_DISABLED,
  },
});
