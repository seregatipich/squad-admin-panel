import { serverCredentials, serverSettings, servers } from '@squad/db/schema';
import type { DiagEvent } from '@squad/diag';
import { v7 as uuidv7 } from 'uuid';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { describeIfDb } from '../../../../packages/db/test/helpers/describe-if.js';
import { encrypt, serialize } from '../../src/lib/crypto.js';
import type { WorkerRconCommandOutcome } from '../../src/lib/rcon-worker-command.js';
import { testSteamId } from '../helpers/snapshot-restore.js';
import { buildIntegrationApp, type IntegrationHarness, loginAsOwner } from './harness.js';

vi.mock('../../src/lib/rcon-worker-command.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/lib/rcon-worker-command.js')>()),
  sendRconCommandViaWorker: vi.fn(),
}));

vi.mock('../../src/lib/rcon-send.js', () => ({ rconSendOnce: vi.fn() }));

import { rconSendOnce } from '../../src/lib/rcon-send.js';
import { sendRconCommandViaWorker } from '../../src/lib/rcon-worker-command.js';

/**
 * The graceful-stop sequence of `POST /api/v1/servers/:id/stop` talks to
 * worker-rcon for the shutdown broadcast and the end-match command, and must
 * report each command's outcome (and the worker request id) in diagnostics
 * without ever falling back to a direct RCON connection after the worker took
 * the command.
 */

const OWNER_STEAM_ID = testSteamId(188100);
const GRACE_PERIOD_MS = 15_000;

let h: IntegrationHarness;
let captured: DiagEvent[];

function workerOk(requestId: string, response: string): WorkerRconCommandOutcome {
  return {
    attempted: true,
    ok: true,
    requestId,
    response,
    reply: { verdict: 'unknown' },
    outcome: 'unconfirmed',
    via: 'worker-rcon',
  };
}

function workerFailed(
  requestId: string,
  reason: 'timeout' | 'worker_rejected',
  detail?: string,
): WorkerRconCommandOutcome {
  return {
    attempted: true,
    ok: false,
    requestId,
    reason,
    stage: 'not_sent',
    detail,
    via: 'worker-rcon',
  };
}

async function seedRunningServer(): Promise<string> {
  const id = uuidv7();
  await h.db.insert(servers).values({
    id,
    displayName: `Stop ${id}`,
    slug: `stop-${id.slice(-12)}`,
    status: 'running',
  });
  await h.db.insert(serverSettings).values({
    serverId: id,
    installPath: `/var/lib/squad-panel/configs/${id}`,
    gamePort: 7787,
    queryPort: 27165,
    beaconPort: 15000,
    rconPort: 21114,
  });
  await h.db.insert(serverCredentials).values({
    serverId: id,
    rconPort: 21114,
    rconPasswordEncrypted: serialize(encrypt(h.app.encryptionKey, 'rcon-pw')),
  });
  return id;
}

async function stop(id: string) {
  return h.app.inject({
    method: 'POST',
    url: `/api/v1/servers/${id}/stop`,
    headers: { cookie: await loginAsOwner(h) },
  });
}

function diagPayload(kind: string): Record<string, unknown> | undefined {
  return captured.find((event) => event.kind === kind)?.payload as
    | Record<string, unknown>
    | undefined;
}

