import path from 'node:path';
import { BRIDGE_SOCKET_DISABLED } from '@squad/shared-config';
import Redis from 'ioredis';
import { workerContract } from '../_shared/contract.js';

workerContract({
  name: 'metrics-sampler',
  entryPath: path.resolve(import.meta.dirname, '../../dist/metrics-sampler/index.js'),
  expectedHeartbeatKey: 'worker:heartbeat:metrics-sampler',
  createRedis: (url) => new Redis(url, { maxRetriesPerRequest: null }),
  envOverrides: {
    BRIDGE_SOCKET: process.env.BRIDGE_SOCKET ?? BRIDGE_SOCKET_DISABLED,
  },
});
