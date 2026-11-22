import { readSecretEnv, type SecretEnvName } from '@squad/shared-config';

/**
 * Reads a positive integer setting from the environment.
 *
 * @param name - Environment variable name, used in the error message.
 * @param fallback - Value returned when the variable is unset or blank.
 * @param env - Environment to read from; defaults to `process.env`.
 * @returns The parsed integer, or `fallback` when the variable is not set.
 * @throws Error when the variable is set to anything other than a positive
 *   integer, so a typo fails startup instead of turning into `NaN` (which
 *   disables size limits and timeouts and makes `setInterval` fire every ms).
 */
export function positiveIntEnv(
  name: string,
  fallback: number,
  env: NodeJS.ProcessEnv = process.env,
): number {
  const raw = env[name];
  if (raw === undefined || raw.trim() === '') return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value <= 0) {
    throw new Error(`${name} must be a positive integer, got "${raw}"`);
  }
  return value;
}

/**
 * Reads an integer setting from the environment, failing fast on anything that is not one.
 *
 * @param name - Environment variable name, used in the error message.
 * @param fallback - Value returned when the variable is unset or blank; `undefined` lets a
 *   caller keep a default that lives elsewhere.
 * @param bounds - Inclusive limits; `min` defaults to 0 (so negative numbers are rejected)
 *   and `max` to `Number.MAX_SAFE_INTEGER`.
 * @param env - Environment to read from; defaults to `process.env`.
 * @returns The parsed integer, or `fallback` when the variable is not set.
 * @throws Error when the variable is set to something other than a whole number within the
 *   bounds, so a typo fails startup instead of becoming `NaN` or a silent default.
 */
export function integerEnv<Fallback extends number | undefined>(
  name: string,
  fallback: Fallback,
  bounds: { min?: number; max?: number } = {},
  env: NodeJS.ProcessEnv = process.env,
): number | Fallback {
  const { min = 0, max = Number.MAX_SAFE_INTEGER } = bounds;
  const raw = env[name];
  if (raw === undefined || raw.trim() === '') return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(`${name} must be an integer between ${min} and ${max}, got "${raw}"`);
  }
  return value;
}

/**
 * Reads a mandatory secret setting from the environment, or from the file `<name>_FILE` names
 * (see {@link readSecretEnv}). A missing or empty value is reported and ends the process with exit
 * code 1, the way a worker without its database or Redis URL cannot start.
 *
 * @param name - The secret setting to read.
 * @param log - Where the failure is reported as `fatal`; without it the message goes to stderr,
 *   for workers that have no logger yet.
 * @param env - Environment to read from; defaults to `process.env`.
 * @returns The non-empty value.
 * @throws Error when the setting and its `_FILE` variable are both set, or the file is unreadable.
 */
export function requiredEnv(
  name: SecretEnvName,
  log?: { fatal: (message: string) => void },
  env: NodeJS.ProcessEnv = process.env,
): string {
  const value = readSecretEnv(name, env);
  if (value) return value;
  if (log) log.fatal(`${name} is required`);
  else console.error(`fatal: ${name} is required`);
  return process.exit(1);
}
