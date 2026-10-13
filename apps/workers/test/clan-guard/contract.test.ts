import path from 'node:path';
import Redis from 'ioredis';
import { workerContract } from '../_shared/contract.js';

workerContract({
  name: 'clan-guard',
  entryPath: path.resolve(import.meta.dirname, '../../dist/clan-guard/index.js'),
  expectedHeartbeatKey: 'worker:heartbeat:clan-guard',
  createRedis: (url) => new Redis(url, { maxRetriesPerRequest: null }),
});
