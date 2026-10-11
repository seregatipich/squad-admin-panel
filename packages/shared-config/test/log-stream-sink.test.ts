import { afterEach, describe, expect, it, vi } from 'vitest';
import { LOG_SINK_MAX_PENDING_CHARS, redisSinkStream } from '../src/log-stream-sink.js';
import { defined } from './helpers/defined.js';

interface XaddCall {
  stream: string;
  args: unknown[];
}

function fakeRedis(): { calls: XaddCall[]; xadd: (...a: unknown[]) => Promise<string> } {
  const calls: XaddCall[] = [];
  return {
    calls,
    xadd: async (...args: unknown[]) => {
      const [stream, ...rest] = args;
      calls.push({ stream: String(stream), args: rest });
      return '0-0';
    },
  };
}

describe('redisSinkStream', () => {
  it('encodes a pino info line into XADD fields', async () => {
    const r = fakeRedis();
    const stream = redisSinkStream({ redis: r as never, defaultSource: 'api' });
    stream.write(`${JSON.stringify({ level: 30, msg: 'rate-limit', extra: 1 })}\n`);
    stream.end();
    await new Promise<void>((resolve) => stream.on('finish', resolve));
    expect(r.calls).toHaveLength(1);
    expect(defined(r.calls[0]).stream).toBe('panel:logs');
    const flat = defined(r.calls[0]).args.flat();
    expect(flat).toContain('MAXLEN');
    expect(flat).toContain('100000');
    expect(flat).toContain('*');
    expect(flat).toContain('A');
    expect(flat).toContain('I');
    expect(flat).toContain('rate-limit');
  });

  it('routes to a per-record source if "src" field is set in the log', async () => {
    const r = fakeRedis();
    const stream = redisSinkStream({ redis: r as never, defaultSource: 'api' });
    stream.write(`${JSON.stringify({ level: 40, msg: 'down', src: 'bridge' })}\n`);
    stream.end();
    await new Promise<void>((resolve) => stream.on('finish', resolve));
    const flat = defined(r.calls[0]).args.flat();
    expect(flat).toContain('B');
  });

  it('routes "config-sync" src to its own code instead of falling back to defaultSource', async () => {
    const r = fakeRedis();
    const stream = redisSinkStream({ redis: r as never, defaultSource: 'api' });
    stream.write(`${JSON.stringify({ level: 30, msg: 'synced', src: 'config-sync' })}\n`);
    stream.end();
    await new Promise<void>((resolve) => stream.on('finish', resolve));
    const flat = defined(r.calls[0]).args.flat();
    expect(flat).not.toContain('A');
  });

  it('attaches serverId from log payload', async () => {
    const r = fakeRedis();
    const stream = redisSinkStream({ redis: r as never, defaultSource: 'rcon' });
    stream.write(
      `${JSON.stringify({ level: 30, msg: 'auth ok', serverId: '01999999-9999-7999-8999-999999999999' })}\n`,
    );
    stream.end();
    await new Promise<void>((resolve) => stream.on('finish', resolve));
    const flat = defined(r.calls[0]).args.flat();
    expect(flat).toContain('01999999-9999-7999-8999-999999999999');
  });

  it('swallows redis errors without throwing', async () => {
    const xaddErr = vi.fn(async () => {
      throw new Error('boom');
    });
    const stream = redisSinkStream({
      redis: { xadd: xaddErr } as never,
      defaultSource: 'api',
    });
    stream.write(`${JSON.stringify({ level: 30, msg: 'x' })}\n`);
    stream.end();
    await new Promise<void>((resolve) => stream.on('finish', resolve));
    expect(xaddErr).toHaveBeenCalledTimes(1);
  });

  it('warns on stderr only for the first failed xadd of a sink', async () => {
    const stderrWrite = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    const stream = redisSinkStream({
      redis: {
        xadd: vi.fn(async () => {
          throw new Error('boom');
        }),
      } as never,
      defaultSource: 'api',
    });
    stream.write(`${JSON.stringify({ level: 30, msg: 'first' })}\n`);
    stream.write(`${JSON.stringify({ level: 30, msg: 'second' })}\n`);
    stream.end();
    await new Promise<void>((resolve) => stream.on('finish', resolve));
    expect(stderrWrite).toHaveBeenCalledTimes(1);
    stderrWrite.mockRestore();
  });

  describe('when the stderr warning about a failed xadd itself fails', () => {
    afterEach(() => {
      vi.restoreAllMocks();
    });

    function sinkWithBrokenRedisAndStderr() {
      vi.spyOn(process.stderr, 'write').mockImplementation(() => {
        throw new Error('stderr closed');
      });
      const errors: Error[] = [];
      const stream = redisSinkStream({
        redis: {
          xadd: vi.fn(async () => {
            throw new Error('boom');
          }),
        } as never,
        defaultSource: 'api',
      });
      stream.on('error', (err) => errors.push(err));
      return { stream, errors };
    }

    it('still completes the write of a terminated line', async () => {
      const { stream, errors } = sinkWithBrokenRedisAndStderr();
      stream.write(`${JSON.stringify({ level: 30, msg: 'x' })}\n`);
      stream.end();
      await new Promise<void>((resolve) => stream.on('finish', resolve));
      expect(errors).toEqual([]);
    });

    it('still completes the flush of a final line without a newline', async () => {
      const { stream, errors } = sinkWithBrokenRedisAndStderr();
      stream.write(JSON.stringify({ level: 30, msg: 'partial' }));
      stream.end();
      await new Promise<void>((resolve) => stream.on('finish', resolve));
      expect(errors).toEqual([]);
    });
  });

  it('skips lines below the configured minimum level', async () => {
    const r = fakeRedis();
    const stream = redisSinkStream({ redis: r as never, defaultSource: 'api', minLevel: 'warn' });
    stream.write(`${JSON.stringify({ level: 30, msg: 'info-line' })}\n`);
    stream.write(`${JSON.stringify({ level: 40, msg: 'warn-line' })}\n`);
    stream.end();
    await new Promise<void>((resolve) => stream.on('finish', resolve));
    expect(r.calls).toHaveLength(1);
    expect(defined(r.calls[0]).args.flat()).toContain('warn-line');
  });

  it('strips pino-http meta keys (req/res/responseTime/reqId/name) from ctx', async () => {
    const r = fakeRedis();
    const stream = redisSinkStream({ redis: r as never, defaultSource: 'api' });
    stream.write(
      `${JSON.stringify({
        level: 30,
        msg: 'request completed',
        reqId: 'req-abc',
        name: 'api',
        req: { method: 'GET', url: '/x', headers: { cookie: 'should-not-leak' } },
        res: { statusCode: 200 },
        responseTime: 12.3,
        keep: 'this',
      })}\n`,
    );
    stream.end();
    await new Promise<void>((resolve) => stream.on('finish', resolve));
    const flat = defined(r.calls[0]).args.flat() as string[];
    const cIdx = flat.indexOf('c');
    expect(cIdx).toBeGreaterThanOrEqual(0);
    const ctx = JSON.parse(defined(flat[cIdx + 1]));
    expect(ctx).toEqual({ keep: 'this' });
    expect(JSON.stringify(ctx)).not.toContain('should-not-leak');
  });

  it('skips empty lines without dispatching XADD', async () => {
    const r = fakeRedis();
    const stream = redisSinkStream({ redis: r as never, defaultSource: 'api' });
    stream.write('\n\n\n');
    stream.end();
    await new Promise<void>((resolve) => stream.on('finish', resolve));
    expect(r.calls).toHaveLength(0);
  });

  it('drops malformed JSON lines silently', async () => {
    const r = fakeRedis();
    const stream = redisSinkStream({ redis: r as never, defaultSource: 'api' });
    stream.write('{not-json}\n');
    stream.write(`${JSON.stringify({ level: 30, msg: 'good' })}\n`);
    stream.end();
    await new Promise<void>((resolve) => stream.on('finish', resolve));
    expect(r.calls).toHaveLength(1);
    expect(defined(r.calls[0]).args.flat()).toContain('good');
  });

  it('flushes a buffered final line that lacks a trailing newline', async () => {
    const r = fakeRedis();
    const stream = redisSinkStream({ redis: r as never, defaultSource: 'api' });
    stream.write(`${JSON.stringify({ level: 30, msg: 'partial' })}`);
    stream.end();
    await new Promise<void>((resolve) => stream.on('finish', resolve));
    expect(r.calls).toHaveLength(1);
    expect(defined(r.calls[0]).args.flat()).toContain('partial');
  });

  it('keeps level=60 (fatal) at error rank', async () => {
    const r = fakeRedis();
    const stream = redisSinkStream({ redis: r as never, defaultSource: 'api' });
    stream.write(`${JSON.stringify({ level: 60, msg: 'fatal' })}\n`);
    stream.end();
    await new Promise<void>((resolve) => stream.on('finish', resolve));
    expect(defined(r.calls[0]).args.flat()).toContain('E');
  });

  it('treats below-debug levels as debug', async () => {
    const r = fakeRedis();
    const stream = redisSinkStream({ redis: r as never, defaultSource: 'api' });
    stream.write(`${JSON.stringify({ level: 10, msg: 'trace' })}\n`);
    stream.end();
    await new Promise<void>((resolve) => stream.on('finish', resolve));
    expect(defined(r.calls[0]).args.flat()).toContain('D');
  });

  it('defaults non-numeric level fields to info(30)', async () => {
    const r = fakeRedis();
    const stream = redisSinkStream({ redis: r as never, defaultSource: 'api' });
    stream.write(`${JSON.stringify({ level: 'info', msg: 'hi' })}\n`);
    stream.end();
    await new Promise<void>((resolve) => stream.on('finish', resolve));
    expect(defined(r.calls[0]).args.flat()).toContain('I');
  });

  it('defaults missing msg to the empty string', async () => {
    const r = fakeRedis();
    const stream = redisSinkStream({ redis: r as never, defaultSource: 'api' });
    stream.write(`${JSON.stringify({ level: 30 })}\n`);
    stream.end();
    await new Promise<void>((resolve) => stream.on('finish', resolve));
    expect(r.calls).toHaveLength(1);
  });

  it('uses default source when "src" is not a recognised LogSource', async () => {
    const r = fakeRedis();
    const stream = redisSinkStream({ redis: r as never, defaultSource: 'api' });
    stream.write(`${JSON.stringify({ level: 30, msg: 'x', src: 'unknown' })}\n`);
    stream.end();
    await new Promise<void>((resolve) => stream.on('finish', resolve));
    expect(defined(r.calls[0]).args.flat()).toContain('A');
  });

  it('omits ctx when only pino-meta keys remain', async () => {
    const r = fakeRedis();
    const stream = redisSinkStream({ redis: r as never, defaultSource: 'api' });
    stream.write(
      `${JSON.stringify({ level: 30, msg: 'm', pid: 1, hostname: 'h', time: 0, v: 1 })}\n`,
    );
    stream.end();
    await new Promise<void>((resolve) => stream.on('finish', resolve));
    const flat = defined(r.calls[0]).args.flat() as string[];
    expect(flat).not.toContain('c');
  });

  it('serialises a non-Error redis xadd rejection by stringifying it', async () => {
    const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    const stream = redisSinkStream({
      redis: {
        xadd: vi.fn(async () => {
          throw 'string-failure';
        }),
      } as never,
      defaultSource: 'api',
    });
    stream.write(`${JSON.stringify({ level: 30, msg: 'x' })}\n`);
    stream.end();
    await new Promise<void>((resolve) => stream.on('finish', resolve));
    expect(stderr).toHaveBeenCalledWith('[log-stream-sink] redis xadd failed: string-failure\n');
    stderr.mockRestore();
  });

  it('drops an unterminated line past the pending-size cap, through to its newline', async () => {
    const r = fakeRedis();
    const stream = redisSinkStream({ redis: r as never, defaultSource: 'api' });
    stream.write(`{"level":30,"msg":"${'x'.repeat(LOG_SINK_MAX_PENDING_CHARS + 1)}`);
    stream.write('x'.repeat(1024));
    stream.write(`"}\n${JSON.stringify({ level: 30, msg: 'good' })}\n`);
    stream.end();
    await new Promise<void>((resolve) => stream.on('finish', resolve));
    expect(r.calls).toHaveLength(1);
    expect(defined(r.calls[0]).args.flat()).toContain('good');
  });

  it('ignores a line that parses to a JSON scalar instead of an object', async () => {
    const r = fakeRedis();
    const stream = redisSinkStream({ redis: r as never, defaultSource: 'api' });
    stream.write('1\n"text"\nnull\n[1]\n');
    stream.end();
    await new Promise<void>((resolve) => stream.on('finish', resolve));
    expect(r.calls).toHaveLength(0);
  });

  it('redacts secret-looking context keys at any depth and masks Discord webhook tokens', async () => {
    const r = fakeRedis();
    const stream = redisSinkStream({ redis: r as never, defaultSource: 'rcon' });
    stream.write(
      `${JSON.stringify({
        level: 50,
        msg: 'connect failed',
        rcon_password: 'hunter2',
        authorization: 'Bearer abc',
        nested: { apiKey: 'k-1', session_token: 't-1', cacheKey: 'players:1' },
        list: [{ cookie: 'sid=1' }, { key: 'raw' }],
        webhook: 'https://discord.com/api/webhooks/123/SeCrEt-ToKeN',
        attempt: 3,
      })}\n`,
    );
    stream.end();
    await new Promise<void>((resolve) => stream.on('finish', resolve));
    const args = defined(r.calls[0]).args;
    const ctx = JSON.parse(String(args[args.indexOf('c') + 1]));
    expect(ctx).toEqual({
      rcon_password: '[redacted]',
      authorization: '[redacted]',
      nested: { apiKey: '[redacted]', session_token: '[redacted]', cacheKey: 'players:1' },
      list: [{ cookie: '[redacted]' }, { key: '[redacted]' }],
      webhook: 'https://discord.com/api/webhooks/123/****',
      attempt: 3,
    });
    expect(JSON.stringify(args)).not.toMatch(/hunter2|Bearer abc|k-1|t-1|sid=1|SeCrEt/);
  });

  it('masks a connection-string password inside a message before it reaches Redis', async () => {
    const r = fakeRedis();
    const stream = redisSinkStream({ redis: r as never, defaultSource: 'api' });
    stream.write(
      `${JSON.stringify({ level: 50, msg: 'connect failed postgres://app:S3cr3t@db:5432/app', note: 'redis://:Pw9@cache' })}\n`,
    );
    stream.end();
    await new Promise<void>((resolve) => stream.on('finish', resolve));
    const args = JSON.stringify(defined(r.calls[0]).args);
    expect(args).not.toMatch(/S3cr3t|Pw9/);
    expect(args).toContain('postgres://app:[redacted]@db:5432/app');
  });

  it('end() with empty buffer does not call writeLine', async () => {
    const r = fakeRedis();
    const stream = redisSinkStream({ redis: r as never, defaultSource: 'api' });
    stream.end();
    await new Promise<void>((resolve) => stream.on('finish', resolve));
    expect(r.calls).toHaveLength(0);
  });

  it('uses per-instance error-warning latch (does not leak across sinks)', async () => {
    const errA = vi.fn(async () => {
      throw new Error('boom-A');
    });
    const errB = vi.fn(async () => {
      throw new Error('boom-B');
    });
    const sA = redisSinkStream({ redis: { xadd: errA } as never, defaultSource: 'api' });
    const sB = redisSinkStream({ redis: { xadd: errB } as never, defaultSource: 'api' });
    sA.write(`${JSON.stringify({ level: 30, msg: 'a' })}\n`);
    sA.end();
    sB.write(`${JSON.stringify({ level: 30, msg: 'b' })}\n`);
    sB.end();
    await Promise.all([
      new Promise<void>((resolve) => sA.on('finish', resolve)),
      new Promise<void>((resolve) => sB.on('finish', resolve)),
    ]);
    expect(errA).toHaveBeenCalledTimes(1);
    expect(errB).toHaveBeenCalledTimes(1);
  });
});
