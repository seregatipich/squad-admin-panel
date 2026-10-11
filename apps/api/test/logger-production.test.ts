import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildLogger } from '../src/lib/logger.js';

/**
 * `buildLogger` writes to stdout (not pino-pretty) when `NODE_ENV=production`,
 * and that is the branch the deployed API runs. Every line that reaches
 * stdout must already be redacted and have connection-string passwords and
 * Discord webhook tokens masked by the stream wrapper.
 */

const WEBHOOK_TOKEN = 'Th1s_Is-A_FakeToken_ForTests_00112233445566778899aabbccddeeff';

let stdoutLines: string[];

beforeEach(() => {
  stdoutLines = [];
  vi.stubEnv('NODE_ENV', 'production');
  vi.spyOn(process.stdout, 'write').mockImplementation(((chunk: string | Uint8Array) => {
    stdoutLines.push(String(chunk));
    return true;
  }) as typeof process.stdout.write);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe('buildLogger in production mode', () => {
  it('writes JSON lines to stdout instead of the pretty transport', () => {
    const { logger } = buildLogger('info');

    logger.info({ marker: 'prod-line' }, 'hello');

    const line = JSON.parse(stdoutLines.join(''));
    expect(line).toMatchObject({ service: 'api', msg: 'hello', marker: 'prod-line' });
  });

  it('redacts credential-bearing request fields before they reach stdout', () => {
    const { logger } = buildLogger('info');

    logger.info(
      {
        req: {
          headers: {
            cookie: 'sid=cookie-secret',
            authorization: 'Bearer bearer-secret',
            'x-api-key': 'api-key-secret',
          },
          body: { token: 'body-token-secret', password: 'body-password-secret' },
        },
        rcon_password: 'rcon-secret',
        server: { license_key: 'license-secret' },
      },
      'request',
    );

    const out = stdoutLines.join('');
    for (const secret of [
      'cookie-secret',
      'bearer-secret',
      'api-key-secret',
      'body-token-secret',
      'body-password-secret',
      'rcon-secret',
      'license-secret',
    ]) {
      expect(out).not.toContain(secret);
    }
    expect(out).toContain('[redacted]');
  });

  it('masks connection-string passwords and Discord webhook tokens in stdout lines', () => {
    const { logger } = buildLogger('info');

    logger.error(
      {
        err: new Error(
          'connect failed: postgres://panel:hunter2-pw@db:5432/panel ' +
            `https://discord.com/api/webhooks/112233445566778899/${WEBHOOK_TOKEN}`,
        ),
      },
      'dependency failed',
    );

    const out = stdoutLines.join('');
    expect(out).not.toContain('hunter2-pw');
    expect(out).not.toContain(WEBHOOK_TOKEN);
    expect(out).toContain('postgres://panel:[redacted]@db:5432/panel');
  });
});
