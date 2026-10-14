import path from 'node:path';
import Redis from 'ioredis';
import { workerContract } from '../_shared/contract.js';

workerContract({
  name: 'leaderboard-aggregator',
  entryPath: path.resolve(import.meta.dirname, '../../dist/leaderboard-aggregator/index.js'),
  expectedHeartbeatKey: 'worker:heartbeat:leaderboard-aggregator',
  createRedis: (url) => new Redis(url, { maxRetriesPerRequest: null }),
});
