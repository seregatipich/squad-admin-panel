import path from 'node:path';
import Redis from 'ioredis';
import { workerContract } from '../_shared/contract.js';

workerContract({
  name: 'clan-priority-expirer',
  entryPath: path.resolve(import.meta.dirname, '../../dist/clan-priority-expirer/index.js'),
  expectedHeartbeatKey: 'worker:heartbeat:clan-priority-expirer',
  createRedis: (url) => new Redis(url, { maxRetriesPerRequest: null }),
});
