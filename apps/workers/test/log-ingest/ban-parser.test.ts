import { fc, test } from '@fast-check/vitest';
import { banJoinRefusedPayload, banObservedPayload } from '@squad/shared-types';
import { describe, expect, it } from 'vitest';
import { parseAdminBan, parseBannedPreLogin } from '../../src/log-ingest/parser/ban.js';
import { LogIngestor } from '../../src/log-ingest/parser/ingest.js';
import { parseLine } from '../../src/log-ingest/parser/patterns.js';

/**
 * The lines below are the ones a Squad v10.6.2 server wrote on 2026-10-17 for a 4-minute RCON
 * `AdminBan` and for the banned player's next join attempt (issue #196, "Research 2026-10-17"),
 * with the platform ids and the nickname replaced. The kick and the `LogNet` lines belong to the
 * same capture and must stay unread.
 */
const EOS = '0002aaaa0002aaaa0002aaaa0002aaaa';
const STEAM = '76561198000000001';
const SERVER_ID = '00000000-0000-7000-8000-000000000abc';

const BANNING =
  '[2026.10.17-09.14.08:502][ 37]LogOnlineGame: Display: Banning player: Tester ; Reason = test';
const KICKING =
  '[2026.10.17-09.14.08:502][ 37]LogOnlineGame: Display: Kicking player: clan│ Tester ; Reason = Banned from the server for 0 Day(s). Admin Reason: test.';
const ADMIN_BAN = `[2026.10.17-09.14.08:502][ 37]LogSquad: ADMIN COMMAND: N/A Banned player 3. [Online IDs= EOS: ${EOS} steam: ${STEAM}] clan│ Tester for interval 4m from RCON`;
const PRELOGIN = `[2026.10.17-09.15.30:187][111]LogGameMode: Unable to PreLogin Player ${EOS} due to Unable to join, banned from server., remove from PendingPlayers map if they are already in it`;
const PRELOGIN_FAILURE =
  '[2026.10.17-09.15.30:187][111]LogNet: PreLogin failure: Unable to join, banned from server.';

function squadMessage(raw: string) {
  const parsed = parseLine(raw);
  if (!parsed) throw new Error(`fixture did not parse: ${raw}`);
  return parsed;
}

describe('parseAdminBan', () => {
  it('reads the captured RCON AdminBan line', () => {
    const line = squadMessage(ADMIN_BAN);

    expect(parseAdminBan(line.message, line.ts)).toEqual({
      steamId64: STEAM,
      eosId: EOS,
      name: 'clan│ Tester',
      adminLabel: 'N/A',
      source: 'RCON',
      interval: '4m',
      expiresAt: new Date('2026-10-17T09:18:08.502Z'),
    });
  });

  it('reports a permanent ban (interval 0) with no expiry', () => {
    const line = squadMessage(ADMIN_BAN.replace('interval 4m', 'interval 0'));

    expect(parseAdminBan(line.message, line.ts)).toMatchObject({ interval: '0', expiresAt: null });
  });

  it('keeps an interval outside the ban-length grammar and gives it no expiry', () => {
    const line = squadMessage(ADMIN_BAN.replace('interval 4m', 'interval soon'));

    expect(parseAdminBan(line.message, line.ts)).toMatchObject({
      interval: 'soon',
      expiresAt: null,
    });
  });

  it('takes the fields from the end of the line when the name contains the keywords', () => {
    const name = 'a for interval 9d from Bob';
    const line = squadMessage(ADMIN_BAN.replace('clan│ Tester', name));

    expect(parseAdminBan(line.message, line.ts)).toMatchObject({
      name,
      interval: '4m',
      source: 'RCON',
    });
  });

  it('reads a ban made by a named admin from another source', () => {
    const line = squadMessage(
      ADMIN_BAN.replace('N/A Banned', 'Some Admin Banned').replace('from RCON', 'from Console'),
    );

    expect(parseAdminBan(line.message, line.ts)).toMatchObject({
      adminLabel: 'Some Admin',
      source: 'Console',
    });
  });

  it.each([
    ['the ban announcement before it', BANNING],
    ['the kick that follows it', KICKING],
    [
      'a kick command',
      '[2026.10.17-09.14.08:502][ 37]LogSquad: ADMIN COMMAND: Kicked player 3. [Online IDs= EOS: 0002aaaa0002aaaa0002aaaa0002aaaa steam: 76561198000000001] Tester from RCON',
    ],
    [
      'an older ban line without EOS',
      '[2026.10.17-09.14.08:502][ 37]LogSquad: ADMIN COMMAND: Banned player 3. [steamid=76561198000000001] Tester for interval 4m from RCON',
    ],
    ['a line without the interval', ADMIN_BAN.replace(' for interval 4m', '')],
    ['a short EOS id', ADMIN_BAN.replace(EOS, EOS.slice(1))],
    ['an upper-case EOS id', ADMIN_BAN.replace(EOS, EOS.toUpperCase())],
    ['a short SteamID64', ADMIN_BAN.replace(STEAM, STEAM.slice(1))],
    [
      'a player saying it in chat',
      `[2026.10.17-09.14.08:502][ 37]LogSquad: ChatMessage: ${STEAM} [Online IDs: EOS: ${EOS} steam: ${STEAM}] Tester : ChatAll : ADMIN COMMAND: N/A Banned player 3. [Online IDs= EOS: ${EOS} steam: ${STEAM}] x for interval 4m from RCON`,
    ],
  ])('ignores %s', (_label, raw) => {
    const line = squadMessage(raw);

    expect(parseAdminBan(line.message, line.ts)).toBeNull();
  });
});

