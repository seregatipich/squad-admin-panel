import path from 'node:path';
import Redis from 'ioredis';
import { workerContract } from '../_shared/contract.js';

workerContract({
  name: 'role-expirer',
  entryPath: path.resolve(import.meta.dirname, '../../dist/role-expirer/index.js'),
  expectedHeartbeatKey: 'worker:heartbeat:role-expirer',
  createRedis: (url) => new Redis(url, { maxRetriesPerRequest: null }),
});