describeIfDb('POST /api/v1/servers/:id/stop through worker-rcon', () => {
  beforeAll(async () => {
    h = await buildIntegrationApp({ seedOwner: { steamId64: OWNER_STEAM_ID } });
  });

  afterAll(async () => {
    await h?.cleanup();
  });

  beforeEach(() => {
    captured = [];
    h.app.diag.emit = async (event) => {
      captured.push(event);
    };
    vi.mocked(sendRconCommandViaWorker).mockReset();
    vi.mocked(rconSendOnce).mockReset();
    // Only the 15 s grace period is shortened; every other timer keeps its delay.
    const realSetTimeout = globalThis.setTimeout as unknown as (...args: unknown[]) => unknown;
    vi.spyOn(globalThis, 'setTimeout').mockImplementation(((
      handler: () => void,
      delay?: number,
      ...args: unknown[]
    ) =>
      realSetTimeout(
        handler,
        delay === GRACE_PERIOD_MS ? 0 : delay,
        ...args,
      )) as unknown as typeof setTimeout);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('records the worker request ids when both commands succeed through the worker', async () => {
    const id = await seedRunningServer();
    vi.mocked(sendRconCommandViaWorker)
      .mockResolvedValueOnce(workerOk('req-broadcast', 'Broadcast message sent'))
      .mockResolvedValueOnce(workerOk('req-end-match', 'Match ended'));

    const res = await stop(id);

    expect(res.statusCode).toBe(200);
    expect(
      vi.mocked(globalThis.setTimeout).mock.calls.some(([, delay]) => delay === GRACE_PERIOD_MS),
    ).toBe(true);
    expect(vi.mocked(sendRconCommandViaWorker).mock.calls.map(([, opts]) => opts.command)).toEqual([
      'AdminBroadcast',
      'AdminEndMatch',
    ]);
    expect(diagPayload('server.stop.broadcast')).toMatchObject({
      ok: true,
      via: 'worker-rcon',
      requestId: 'req-broadcast',
      raw_response: 'Broadcast message sent',
    });
    expect(diagPayload('server.stop.end_match')).toMatchObject({
      ok: true,
      via: 'worker-rcon',
      requestId: 'req-end-match',
      raw_response: 'Match ended',
    });
    expect(captured.find((event) => event.kind === 'server.stop.broadcast')?.severity).toBe('info');
  });

  it('reports a worker-rejected broadcast as an error and does not retry it directly', async () => {
    const id = await seedRunningServer();
    vi.mocked(sendRconCommandViaWorker)
      .mockResolvedValueOnce(workerFailed('req-broadcast', 'worker_rejected', 'not permitted'))
      .mockResolvedValueOnce(workerOk('req-end-match', 'Match ended'));

    const res = await stop(id);

    expect(res.statusCode).toBe(200);
    const broadcast = captured.find((event) => event.kind === 'server.stop.broadcast');
    expect(broadcast?.severity).toBe('error');
    expect(broadcast?.message).toBe('AdminBroadcast failed');
    expect(broadcast?.payload).toMatchObject({
      ok: false,
      via: 'worker-rcon',
      requestId: 'req-broadcast',
      raw_response: 'not permitted',
    });
    // Nobody was warned, so the stop must not sit out the 15 s grace period.
    const waitedOutGrace = vi
      .mocked(globalThis.setTimeout)
      .mock.calls.some(([, delay]) => delay === GRACE_PERIOD_MS);
    expect(waitedOutGrace).toBe(false);
    expect(diagPayload('server.stop.end_match')).toMatchObject({ ok: true, via: 'worker-rcon' });
  });

  it('reads the reply of the direct fallback and reports a game rejection as failed (#182)', async () => {
    const id = await seedRunningServer();
    vi.mocked(sendRconCommandViaWorker).mockResolvedValue({
      attempted: false,
      reason: 'worker_not_connected',
    });
    vi.mocked(rconSendOnce)
      .mockResolvedValueOnce('ERROR: AdminBroadcast is not a valid admin command')
      .mockResolvedValueOnce('ERROR: AdminEndMatch is not a valid admin command');

    const res = await stop(id);

    expect(res.statusCode).toBe(200);
    expect(diagPayload('server.stop.broadcast')).toMatchObject({
      ok: false,
      via: 'direct',
      raw_response: 'ERROR: AdminBroadcast is not a valid admin command',
    });
    expect(diagPayload('server.stop.end_match')).toMatchObject({ ok: false, via: 'direct' });
    // Nobody was warned, so the stop must not sit out the 15 s grace period.
    expect(
      vi.mocked(globalThis.setTimeout).mock.calls.some(([, delay]) => delay === GRACE_PERIOD_MS),
    ).toBe(false);
  });

  it('keeps a direct-fallback reply that is no known rejection as sent', async () => {
    const id = await seedRunningServer();
    vi.mocked(sendRconCommandViaWorker).mockResolvedValue({
      attempted: false,
      reason: 'worker_not_connected',
    });
    vi.mocked(rconSendOnce).mockResolvedValue('');

    const res = await stop(id);

    expect(res.statusCode).toBe(200);
    expect(diagPayload('server.stop.broadcast')).toMatchObject({ ok: true, via: 'direct' });
    expect(diagPayload('server.stop.end_match')).toMatchObject({ ok: true, via: 'direct' });
  });

  it('reports a timed-out end-match as an error with the reason as response', async () => {
    const id = await seedRunningServer();
    vi.mocked(sendRconCommandViaWorker)
      .mockResolvedValueOnce(workerOk('req-broadcast', 'ok'))
      .mockResolvedValueOnce(workerFailed('req-end-match', 'timeout'));

    const res = await stop(id);

    expect(res.statusCode).toBe(200);
    const endMatch = captured.find((event) => event.kind === 'server.stop.end_match');
    expect(endMatch?.severity).toBe('error');
    expect(endMatch?.message).toBe('AdminEndMatch failed');
    expect(endMatch?.payload).toMatchObject({
      ok: false,
      via: 'worker-rcon',
      requestId: 'req-end-match',
      raw_response: 'timeout',
    });
  });

  it('still stops the container when the worker helper throws for both commands', async () => {
    const id = await seedRunningServer();
    vi.mocked(sendRconCommandViaWorker).mockRejectedValue(new Error('redis exploded'));
    const containerStop = vi.fn(async () => ({ status: 'ok' }));
    h.bridge.containerStop = containerStop;

    const res = await stop(id);

    expect(res.statusCode).toBe(200);
    expect(containerStop).toHaveBeenCalledWith({ name: `squad-${id}`, timeout_sec: 60 });
    expect(diagPayload('server.stop.broadcast')).toMatchObject({
      ok: false,
      via: 'direct',
      raw_response: 'redis exploded',
    });
    expect(diagPayload('server.stop.end_match')).toMatchObject({ ok: false, via: 'direct' });
  });
});
