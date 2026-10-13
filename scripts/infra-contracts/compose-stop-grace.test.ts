import { describe, expect, it } from 'vitest';
import { composeService, composeServices, DEPLOYMENTS } from './compose-model';

/**
 * Every `worker-*` service must declare `stop_grace_period`. Docker's default
 * is 10 s, after which the container is SIGKILLed; a worker drains its
 * in-flight tick on SIGTERM (`shutdownTickWaitMs` in `@squad/worker-kit`), so
 * without a longer grace period the drain is cut off mid side effect. The
 * same holds for the api and web (in-flight requests) and for postgres, which
 * stops on SIGINT and needs a checkpoint after shutting down with
 * shared_buffers=1GB, and redis (the final AOF fsync).
 */

const DEFAULT_MIN_GRACE_SECONDS = 30;
/** The scheduler waits up to 120 s for a running tick before it exits. */
const MIN_GRACE_SECONDS: Record<string, number> = { 'worker-scheduler': 130 };

/** Seconds of a `stop_grace_period` such as `30s` or `2m`, or null when unset. */
function seconds(period: unknown): number | null {
  const match = /^(\d+)(s|m)$/.exec(String(period ?? ''));
  return match ? Number(match[1]) * (match[2] === 'm' ? 60 : 1) : null;
}

describe.each(DEPLOYMENTS)('%s worker stop_grace_period', (file) => {
  const periods = new Map(
    [...composeServices(file)]
      .filter(([name]) => name.startsWith('worker-'))
      .map(([name, service]) => [name, seconds(service.stop_grace_period)]),
  );

  it('finds the worker services', () => {
    expect(periods.size).toBeGreaterThan(0);
  });

  it.each([...periods])('%s waits long enough for its tick to drain', (service, period) => {
    const minimum = MIN_GRACE_SECONDS[service] ?? DEFAULT_MIN_GRACE_SECONDS;
    expect(period, `${service} in ${file} needs stop_grace_period >= ${minimum}s`).not.toBeNull();
    expect(period).toBeGreaterThanOrEqual(minimum);
  });
});

const INFRASTRUCTURE_GRACE_SECONDS: Record<string, number> = {
  postgres: 60,
  redis: 30,
  api: 30,
  web: 30,
};

describe.each(DEPLOYMENTS)('%s stop_grace_period of the infrastructure services', (file) => {
  it.each(Object.entries(INFRASTRUCTURE_GRACE_SECONDS))('%s waits %i s', (service, period) => {
    expect(composeService(file, service).stop_grace_period).toBe(`${period}s`);
  });
});
