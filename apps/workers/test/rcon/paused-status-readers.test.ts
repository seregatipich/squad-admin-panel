import { rconStatusKey } from '@squad/shared-types';
import { describe, expect, it, vi } from 'vitest';
import { requestAdminsCfgReload } from '../../src/config-sync/rcon-reload.js';
import { buildStatusChannelName } from '../../src/discord/status-channel.js';
import { getRunningServerIds } from '../../src/metrics-sampler/sampler.js';

/**
 * `rcon:status:<id>.state` is a free string read by several services, and a typed error would not
 * flag a reader that mishandles the state `paused` (#194). This pins what each worker-side reader
 * does with it; the API reader is covered by `server-rcon-pause.test.ts`, the web by
 * `page.rcon-pause.test.tsx`.
 */
const PAUSED = { state: 'paused', until: '2026-10-27T18:45:00.000Z', by_name: 'Operator' };

describe('readers of rcon:status while the state is paused', () => {
  it('config-sync does not enqueue a reload: nothing would run it', async () => {
    const redis = {
      get: vi.fn().mockResolvedValue(JSON.stringify(PAUSED)),
      xadd: vi.fn(),
    };

    const outcome = await requestAdminsCfgReload(redis as never, 'srv-1', {
      warn: vi.fn(),
    } as never);

    expect(outcome).toBe('skipped_rcon_disconnected');
    expect(redis.xadd).not.toHaveBeenCalled();
  });

  it('the Discord status channel renders the server as offline, never with stale counts', () => {
    const name = buildStatusChannelName({ ...PAUSED, player_count: 40, public_queue: 3 }, 2);

    expect(name).toBe(buildStatusChannelName(null, 2));
  });

  it('the metrics sampler keeps sampling the container of a paused server', async () => {
    const statuses: Record<string, unknown> = {
      [rconStatusKey('paused-srv')]: PAUSED,
      [rconStatusKey('connected-srv')]: { state: 'connected' },
      [rconStatusKey('down-srv')]: { state: 'disconnected' },
    };
    const keys = Object.keys(statuses);
    const redis = {
      scan: vi.fn().mockResolvedValue(['0', keys]),
      mget: vi.fn().mockResolvedValue(keys.map((key) => JSON.stringify(statuses[key]))),
    };

    const ids = await getRunningServerIds(redis as never);

    expect(ids.sort()).toEqual(['connected-srv', 'paused-srv']);
  });
});
