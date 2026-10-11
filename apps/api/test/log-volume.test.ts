import { Writable } from 'node:stream';
import Fastify from 'fastify';
import pino from 'pino';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  logQuietRouteFailure,
  QUIET_POLLING_ROUTES,
  quietPollingRouteLogs,
} from '../src/lib/logger.js';

/**
 * Log volume (perf plan, Phase 4 item 2): the dashboard's 4 s status polls and
 * the bridge heartbeat filled the API log, and every line is re-parsed and
 * XADDed to `panel:logs`. Polled routes lose their info-level request lines,
 * bridge RPC successes drop to debug; failures stay visible in both cases.
 */

const bridgeOptions = vi.hoisted(() => ({
  onLog: undefined as
    | ((msg: string, meta?: Record<string, unknown>, level?: 'debug' | 'warn') => void)
    | undefined,
}));

vi.mock('@squad/bridge-client', () => ({
  BridgeClient: class {
    constructor(options: { onLog?: typeof bridgeOptions.onLog }) {
      bridgeOptions.onLog = options.onLog;
    }
    on() {
      return this;
    }
    async close() {}
  },
}));

interface LogLine {
  level: number;
  msg: string;
  url?: string;
  statusCode?: number;
}

function captureLogger() {
  const lines: LogLine[] = [];
  const stream = new Writable({
    write(chunk, _enc, cb) {
      for (const line of String(chunk).split('\n')) {
        if (line) lines.push(JSON.parse(line) as LogLine);
      }
      cb();
    },
  });
  return { lines, logger: pino({ level: 'info' }, stream) };
}

const apps: Array<{ close: () => Promise<unknown> }> = [];
afterEach(async () => {
  for (const app of apps.splice(0)) await app.close();
});

describe('quiet polling route logs', () => {
  async function buildApp() {
    const { lines, logger } = captureLogger();
    const app = Fastify({ loggerInstance: logger });
    apps.push(app);
    app.addHook('onRoute', quietPollingRouteLogs);
    app.addHook('onResponse', logQuietRouteFailure);
    app.get('/api/v1/health/workers', async () => ({ items: [] }));
    app.get('/api/v1/servers/:id/roster', async (_req, reply) => reply.code(404).send({}));
    app.get('/api/v1/servers/:id/metrics', async () => ({ points: [] }));
    app.get('/api/v1/health/dependencies', async () => {
      throw new Error('redis down');
    });
    app.get('/api/v1/servers', async () => ({ items: [] }));
    app.get('/api/v1/audit', async () => ({ items: [] }));
    await app.ready();
    return { app, lines };
  }

  it('drops the request/response info lines of a polled status route', async () => {
    const { app, lines } = await buildApp();

    expect((await app.inject({ method: 'GET', url: '/api/v1/health/workers' })).statusCode).toBe(
      200,
    );

    expect(lines).toEqual([]);
  });

  it('drops the request lines of the polled server list, roster and metrics routes', async () => {
    const { app, lines } = await buildApp();
    const id = '019dbac8-ceb0-77ab-859b-bfa9a282ee2c';

    await app.inject({ method: 'GET', url: '/api/v1/servers' });
    await app.inject({ method: 'GET', url: `/api/v1/servers/${id}/metrics` });

    expect(lines).toEqual([]);
  });

  it('keeps one warn line for a polled route that answers 4xx or 5xx', async () => {
    const { app, lines } = await buildApp();
    const id = '019dbac8-ceb0-77ab-859b-bfa9a282ee2c';

    await app.inject({ method: 'GET', url: `/api/v1/servers/${id}/roster` });

    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({
      level: 40,
      msg: 'request failed',
      statusCode: 404,
      url: `/api/v1/servers/${id}/roster`,
    });
  });

  it('still logs a failing polled route', async () => {
    const { app, lines } = await buildApp();

    expect(
      (await app.inject({ method: 'GET', url: '/api/v1/health/dependencies' })).statusCode,
    ).toBe(500);

    expect(lines.some((line) => line.level >= 50)).toBe(true);
  });

  it('keeps the request lines of every other route', async () => {
    const { app, lines } = await buildApp();

    await app.inject({ method: 'GET', url: '/api/v1/audit' });

    expect(lines.map((line) => line.msg)).toEqual(['incoming request', 'request completed']);
  });

  it('leaves a route that sets its own log level, and non-GET methods, alone', () => {
    const own = { method: 'GET', url: '/api/v1/health/workers', logLevel: 'debug' };
    const post = { method: 'POST', url: '/api/v1/health/workers' } as {
      method: string;
      url: string;
      logLevel?: string;
    };
    quietPollingRouteLogs(own);
    quietPollingRouteLogs(post);
    expect(own.logLevel).toBe('debug');
    expect(post.logLevel).toBeUndefined();
  });

  it('names only routes the API defines', async () => {
    const { readdir, readFile } = await import('node:fs/promises');
    const sourceFiles = (await readdir(new URL('../src/', import.meta.url), { recursive: true }))
      .filter((file) => file.endsWith('.ts') && /^(routes|plugins)[\\/]/.test(file))
      .map((file) => new URL(`../src/${file}`, import.meta.url));
    const sources = await Promise.all(sourceFiles.map((file) => readFile(file, 'utf8')));
    for (const url of QUIET_POLLING_ROUTES) {
      expect(sources.some((source) => source.includes(`'${url}'`))).toBe(true);
    }
  });
});

describe('bridge plugin log levels', () => {
  it('logs RPC successes at debug, failures at warn, other lines at info', async () => {
    const { lines, logger } = captureLogger();
    logger.level = 'debug';
    const app = Fastify({ loggerInstance: logger });
    apps.push(app);
    const bridgePlugin = (await import('../src/plugins/bridge.js')).default;
    await app.register(bridgePlugin, { config: { BRIDGE_SOCKET: '/dev/null' } as never });
    await app.ready();

    bridgeOptions.onLog?.('rpc ping 3ms ok', { method: 'ping' }, 'debug');
    bridgeOptions.onLog?.('rpc ping 3ms err: boom', { method: 'ping' }, 'warn');
    bridgeOptions.onLog?.('bridge connected', {});

    expect(lines.map((line) => [line.level, line.msg])).toEqual([
      [20, 'rpc ping 3ms ok'],
      [40, 'rpc ping 3ms err: boom'],
      [30, 'bridge connected'],
    ]);
  });
});
