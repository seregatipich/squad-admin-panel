import { describe, expect, it } from 'vitest';
import { LogIngestor } from '../../src/log-ingest/parser/ingest.js';

/**
 * Regression for #266: `player.connected` and `player.disconnected` were built from line shapes
 * that real Squad servers do not write, so no connect or disconnect event was ever produced.
 * The lines below are the shapes of a real capture (SquadTS `use-log-parser.test.ts`, the same
 * grammar SquadJS reads) with the ids and the address replaced.
 */
const EOS = '0002aaaa0002aaaa0002aaaa0002aaaa';
const STEAM = '76561198000000001';

const POST_LOGIN = `[2025.01.27-22.27.36:082][206]LogSquad: PostLogin: NewPlayer: BP_PlayerController_C /Game/Maps/Kamdesh_Highlands/Gameplay_Layers/Kamdesh_Invasion_v1.Kamdesh_Invasion_v1:PersistentLevel.BP_PlayerController_C_2130426410 (IP: 203.0.113.9 | Online IDs: EOS: ${EOS} steam: ${STEAM})`;
const JOIN_SUCCEEDED = '[2025.01.27-22.27.36:300][206]LogNet: Join succeeded: ShyGuy';
const CLOSE = `[2025.01.27-22.30.00:087][233]LogNet: UChannel::Close: Sending CloseBunch. ChIndex == 0. Name: [UChannel] ChIndex: 0, Closing: 0 [UNetConnection] RemoteAddr: 203.0.113.9:60419, Name: EOSIpNetConnection_2130439491, Driver: GameNetDriver EOSNetDriver_2131536283, IsServer: YES, PC: BP_PlayerController_C_2130438728, Owner: BP_PlayerController_C_2130438728, UniqueId: RedpointEOS:${EOS.toUpperCase()}`;

function postLogin(chain: number, eos: string, steam: string, ip: string, ms: number): string {
  const stamp = `2025.01.27-22.27.36:${String(ms).padStart(3, '0')}`;
  return `[${stamp}][${chain}]LogSquad: PostLogin: NewPlayer: BP_PlayerController_C /Game/Maps/X.X:PersistentLevel.BP_PlayerController_C_${chain} (IP: ${ip} | Online IDs: EOS: ${eos} steam: ${steam})`;
}

function join(chain: number, name: string, ms: number): string {
  const stamp = `2025.01.27-22.27.36:${String(ms).padStart(3, '0')}`;
  return `[${stamp}][${chain}]LogNet: Join succeeded: ${name}`;
}

function newIngestor(joinCorrelationWindowMs?: number): LogIngestor {
  return new LogIngestor({
    serverId: 'test-server-id',
    beaconPort: 15000,
    ...(joinCorrelationWindowMs === undefined ? {} : { joinCorrelationWindowMs }),
  });
}

