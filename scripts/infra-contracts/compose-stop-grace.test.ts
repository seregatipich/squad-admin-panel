import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Every `worker-*` service must declare `stop_grace_period`. Docker's default
 * is 10 s, after which the container is SIGKILLed; a worker drains its
 * in-flight tick on SIGTERM (`shutdownTickWaitMs` in `@squad/worker-kit`), so
 * without a longer grace period the drain is cut off mid side effect. The
 * same holds for the api and web (in-flight requests) and for postgres, which
 * stops on SIGINT and needs a checkpoint after shutting down with
 * shared_buffers=1GB, and redis (the final AOF fsync).
 */

const REPO_ROOT = resolve(__dirname, '../..');
const COMPOSE_FILES = ['docker/compose.yml', 'docker/compose.stand.yml'] as const;
const DEFAULT_MIN_GRACE_SECONDS = 30;
/** The scheduler waits up to 120 s for a running tick before it exits. */
const MIN_GRACE_SECONDS: Record<string, number> = { 'worker-scheduler': 130 };

/** Maps each `worker-*` service to the seconds of its `stop_grace_period`, or null when unset. */
function workerGracePeriods(file: string): Map<string, number | null> {
  const periods = new Map<string, number | null>();
  let inServices = false;
  let current: string | null = null;
  for (const line of readFileSync(resolve(REPO_ROOT, file), 'utf-8').split('\n')) {
    if (/^services:\s*$/.test(line)) {
      inServices = true;
      continue;
    }
    if (!inServices) continue;
    if (/^\S/.test(line) && line.trim().length > 0) break;
    const service = /^ {2}([\w-]+):\s*$/.exec(line)?.[1];
    if (service) {
      current = service.startsWith('worker-') ? service : null;
      if (current) periods.set(current, null);
      continue;
    }
    const grace = /^ {4}stop_grace_period:\s*(\d+)(s|m)\b/.exec(line);
    if (current && grace) periods.set(current, Number(grace[1]) * (grace[2] === 'm' ? 60 : 1));
  }
  return periods;
}

describe.each(COMPOSE_FILES)('%s worker stop_grace_period', (file) => {
  const periods = workerGracePeriods(file);

  it('finds the worker services', () => {
    expect(periods.size).toBeGreaterThan(0);
  });

  it.each([...periods])('%s waits long enough for its tick to drain', (service, seconds) => {
    const minimum = MIN_GRACE_SECONDS[service] ?? DEFAULT_MIN_GRACE_SECONDS;
    expect(seconds, `${service} in ${file} needs stop_grace_period >= ${minimum}s`).not.toBeNull();
    expect(seconds).toBeGreaterThanOrEqual(minimum);
  });
});

const INFRASTRUCTURE_GRACE_SECONDS: Record<string, number> = {
  postgres: 60,
  redis: 30,
  api: 30,
  web: 30,
};

describe.each(COMPOSE_FILES)('%s stop_grace_period of the infrastructure services', (file) => {
  const yaml = readFileSync(resolve(REPO_ROOT, file), 'utf-8');

  it.each(Object.entries(INFRASTRUCTURE_GRACE_SECONDS))('%s waits %i s', (service, seconds) => {
    const body = new RegExp(`^ {2}${service}:\\n((?: {4}.*\\n|\\n)*)`, 'm').exec(yaml)?.[1] ?? '';
    expect(body, `${service} not found in ${file}`).not.toBe('');
    expect(body).toMatch(new RegExp(`^ {4}stop_grace_period: ${seconds}s$`, 'm'));
  });
});
