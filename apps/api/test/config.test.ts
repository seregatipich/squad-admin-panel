import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const VALID_ENV: Record<string, string> = {
  NODE_ENV: 'test',
  DATABASE_URL: 'postgres://admin:pass@127.0.0.1:5432/admin',
  REDIS_URL: 'redis://127.0.0.1:6379/0',
  APP_ENCRYPTION_KEY: 'a'.repeat(32),
  SESSION_SECRET: 'b'.repeat(32),
  PANEL_PUBLIC_URL: 'https://admin.example.com',
};

describe('loadConfig', () => {
  let originalEnv: NodeJS.ProcessEnv;

  beforeEach(() => {
    originalEnv = { ...process.env };
  });

  afterEach(() => {
    for (const key of Object.keys(process.env)) {
      delete process.env[key];
    }
    Object.assign(process.env, originalEnv);
    vi.restoreAllMocks();
  });

  async function freshLoadConfig() {
    vi.resetModules();
    const mod = await import('../src/config.js');
    return mod.loadConfig;
  }

  it('returns parsed config with defaults when all required vars are set', async () => {
    Object.assign(process.env, VALID_ENV);
    const loadConfig = await freshLoadConfig();
    const cfg = loadConfig();
    expect(cfg.DATABASE_URL).toBe(VALID_ENV.DATABASE_URL);
    expect(cfg.REDIS_URL).toBe(VALID_ENV.REDIS_URL);
    expect(cfg.API_HOST).toBe('0.0.0.0');
    expect(cfg.API_PORT).toBe(3000);
    expect(cfg.LOG_LEVEL).toBe('info');
    expect(cfg.BRIDGE_SOCKET).toBe('/run/panel-host-bridge/bridge.sock');
  });

  it('respects overridden optional fields', async () => {
    Object.assign(process.env, {
      ...VALID_ENV,
      API_PORT: '4000',
      LOG_LEVEL: 'debug',
      BRIDGE_SOCKET: '/tmp/custom.sock',
    });
    const loadConfig = await freshLoadConfig();
    const cfg = loadConfig();
    expect(cfg.API_PORT).toBe(4000);
    expect(cfg.LOG_LEVEL).toBe('debug');
    expect(cfg.BRIDGE_SOCKET).toBe('/tmp/custom.sock');
  });

  it('calls process.exit(1) when a required variable is missing', async () => {
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => {
      throw new Error('process.exit called');
    });
    const envWithoutRequired = { ...VALID_ENV };
    delete envWithoutRequired.DATABASE_URL;

    for (const key of Object.keys(process.env)) {
      delete process.env[key];
    }
    Object.assign(process.env, envWithoutRequired);

    const loadConfig = await freshLoadConfig();
    expect(() => loadConfig()).toThrow('process.exit called');
    expect(exitSpy).toHaveBeenCalledWith(1);
  });

  it('calls process.exit(1) when DATABASE_URL is not a valid URL', async () => {
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => {
      throw new Error('process.exit called');
    });

    for (const key of Object.keys(process.env)) {
      delete process.env[key];
    }
    Object.assign(process.env, { ...VALID_ENV, DATABASE_URL: 'not-a-url' });

    const loadConfig = await freshLoadConfig();
    expect(() => loadConfig()).toThrow('process.exit called');
    expect(exitSpy).toHaveBeenCalledWith(1);
  });

  it('does not expose the removed COOKIE_SECURE / GLITCHTIP_DSN settings (#66)', async () => {
    // Cookies are always `Secure` (`__Host-` prefix); `COOKIE_SECURE=false` used to parse as
    // `true` via z.coerce.boolean() and was never read, so the setting is gone entirely.
    Object.assign(process.env, VALID_ENV, {
      COOKIE_SECURE: 'false',
      GLITCHTIP_DSN: 'https://x@y/1',
    });
    const loadConfig = await freshLoadConfig();
    const cfg = loadConfig() as Record<string, unknown>;
    expect(cfg).not.toHaveProperty('COOKIE_SECURE');
    expect(cfg).not.toHaveProperty('GLITCHTIP_DSN');
  });

  it('SESSION_TTL_SECONDS defaults to 21600 (6 h), the value compose and .env.example document', async () => {
    Object.assign(process.env, VALID_ENV);
    const loadConfig = await freshLoadConfig();
    const cfg = loadConfig();
    expect(cfg.SESSION_TTL_SECONDS).toBe(21600);
  });

  it('SESSION_ABSOLUTE_TTL_SECONDS defaults to 30 days and is overridable', async () => {
    Object.assign(process.env, VALID_ENV);
    const loadConfig = await freshLoadConfig();
    expect(loadConfig().SESSION_ABSOLUTE_TTL_SECONDS).toBe(30 * 24 * 60 * 60);

    process.env.SESSION_ABSOLUTE_TTL_SECONDS = '7200';
    expect((await freshLoadConfig())().SESSION_ABSOLUTE_TTL_SECONDS).toBe(7200);
  });

  /**
   * Regression for the 2026-07-28 production outage: compose passes
   * `BALANCER_WEBHOOK_SECRET: ${BALANCER_WEBHOOK_SECRET:-}`, which supplies an
   * empty string rather than leaving the variable unset. `.optional()` permits
   * `undefined`, not `''`, so `.min(32)` rejected it and the API refused to boot
   * in a restart loop. An unset optional secret and a blank one must mean the
   * same thing: the feature is off.
   */
  it('treats a blank optional webhook secret as unset rather than refusing to boot', async () => {
    const loadConfig = await freshLoadConfig();
    for (const key of Object.keys(process.env)) delete process.env[key];
    Object.assign(process.env, VALID_ENV, { BALANCER_WEBHOOK_SECRET: '' });

    const config = loadConfig();

    expect(config.BALANCER_WEBHOOK_SECRET).toBeUndefined();
  });

  it('still rejects a non-empty optional webhook secret that is too short', async () => {
    const loadConfig = await freshLoadConfig();
    for (const key of Object.keys(process.env)) delete process.env[key];
    Object.assign(process.env, VALID_ENV, { BALANCER_WEBHOOK_SECRET: 'too-short' });

    expect(() => loadConfig()).toThrow();
  });

  it('accepts a real optional webhook secret', async () => {
    const loadConfig = await freshLoadConfig();
    for (const key of Object.keys(process.env)) delete process.env[key];
    const secret = 'z'.repeat(32);
    Object.assign(process.env, VALID_ENV, { BALANCER_WEBHOOK_SECRET: secret });

    expect(loadConfig().BALANCER_WEBHOOK_SECRET).toBe(secret);
  });

  it('treats a blank PANEL_SETUP_TOKEN as unset and rejects a short one', async () => {
    const loadConfig = await freshLoadConfig();
    for (const key of Object.keys(process.env)) delete process.env[key];
    Object.assign(process.env, VALID_ENV, { PANEL_SETUP_TOKEN: '' });
    expect(loadConfig().PANEL_SETUP_TOKEN).toBeUndefined();

    process.env.PANEL_SETUP_TOKEN = 'short';
    expect(() => loadConfig()).toThrow();

    process.env.PANEL_SETUP_TOKEN = 'f'.repeat(64);
    expect(loadConfig().PANEL_SETUP_TOKEN).toBe('f'.repeat(64));
  });

  it('accepts a blank, false, numeric or listed TRUST_PROXY and refuses true and nonsense', async () => {
    const loadConfig = await freshLoadConfig();
    for (const key of Object.keys(process.env)) delete process.env[key];
    Object.assign(process.env, VALID_ENV);
    expect(loadConfig().TRUST_PROXY).toBeUndefined();

    for (const accepted of ['', 'false', '1', 'loopback,172.16.0.0/12']) {
      process.env.TRUST_PROXY = accepted;
      expect(() => loadConfig(), accepted).not.toThrow();
    }
    for (const refused of ['true', 'everyone']) {
      process.env.TRUST_PROXY = refused;
      expect(() => loadConfig(), refused).toThrow();
    }
  });

  it('accepts an HTTPS PANEL_PUBLIC_URL origin in production', async () => {
    Object.assign(process.env, VALID_ENV, { NODE_ENV: 'production' });
    const loadConfig = await freshLoadConfig();

    expect(loadConfig().PANEL_PUBLIC_URL).toBe(VALID_ENV.PANEL_PUBLIC_URL);
  });

  it.each([
    'http://panel.example',
    'https://panel.example/path',
    'https://user:pass@panel.example',
    'https://panel.example/?q=1',
  ])('rejects an unsafe production PANEL_PUBLIC_URL: %s', async (panelPublicUrl) => {
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => {
      throw new Error('process.exit called');
    });
    Object.assign(process.env, VALID_ENV, {
      NODE_ENV: 'production',
      PANEL_PUBLIC_URL: panelPublicUrl,
    });
    const loadConfig = await freshLoadConfig();

    expect(() => loadConfig()).toThrow('process.exit called');
    expect(exitSpy).toHaveBeenCalledWith(1);
  });

  it('allows a plain-HTTP PANEL_PUBLIC_URL outside production', async () => {
    Object.assign(process.env, VALID_ENV, { PANEL_PUBLIC_URL: 'http://localhost:3000' });
    const loadConfig = await freshLoadConfig();

    expect(loadConfig().PANEL_PUBLIC_URL).toBe('http://localhost:3000');
  });

  describe('host maintenance intervals (#85)', () => {
    it('defaults the orphan sweep to 5 min and the docker prune to 24 h', async () => {
      Object.assign(process.env, VALID_ENV);
      const cfg = (await freshLoadConfig())();
      expect(cfg.HOST_ORPHAN_SWEEP_INTERVAL_MS).toBe(5 * 60_000);
      expect(cfg.HOST_DOCKER_PRUNE_INTERVAL_MS).toBe(24 * 60 * 60_000);
    });

    it('treats a blank value as unset', async () => {
      Object.assign(process.env, VALID_ENV, {
        HOST_ORPHAN_SWEEP_INTERVAL_MS: '',
        HOST_DOCKER_PRUNE_INTERVAL_MS: ' ',
      });
      const cfg = (await freshLoadConfig())();
      expect(cfg.HOST_ORPHAN_SWEEP_INTERVAL_MS).toBe(5 * 60_000);
      expect(cfg.HOST_DOCKER_PRUNE_INTERVAL_MS).toBe(24 * 60 * 60_000);
    });

    it('accepts an explicit interval of at least one minute', async () => {
      Object.assign(process.env, VALID_ENV, { HOST_ORPHAN_SWEEP_INTERVAL_MS: '120000' });
      const cfg = (await freshLoadConfig())();
      expect(cfg.HOST_ORPHAN_SWEEP_INTERVAL_MS).toBe(120_000);
    });

    it.each([
      ['HOST_ORPHAN_SWEEP_INTERVAL_MS', '5m'],
      ['HOST_ORPHAN_SWEEP_INTERVAL_MS', '0'],
      ['HOST_DOCKER_PRUNE_INTERVAL_MS', '1000'],
      ['HOST_DOCKER_PRUNE_INTERVAL_MS', 'NaN'],
    ])('rejects %s=%s instead of spinning the timer every millisecond', async (key, value) => {
      const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => {
        throw new Error('process.exit called');
      });
      vi.spyOn(console, 'error').mockImplementation(() => undefined);
      Object.assign(process.env, VALID_ENV, { [key]: value });
      const loadConfig = await freshLoadConfig();
      expect(() => loadConfig()).toThrow('process.exit called');
      expect(exitSpy).toHaveBeenCalledWith(1);
    });
  });
});
