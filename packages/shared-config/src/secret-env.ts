import { readFileSync } from 'node:fs';

/**
 * The settings a service may receive as a file instead of a value.
 *
 * Only these are looked up as `<NAME>_FILE`, so an unrelated `*_FILE` variable of an application
 * is never interpreted as a secret path.
 */
export const SECRET_ENV_NAMES = [
  'DATABASE_URL',
  'REDIS_URL',
  'SIDECAR_REDIS_URL',
  'APP_ENCRYPTION_KEY',
  'SESSION_SECRET',
  'PANEL_DB_PASSWORD',
] as const;

export type SecretEnvName = (typeof SECRET_ENV_NAMES)[number];

/**
 * Reads a secret setting from `<NAME>`, or from the file `<NAME>_FILE` names.
 *
 * The stand mounts each secret as a Docker secret under `/run/secrets` and sets `<NAME>_FILE`, so
 * the value is in no process environment (`/proc/<pid>/environ`, `docker inspect`, a crash dump).
 * A deployment that sets `<NAME>` directly (an install, a process run by hand) is read unchanged.
 * The value is never written back into `env`. The trailing newline of the file is dropped, as the
 * official postgres and redis images do for their `*_FILE` variables.
 *
 * @param name - The setting to read.
 * @param env - Environment to read from; defaults to `process.env`.
 * @returns The value of `<NAME>`, the content of the file when `<NAME>_FILE` is set and not
 *   blank, or `undefined` when neither is set.
 * @throws Error when `<NAME>` and `<NAME>_FILE` are both set, or the file cannot be read.
 */
export function readSecretEnv(
  name: SecretEnvName,
  env: NodeJS.ProcessEnv = process.env,
): string | undefined {
  const file = env[`${name}_FILE`];
  if (!file) return env[name];
  if (env[name]) throw new Error(`${name} and ${name}_FILE are both set; set only one`);
  try {
    return readFileSync(file, 'utf8').replace(/\n+$/, '');
  } catch (err) {
    throw new Error(`${name}_FILE=${file} is not a readable file`, { cause: err });
  }
}
