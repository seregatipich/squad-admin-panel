import path from 'node:path';
import Redis from 'ioredis';
import { workerContract } from '../_shared/contract.js';

const databaseUrl =
  process.env.DATABASE_URL ??
  `postgres://admin:${process.env.POSTGRES_PASSWORD ?? 'admin'}@127.0.0.1:5432/admin`;

workerContract({
  name: 'event-partition',
  entryPath: path.resolve(import.meta.dirname, '../../dist/event-partition/index.js'),
  expectedHeartbeatKey: 'worker:heartbeat:event-partition',
  createRedis: (url) => new Redis(url, { maxRetriesPerRequest: null }),
  envOverrides: { DATABASE_URL: databaseUrl },
});
