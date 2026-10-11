import { describe, expect, it } from 'vitest';
import { buildConnectionRows } from './ConnectionsHealth';

function bridgeRow(bridge: Parameters<typeof buildConnectionRows>[1]) {
  return buildConnectionRows(null, bridge, [], null).find((row) => row.key === 'bridge');
}

describe('buildConnectionRows — bridge row', () => {
  it('translates the bridge_unreachable code into Russian', () => {
    expect(bridgeRow({ connected: false, error: 'bridge_unreachable' })).toMatchObject({
      status: 'недоступен',
      state: 'crit',
    });
  });

  it('never renders an unknown error text verbatim', () => {
    const row = bridgeRow({ connected: false, error: 'connect ENOENT /run/bridge.sock' });
    expect(row?.status).toBe('отключён');
  });

  it('shows a connected bridge with its round trip', () => {
    expect(bridgeRow({ connected: true, round_trip_ms: 3, version: '1.0' })).toMatchObject({
      status: 'подключён',
      detail: 'RTT 3 мс · v1.0',
      state: 'good',
    });
  });
});