describe('parseBannedPreLogin', () => {
  it('reads the EOS id of the refused player from the captured line', () => {
    expect(parseBannedPreLogin(squadMessage(PRELOGIN).message)).toBe(EOS);
  });

  it.each([
    ['the redundant LogNet failure line', PRELOGIN_FAILURE],
    [
      'a refusal for another reason',
      PRELOGIN.replace('Unable to join, banned from server.', 'Server is full.'),
    ],
    ['a short EOS id', PRELOGIN.replace(EOS, EOS.slice(1))],
    ['a SteamID64 instead of an EOS id', PRELOGIN.replace(EOS, STEAM)],
  ])('ignores %s', (_label, raw) => {
    expect(parseBannedPreLogin(squadMessage(raw).message)).toBeNull();
  });
});

describe('LogIngestor ban lines', () => {
  const ingestor = () => new LogIngestor({ serverId: SERVER_ID, beaconPort: 15000 });

  it('emits ban.observed next to the generic rcon.admin_command for the ban line', () => {
    const events = ingestor().ingest(ADMIN_BAN);

    expect(events.map((event) => event.type)).toEqual(['rcon.admin_command', 'ban.observed']);
    const observed = events[1];
    expect(observed?.payload).toEqual({
      steam_id64: STEAM,
      eos_id: EOS,
      name: 'clan│ Tester',
      admin_label: 'N/A',
      source: 'RCON',
      interval: '4m',
      expires_at: '2026-10-17T09:18:08.502Z',
    });
    expect(banObservedPayload.safeParse(observed?.payload).success).toBe(true);
    expect(observed).toMatchObject({ server_id: SERVER_ID, ts: '2026-10-17T09:14:08.502Z' });
  });

  it('emits ban.join_refused for a banned join attempt and nothing for its LogNet twin', () => {
    const ing = ingestor();

    const events = ing.ingest(PRELOGIN);

    expect(events.map((event) => event.type)).toEqual(['ban.join_refused']);
    expect(events[0]?.payload).toEqual({ eos_id: EOS });
    expect(banJoinRefusedPayload.safeParse(events[0]?.payload).success).toBe(true);
    expect(ing.ingest(PRELOGIN_FAILURE)).toEqual([]);
  });

  it('reads nothing from the announcement and the kick lines of the same ban', () => {
    const ing = ingestor();

    expect(ing.ingest(BANNING)).toEqual([]);
    expect(ing.ingest(KICKING)).toEqual([]);
  });

  it('gives a replayed line the same event id, so the events table drops it', () => {
    const first = ingestor().ingest(ADMIN_BAN)[1];
    const replay = ingestor().ingest(ADMIN_BAN)[1];

    expect(replay?.event_id).toBe(first?.event_id);
  });

  it('does not touch the join correlation: a refused attempt next to a join keeps player.connected', () => {
    const ing = ingestor();

    ing.ingest(PRELOGIN);
    ing.ingest(
      '[2026.10.17-09.15.31:000][112]LogSquad: PostLogin: NewPlayer: BP_PlayerController_C /Game/Maps/X.X:PersistentLevel.BP_PlayerController_C_112 (IP: 203.0.113.9 | Online IDs: EOS: bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb steam: 76561198000000002)',
    );
    const events = ing.ingest('[2026.10.17-09.15.31:100][112]LogNet: Join succeeded: Neighbour');

    expect(events.map((event) => event.type)).toEqual(['player.connected']);
    expect(events[0]?.payload).toMatchObject({
      name: 'Neighbour',
      steam_id64: '76561198000000002',
    });
  });

  it('keeps reading the match state after a refusal in the same category', () => {
    const ing = ingestor();

    ing.ingest(PRELOGIN);
    const events = ing.ingest(
      '[2026.10.17-09.20.00:000][200]LogGameMode: Match State Changed from WaitingToStart to InProgress',
    );

    expect(events.map((event) => event.type)).toEqual(['match.started']);
  });
});