describe('player connect and disconnect from real Squad log lines (#266)', () => {
  it('turns PostLogin, Join succeeded and UChannel::Close into one connect and one disconnect', () => {
    const ing = newIngestor();
    const events = [POST_LOGIN, JOIN_SUCCEEDED, CLOSE].flatMap((line) => ing.ingest(line));

    expect(events.map(({ type, payload }) => ({ type, payload }))).toEqual([
      {
        type: 'player.connected',
        payload: { name: 'ShyGuy', eos_id: EOS, steam_id64: STEAM, ip: '203.0.113.9' },
      },
      {
        type: 'player.disconnected',
        payload: { eos_id: EOS, steam_id64: null, reason: null },
      },
    ]);
  });

  it('emits nothing for the PostLogin line alone: the name arrives with Join succeeded', () => {
    expect(newIngestor().ingest(POST_LOGIN)).toEqual([]);
  });

  it('pairs interleaved connects by chain id, not by arrival order', () => {
    const ing = newIngestor();
    const eosB = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
    const events = [
      postLogin(10, EOS, STEAM, '203.0.113.10', 100),
      postLogin(11, eosB, '76561198000000002', '203.0.113.11', 110),
      join(11, 'PlayerB', 120),
      join(10, 'PlayerA', 130),
    ].flatMap((line) => ing.ingest(line));

    expect(events.map((event) => event.payload)).toEqual([
      { name: 'PlayerB', eos_id: eosB, steam_id64: '76561198000000002', ip: '203.0.113.11' },
      { name: 'PlayerA', eos_id: EOS, steam_id64: STEAM, ip: '203.0.113.10' },
    ]);
  });

  it('does not give a Join succeeded the identity of another queued PostLogin', () => {
    const ing = newIngestor();
    const eosB = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
    const events = [
      postLogin(10, EOS, STEAM, '203.0.113.10', 100),
      postLogin(11, eosB, '76561198000000002', '203.0.113.11', 110),
      join(12, 'PlayerB', 120),
    ].flatMap((line) => ing.ingest(line));

    expect(events).toEqual([]);
  });

  it('reads the ids of a PostLogin written in upper case and emits them in lower case', () => {
    const ing = newIngestor();
    const events = [
      postLogin(10, EOS.toUpperCase(), STEAM, '203.0.113.10', 100),
      join(10, 'PlayerA', 120),
    ].flatMap((line) => ing.ingest(line));

    expect(events.map((event) => event.payload)).toEqual([
      { name: 'PlayerA', eos_id: EOS, steam_id64: STEAM, ip: '203.0.113.10' },
    ]);
  });

  it('emits no disconnect for a Close line without a player controller, as a refused connection writes', () => {
    const refused = CLOSE.replace(/PC: [^,]+,/, 'PC: NULL,').replace(
      /Owner: [^,]+,/,
      'Owner: NULL,',
    );
    expect(refused).toContain('PC: NULL');
    expect(newIngestor().ingest(refused)).toEqual([]);
  });

  it('keeps only the newest 64 PostLogin lines: the first of 70 is forgotten, the last still pairs', () => {
    const ing = newIngestor();
    const logins = Array.from({ length: 70 }, (_, index) =>
      postLogin(index + 1, EOS, STEAM, '203.0.113.10', 100 + index),
    );
    const events = [...logins, join(1, 'First', 300), join(70, 'Last', 310)].flatMap((line) =>
      ing.ingest(line),
    );

    expect(events.map((event) => (event.payload as { name: string }).name)).toEqual(['Last']);
  });

  it('ignores a Join succeeded stamped before the queued PostLogin of the same chain id', () => {
    const ing = newIngestor();
    const events = [postLogin(10, EOS, STEAM, '203.0.113.10', 200), join(10, 'Early', 100)].flatMap(
      (line) => ing.ingest(line),
    );

    expect(events).toEqual([]);
  });

  it('drops a Join succeeded that arrives after the correlation window', () => {
    const ing = newIngestor(100);
    const events = [postLogin(10, EOS, STEAM, '203.0.113.10', 100), join(10, 'Late', 400)].flatMap(
      (line) => ing.ingest(line),
    );

    expect(events).toEqual([]);
  });

  it('emits nothing for a PostLogin without a Steam id, which the payload schema cannot hold', () => {
    const ing = newIngestor();
    const epicOnly = `[2025.01.27-22.27.36:082][206]LogSquad: PostLogin: NewPlayer: BP_PlayerController_C /Game/Maps/X.X:PersistentLevel.BP_PlayerController_C_1 (IP: 203.0.113.9 | Online IDs: EOS: ${EOS})`;
    const events = [epicOnly, JOIN_SUCCEEDED].flatMap((line) => ing.ingest(line));

    expect(events).toEqual([]);
  });

  it('keeps a nickname that looks like a log marker as the player name', () => {
    const ing = newIngestor();
    const events = [POST_LOGIN, join(206, 'LogRedpointEOS: Verbose: ', 300)].flatMap((line) =>
      ing.ingest(line),
    );

    expect(events.map((event) => (event.payload as { name: string }).name)).toEqual([
      'LogRedpointEOS: Verbose: ',
    ]);
  });

  it('no longer reads the EOS-line and AddClientConnection shapes that no real server writes', () => {
    const ing = newIngestor();
    const events = [
      '[2026.04.23-11.29.59:900][0]LogNet: AddClientConnection: Added client connection: [UNetConnection] RemoteAddr: 203.0.113.42:7787, Name: EOSIpNetConnection_1, Driver: GameNetDriver EOSNetDriver_1, IsServer: YES, PC: NULL, Owner: NULL, UniqueId: INVALID',
      '[2026.04.23-11.30.00:000][0]LogNet: Join succeeded: Ghost',
      `[2026.04.23-11.30.00:100][0]LogRedpointEOS: EOSNet VoiceChat EOS:${EOS} Steam:${STEAM}`,
      `[2026.04.23-11.35.00:000][0]LogNet: UChannel::Close: Sending CloseBunch UniqueId: EOS:${EOS}|STEAM:${STEAM}`,
    ].flatMap((line) => ing.ingest(line));

    expect(events).toEqual([]);
  });
});
