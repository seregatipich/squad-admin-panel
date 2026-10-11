import { randomUUID } from 'node:crypto';
import { servers } from '@squad/db/schema';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  buildIntegrationApp,
  type IntegrationHarness,
  loginAsOwner,
  makeFakeBridge,
} from './harness.js';

/**
 * GET /api/v1/servers/:id is polled every 3 s by the UI. Its container
 * numbers come from the metrics sampler's newest `container:metrics:<id>`
 * entry when that is fresh, so most polls cost no `docker stats` fork on the
 * root bridge; a missing or stale entry falls back to the bridge.
 */
let h: IntegrationHarness;
let serverId: string;
let containerStats: ReturnType<typeof vi.fn>;

const STARTED_AT = '2026-04-26T00:00:00.000Z';

beforeAll(async () => {
  h = await buildIntegrationApp({ seedOwner: { steamId64: 76561198000000888n } });
});

afterAll(async () => {
  await h.cleanup();
});

beforeEach(async () => {
  await h.db.delete(servers);
  serverId = randomUUID();
  await h.db.insert(servers).values({
    id: serverId,
    displayName: 'Detail stats',
    slug: `detail-stats-${serverId.slice(0, 8)}`,
    status: 'running',
  });
  Object.assign(h.bridge, makeFakeBridge());
  h.bridge.containerInspect = async ({ name }) => ({
    name,
    state: 'running',
    running: true,
    pid: 42,
    started_at: STARTED_AT,
    finished_at: '',
    exit_code: 0,
    image: 'squad-server:latest',
    restart_count: 0,
    labels: {},
  });
  containerStats = vi.fn(async ({ name }: { name: string }) => ({
    name,
    found: true,
    cpu_percent: 99,
    mem_used_bytes: 9,
    mem_limit_bytes: 90,
    mem_percent: 10,
    pids: 9,
    sampled_at: new Date().toISOString(),
  }));
  h.bridge.containerStats = containerStats as never;
  await h.redis.del(`container:metrics:${serverId}`);
});

async function addSample(sample: Record<string, unknown>): Promise<void> {
  await h.redis.xadd(`container:metrics:${serverId}`, '*', 'v', JSON.stringify(sample));
}

async function fetchContainer(): Promise<Record<string, unknown>> {
  const cookie = await loginAsOwner(h);
  const resp = await h.app.inject({
    method: 'GET',
    url: `/api/v1/servers/${serverId}`,
    headers: { cookie },
  });
  expect(resp.statusCode).toBe(200);
  return resp.json<{ container: Record<string, unknown> }>().container;
}

const freshSample = (overrides: Record<string, unknown> = {}) => ({
  cpu_percent: 12.5,
  mem_bytes: 2_000,
  mem_limit_bytes: 8_000,
  mem_percent: 25,
  pids: 7,
  timestamp: new Date().toISOString(),
  ...overrides,
});

describe('GET /api/v1/servers/:id container numbers', () => {
  it('serves the sampler entry without asking the bridge for stats', async () => {
    await addSample(freshSample());

    const container = await fetchContainer();

    expect(container).toMatchObject({
      cpu_percent: 12.5,
      mem_used_bytes: 2_000,
      mem_limit_bytes: 8_000,
      mem_percent: 25,
      pids: 7,
    });
    expect(containerStats).not.toHaveBeenCalled();
  });

  it('falls back to the bridge when the stream has no entry', async () => {
    const container = await fetchContainer();

    expect(container).toMatchObject({ cpu_percent: 99, mem_limit_bytes: 90 });
    expect(containerStats).toHaveBeenCalledTimes(1);
  });

  it('falls back to the bridge when the newest entry is stale', async () => {
    await addSample(freshSample({ timestamp: new Date(Date.now() - 120_000).toISOString() }));

    const container = await fetchContainer();

    expect(container).toMatchObject({ cpu_percent: 99 });
    expect(containerStats).toHaveBeenCalledTimes(1);
  });

  it('falls back to the bridge when the entry predates the container start', async () => {
    h.bridge.containerInspect = async ({ name }) => ({
      name,
      state: 'running',
      running: true,
      pid: 42,
      started_at: new Date(Date.now() + 5_000).toISOString(),
      finished_at: '',
      exit_code: 0,
      image: 'squad-server:latest',
      restart_count: 1,
      labels: {},
    });
    await addSample(freshSample());

    const container = await fetchContainer();

    expect(container).toMatchObject({ cpu_percent: 99 });
    expect(containerStats).toHaveBeenCalledTimes(1);
  });

  it('falls back to the bridge for an entry written before the memory limit was recorded', async () => {
    await addSample(freshSample({ mem_limit_bytes: undefined }));

    const container = await fetchContainer();

    expect(container).toMatchObject({ cpu_percent: 99, mem_limit_bytes: 90 });
    expect(containerStats).toHaveBeenCalledTimes(1);
  });

  it('falls back to the bridge for a malformed entry', async () => {
    await h.redis.xadd(`container:metrics:${serverId}`, '*', 'v', '{not json');

    const container = await fetchContainer();

    expect(container).toMatchObject({ cpu_percent: 99 });
    expect(containerStats).toHaveBeenCalledTimes(1);
  });

  it('asks nobody for stats when the container is not running', async () => {
    h.bridge.containerInspect = async ({ name }) => ({
      name,
      state: 'exited',
      running: false,
      pid: 0,
      started_at: STARTED_AT,
      finished_at: STARTED_AT,
      exit_code: 0,
      image: 'squad-server:latest',
      restart_count: 0,
      labels: {},
    });
    await addSample(freshSample());

    const container = await fetchContainer();

    expect(container).toMatchObject({ cpu_percent: null, mem_limit_bytes: null });
    expect(containerStats).not.toHaveBeenCalled();
  });
});
