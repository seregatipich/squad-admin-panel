import path from 'node:path';
import Redis from 'ioredis';
import { workerContract } from '../_shared/contract.js';

workerContract({
  name: 'presence-daily',
  entryPath: path.resolve(import.meta.dirname, '../../dist/presence-daily/index.js'),
  expectedHeartbeatKey: 'worker:heartbeat:presence-daily',
  createRedis: (url) => new Redis(url, { maxRetriesPerRequest: null }),
});