describe('ban line properties', () => {
  const eosId = fc.stringMatching(/^[0-9a-f]{32}$/);
  const steamId = fc.stringMatching(/^\d{17}$/);
  const printable = fc
    .string({ minLength: 1, maxLength: 40 })
    .filter((text) => !/[\r\n]/.test(text));
  const interval = fc.stringMatching(/^\d{1,3}[smhdwMy]?$/);
  const source = fc.stringMatching(/^[A-Za-z0-9_.-]{1,20}$/);
  const when = new Date('2026-10-17T09:14:08.502Z');
  const banMessage = (parts: {
    admin: string;
    eos: string;
    steam: string;
    name: string;
    interval: string;
    source: string;
  }) =>
    `ADMIN COMMAND: ${parts.admin} Banned player 7. [Online IDs= EOS: ${parts.eos} steam: ${parts.steam}] ${parts.name} for interval ${parts.interval} from ${parts.source}`;

  test.prop([printable, eosId, steamId, printable, interval, source])(
    'a rendered AdminBan line parses back to the same fields',
    (admin, eos, steam, name, length, origin) => {
      const parsed = parseAdminBan(
        banMessage({ admin, eos, steam, name, interval: length, source: origin }),
        when,
      );

      expect(parsed).toMatchObject({
        eosId: eos,
        steamId64: steam,
        name: name.slice(0, 128),
        interval: length,
        source: origin,
      });
    },
  );

  test.prop([printable, eosId, steamId, printable, interval, source])(
    'the observed payload always satisfies the shared schema',
    (admin, eos, steam, name, length, origin) => {
      const ing = new LogIngestor({ serverId: SERVER_ID, beaconPort: 15000 });
      const message = banMessage({ admin, eos, steam, name, interval: length, source: origin });

      const observed = ing
        .ingest(`[2026.10.17-09.14.08:502][ 37]LogSquad: ${message}`)
        .find((event) => event.type === 'ban.observed');

      // A name or admin label made only of spaces is trimmed away by the log prefix rules of the
      // schema, so only a payload that was produced has to validate.
      if (observed) expect(banObservedPayload.safeParse(observed.payload).success).toBe(true);
    },
  );

  test.prop([fc.string({ maxLength: 300 })])('no text makes either rule throw', (text) => {
    expect(() => parseAdminBan(text, when)).not.toThrow();
    expect(() => parseBannedPreLogin(text)).not.toThrow();
  });

  test.prop([eosId])('a PreLogin line for any EOS id parses back to it', (eos) => {
    expect(
      parseBannedPreLogin(
        `Unable to PreLogin Player ${eos} due to Unable to join, banned from server., remove from PendingPlayers map if they are already in it`,
      ),
    ).toBe(eos);
  });
});
