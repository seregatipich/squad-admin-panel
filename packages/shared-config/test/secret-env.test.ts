import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { readSecretEnv, SECRET_ENV_NAMES } from '../src/secret-env.js';

describe('readSecretEnv', () => {
  const directory = mkdtempSync(path.join(tmpdir(), 'squad-secret-env-'));
  afterAll(() => rmSync(directory, { recursive: true, force: true }));
  const file = (name: string, content: string): string => {
    const target = path.join(directory, name);
    writeFileSync(target, content);
    return target;
  };

  it('reads the setting itself when no file is named', () => {
    expect(readSecretEnv('DATABASE_URL', { DATABASE_URL: 'postgres://inline' })).toBe(
      'postgres://inline',
    );
  });

  it('returns undefined when neither the setting nor a file is set', () => {
    expect(readSecretEnv('SESSION_SECRET', {})).toBeUndefined();
  });

  it('reads the value from the file for every listed setting', () => {
    for (const name of SECRET_ENV_NAMES) {
      const env = { [`${name}_FILE`]: file(name, `value-of-${name}`) };
      expect(readSecretEnv(name, env), name).toBe(`value-of-${name}`);
    }
  });

  it('keeps the characters of the value and drops the trailing newline of the file', () => {
    const value = 'redis://:p=a$s s"w\'o`rd\\@host:6379/0?x=1&y=2';
    const env = { REDIS_URL_FILE: file('special', `${value}\n`) };
    expect(readSecretEnv('REDIS_URL', env)).toBe(value);
  });

  it('drops every trailing newline of the file but keeps the ones inside the value', () => {
    const env = { SESSION_SECRET_FILE: file('multiline', 'first\nsecond\n\n\n') };
    expect(readSecretEnv('SESSION_SECRET', env)).toBe('first\nsecond');
  });

  it('does not write the value into the environment it reads', () => {
    const env: NodeJS.ProcessEnv = { SESSION_SECRET_FILE: file('session', 'from-file') };
    readSecretEnv('SESSION_SECRET', env);
    expect(env).toEqual({ SESSION_SECRET_FILE: env.SESSION_SECRET_FILE });
  });

  it('reads the setting when its file variable is blank', () => {
    expect(readSecretEnv('SESSION_SECRET', { SESSION_SECRET_FILE: '', SESSION_SECRET: 'x' })).toBe(
      'x',
    );
    expect(readSecretEnv('SESSION_SECRET', { SESSION_SECRET_FILE: '' })).toBeUndefined();
  });

  it('reads the file when the setting itself is blank', () => {
    const env = { SESSION_SECRET: '', SESSION_SECRET_FILE: file('blank', 'from-file') };
    expect(readSecretEnv('SESSION_SECRET', env)).toBe('from-file');
  });

  it('refuses the setting and its file together', () => {
    const env = { SESSION_SECRET: 'inline', SESSION_SECRET_FILE: file('both', 'from-file') };
    expect(() => readSecretEnv('SESSION_SECRET', env)).toThrow(
      'SESSION_SECRET and SESSION_SECRET_FILE are both set; set only one',
    );
  });

  it('refuses a file that is missing or unreadable', () => {
    const absent = path.join(directory, 'absent');
    expect(() => readSecretEnv('DATABASE_URL', { DATABASE_URL_FILE: absent })).toThrow(
      `DATABASE_URL_FILE=${absent} is not a readable file`,
    );
    expect(() => readSecretEnv('DATABASE_URL', { DATABASE_URL_FILE: absent })).toThrow(
      expect.objectContaining({ cause: expect.objectContaining({ code: 'ENOENT' }) }),
    );

    const locked = file('locked', 'x');
    chmodSync(locked, 0o000);
    // root reads any file; everyone else must be refused.
    if (process.getuid?.() !== 0) {
      expect(() => readSecretEnv('DATABASE_URL', { DATABASE_URL_FILE: locked })).toThrow(
        'is not a readable file',
      );
    }
  });
});
