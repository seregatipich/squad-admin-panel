import { describe, expect, it } from 'vitest';
import { LogIngestor } from '../../src/log-ingest/parser/ingest.js';

const SERVER_ID = 'test-server-id';

function postLogin(params: {
  stamp: string;
  chain: number;
  eos: string;
  steam: string;
  ip: string;
}) {
  return `[2026.04.23-${params.stamp}][${params.chain}]LogSquad: PostLogin: NewPlayer: BP_PlayerController_C /Game/Maps/Harju/Gameplay_Layers/Harju_RAAS_v1.Harju_RAAS_v1:PersistentLevel.BP_PlayerController_C_${params.chain} (IP: ${params.ip} | Online IDs: EOS: ${params.eos} steam: ${params.steam})`;
}

describe('LogIngestor – player connect/disconnect flow', () => {
  it('emits player.connected when Join succeeded follows PostLogin within the correlation window', () => {
    const ing = new LogIngestor({
      serverId: SERVER_ID,
      beaconPort: 15000,
      joinCorrelationWindowMs: 2500,
    });

    expect(
      ing.ingest(
        postLogin({
          stamp: '11.30.00:000',
          chain: 7,
          eos: 'abcdef1234567890abcdef1234567890',
          steam: '76561198012345678',
          ip: '203.0.113.42',
        }),
      ),
    ).toEqual([]);
    const events = ing.ingest('[2026.04.23-11.30.00:100][7]LogNet: Join succeeded: PlayerName123');

    expect(events).toHaveLength(1);
    expect(events[0]?.type).toBe('player.connected');
    expect(events[0]?.payload).toEqual({
      name: 'PlayerName123',
      eos_id: 'abcdef1234567890abcdef1234567890',
      steam_id64: '76561198012345678',
      ip: '203.0.113.42',
    });
  });

  // Regression for #63 finding 931: two connects racing through the same window used to
  // cross-assign IP/name/ids. Distinct chain ids pair them exactly (real-connect-lines
  // regression test); lines that share a chain id are paired oldest-first.
  it('pairs interleaved connects that share a chain id oldest-first instead of cross-assigning', () => {
    const ing = new LogIngestor({
      serverId: SERVER_ID,
      beaconPort: 15000,
      joinCorrelationWindowMs: 2500,
    });

    ing.ingest(
      postLogin({
        stamp: '11.30.00:000',
        chain: 0,
        eos: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
        steam: '76561198000000001',
        ip: '203.0.113.10',
      }),
    );
    ing.ingest(
      postLogin({
        stamp: '11.30.00:010',
        chain: 0,
        eos: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
        steam: '76561198000000002',
        ip: '203.0.113.20',
      }),
    );
    const eventsA = ing.ingest('[2026.04.23-11.30.00:020][0]LogNet: Join succeeded: PlayerA');
    const eventsB = ing.ingest('[2026.04.23-11.30.00:030][0]LogNet: Join succeeded: PlayerB');

    expect(eventsA[0]?.payload).toMatchObject({
      name: 'PlayerA',
      ip: '203.0.113.10',
      steam_id64: '76561198000000001',
    });
    expect(eventsB[0]?.payload).toMatchObject({
      name: 'PlayerB',
      ip: '203.0.113.20',
      steam_id64: '76561198000000002',
    });
  });

  it('does not emit player.connected when Join succeeded arrives after the correlation window', () => {
    const ing = new LogIngestor({
      serverId: SERVER_ID,
      beaconPort: 15000,
      joinCorrelationWindowMs: 100,
    });

    ing.ingest(
      postLogin({
        stamp: '11.30.00:000',
        chain: 0,
        eos: 'abcdef1234567890abcdef1234567890',
        steam: '76561198000000001',
        ip: '203.0.113.10',
      }),
    );
    const events = ing.ingest('[2026.04.23-11.30.01:000][0]LogNet: Join succeeded: SlowPlayer');
    expect(events).toHaveLength(0);
  });

  it('emits player.disconnected with the lower-cased EOS id and no steam_id64', () => {
    const ing = new LogIngestor({ serverId: SERVER_ID, beaconPort: 15000 });
    const events = ing.ingest(
      '[2026.04.23-11.35.00:000][0]LogNet: UChannel::Close: Sending CloseBunch. ChIndex == 0. PC: BP_PlayerController_C_2130438728, Owner: BP_PlayerController_C_2130438728, UniqueId: RedpointEOS:ABCDEF1234567890ABCDEF1234567890',
    );
    expect(events).toHaveLength(1);
    expect(events[0]?.type).toBe('player.disconnected');
    expect(events[0]?.payload).toEqual({
      eos_id: 'abcdef1234567890abcdef1234567890',
      steam_id64: null,
      reason: null,
    });
  });

  it('emits rcon.admin_command (not rcon.connected) on ADMIN COMMAND log line', () => {
    const ing = new LogIngestor({ serverId: SERVER_ID, beaconPort: 15000 });
    const events = ing.ingest(
      '[2026.04.23-11.30.00:000][0]LogSquad: ADMIN COMMAND: ListPlayers from RCON',
    );
    expect(events).toHaveLength(1);
    expect(events[0]?.type).toBe('rcon.admin_command');
  });

  it('emits a stable event_id when the same log line is replayed', () => {
    const line = '[2026.04.23-11.30.00:000][0]LogSquad: ADMIN COMMAND: ListPlayers from RCON';
    const first = new LogIngestor({ serverId: SERVER_ID, beaconPort: 15000 }).ingest(line);
    const replay = new LogIngestor({ serverId: SERVER_ID, beaconPort: 15000 }).ingest(line);

    expect(first).toHaveLength(1);
    expect(replay).toHaveLength(1);
    expect(replay[0]?.event_id).toBe(first[0]?.event_id);
  });

  it('returns empty array for unrecognised log lines', () => {
    const ing = new LogIngestor({ serverId: SERVER_ID, beaconPort: 15000 });
    const events = ing.ingest(
      '[2026.04.23-11.30.00:000][0]LogSomething: Random noise that matches nothing',
    );
    expect(events).toHaveLength(0);
  });
});

describe('LogIngestor – lastLineAt (feed liveness, #186)', () => {
  it('follows the timestamp of every well-formed line, including lines that yield no event', () => {
    const ing = new LogIngestor({ serverId: SERVER_ID, beaconPort: 15000 });
    expect(ing.lastLineAt).toBeNull();

    ing.ingest('[2026.04.23-11.30.00:250][0]LogSomething: Random noise that matches nothing');

    expect(ing.lastLineAt?.toISOString()).toBe('2026-04-23T11:30:00.250Z');
  });

  it('is not moved by a line without the timestamp prefix', () => {
    const ing = new LogIngestor({ serverId: SERVER_ID, beaconPort: 15000 });
    ing.ingest('[2026.04.23-11.30.00:250][0]LogSomething: Random noise that matches nothing');

    ing.ingest('[garbled line without the timestamp and category prefix');

    expect(ing.lastLineAt?.toISOString()).toBe('2026-04-23T11:30:00.250Z');
  });
});
