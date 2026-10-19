import path from 'node:path';
import { BRIDGE_SOCKET_DISABLED } from '@squad/shared-config';
import Redis from 'ioredis';
import { workerContract } from '../_shared/contract.js';

const databaseUrl =
  process.env.DATABASE_URL ??
  `postgres://admin:${process.env.POSTGRES_PASSWORD ?? 'admin'}@127.0.0.1:5432/admin`;

workerContract({
  name: 'log-ingest',
  entryPath: path.resolve(import.meta.dirname, '../../dist/log-ingest/index.js'),
  expectedHeartbeatKey: 'worker:heartbeat:log-ingest',
  createRedis: (url) => new Redis(url, { maxRetriesPerRequest: null }),
  envOverrides: {
    DATABASE_URL: databaseUrl,
    BRIDGE_SOCKET: process.env.BRIDGE_SOCKET ?? BRIDGE_SOCKET_DISABLED,
  },
});
