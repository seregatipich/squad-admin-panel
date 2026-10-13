import { describe, expect, it, vi } from 'vitest';
import { parseListPlayersDetailed } from '../../src/rcon/parse-list-players.js';
import { parseListSquadsDetailed } from '../../src/rcon/parse-list-squads.js';
import { parseServerInfo } from '../../src/rcon/parse-server-info.js';
import { RosterParseGuard } from '../../src/rcon/supervisor/roster-parse-guard.js';
import type { SupervisorOptions, Target } from '../../src/rcon/supervisor/types.js';

const EOS = 'abcdef0123456789abcdef0123456789';
const STEAM = '76561198012345678';

function makeGuard() {
  const warn = vi.fn();
  const emit = vi.fn().mockResolvedValue(undefined);
  const target = { serverId: 'srv-1' } as Target;
  const opts = { log: { warn }, diag: { emit } } as unknown as SupervisorOptions;
  return { guard: new RosterParseGuard(target, opts), warn, emit };
}

/** A `ListPlayers` reply listing `count` readable players. */
function readablePlayers(count: number): string {
  const rows = Array.from({ length: count }, (_, i) => {
    const eos = String(i).padStart(32, 'a');
    return `ID: ${i} | Online IDs: EOS: ${eos} steam: 76561198${String(i).padStart(9, '0')} | Name: P${i} | Team ID: 1 | Squad ID: 1 | Is Leader: False | Role: R`;
  });
  return playersReply(...rows);
}

const playersReply = (...rows: string[]) =>
  [
    '----- Active Players -----',
    ...rows,
    '----- Recently Disconnected Players [Max of 15] -----',
  ].join('\n');

const unreadablePlayerRow = `ID: 1 | Online IDs: EOS: ${EOS} steam: ${STEAM} | Name: Secret | Squad: 3 | Role: X`;
const readablePlayerRow = `ID: 1 | Online IDs: EOS: ${EOS} steam: ${STEAM} | Name: A | Team ID: 1 | Squad ID: 1 | Is Leader: False | Role: R`;
const squadRow = `ID: 1 | Name: S | Size: 1 | Locked: False | Creator Name: Secret | Creator Online IDs: EOS: ${EOS} steam: ${STEAM}`;

describe('RosterParseGuard', () => {
  it('trusts an empty server: no rows is not a parse failure', () => {
    const { guard, warn } = makeGuard();
    const read = guard.inspect(
      parseListPlayersDetailed(playersReply()),
      parseListSquadsDetailed('Team ID: 1 (A) - Tickets: 5\nTeam ID: 2 (B) - Tickets: 5'),
    );
    expect(read).toMatchObject({ playersOk: true, squadsOk: true, problems: null });
    expect(warn).not.toHaveBeenCalled();
  });

  it('trusts replies whose rows parse', () => {
    const { guard, warn } = makeGuard();
    const read = guard.inspect(
      parseListPlayersDetailed(playersReply(readablePlayerRow)),
      parseListSquadsDetailed(['Team ID: 1 (A)', squadRow].join('\n')),
    );
    expect(read.playersOk).toBe(true);
    expect(read.squadsOk).toBe(true);
    expect(read.players).toHaveLength(1);
    expect(read.squads).toHaveLength(1);
    expect(warn).not.toHaveBeenCalled();
  });

  it('flags a ListPlayers reply with rows and no parsed player, with a redacted sample', () => {
    const { guard, warn } = makeGuard();
    const read = guard.inspect(
      parseListPlayersDetailed(playersReply(unreadablePlayerRow)),
      parseListSquadsDetailed(''),
    );
    expect(read).toMatchObject({ playersOk: false, squadsOk: true, problems: ['players'] });
    expect(warn).toHaveBeenCalledTimes(1);
    const [fields, message] = warn.mock.calls[0] as [Record<string, unknown>, string];
    expect(message).toMatch(/ListPlayers/);
    expect(fields).toMatchObject({ serverId: 'srv-1', problem: 'players', rows: 1 });
    const logged = JSON.stringify(fields);
    expect(logged).not.toContain(EOS);
    expect(logged).not.toContain(STEAM);
    expect(logged).not.toContain('Secret');
  });

  it('flags a ListSquads reply with rows and no parsed squad', () => {
    const { guard, warn } = makeGuard();
    const read = guard.inspect(
      parseListPlayersDetailed(playersReply(readablePlayerRow)),
      parseListSquadsDetailed(['Teams: 1 (A)', squadRow].join('\n')),
    );
    expect(read).toMatchObject({ playersOk: true, squadsOk: false, problems: ['squads'] });
    const [fields] = warn.mock.calls[0] as [Record<string, unknown>];
    const logged = JSON.stringify(fields);
    expect(logged).not.toContain('Secret');
    expect(logged).not.toContain(STEAM);
  });

  it('reports both problems and logs each once per minute', () => {
    vi.useFakeTimers();
    try {
      const { guard, warn } = makeGuard();
      const inspect = () =>
        guard.inspect(
          parseListPlayersDetailed(playersReply(unreadablePlayerRow)),
          parseListSquadsDetailed(['Teams: 1 (A)', squadRow].join('\n')),
        );
      expect(inspect().problems).toEqual(['players', 'squads']);
      expect(warn).toHaveBeenCalledTimes(2);
      inspect();
      expect(warn).toHaveBeenCalledTimes(2);
      vi.advanceTimersByTime(61_000);
      inspect();
      expect(warn).toHaveBeenCalledTimes(4);
    } finally {
      vi.useRealTimers();
    }
  });

  it('warns with the field names when ShowServerInfo yields no map', () => {
    const { guard, warn } = makeGuard();
    const raw = JSON.stringify({ ServerName_s: 'x', LayerName_s: 'Y' });
    guard.inspectServerInfo(raw, parseServerInfo(raw));
    const [fields] = warn.mock.calls[0] as [Record<string, unknown>];
    expect(fields).toMatchObject({ problem: 'server_info', keys: ['ServerName_s', 'LayerName_s'] });
  });

  it('stays quiet when ShowServerInfo has a map, or the reply is empty', () => {
    const { guard, warn } = makeGuard();
    const raw = JSON.stringify({ MapName_s: 'Gorodok_RAAS_v1' });
    guard.inspectServerInfo(raw, parseServerInfo(raw));
    guard.inspectServerInfo('', null);
    guard.inspectNextMap('', false);
    guard.inspectNextMap('Next level is Fallujah, layer is Fallujah_RAAS_v1', true);
    expect(warn).not.toHaveBeenCalled();
  });

  it('warns when ShowNextMap has an unknown sentence', () => {
    const { guard, warn } = makeGuard();
    guard.inspectNextMap('Upcoming layer: something', false);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  describe('a partly parsed reply', () => {
    it('distrusts a ListPlayers reply with some rows the parser dropped, keeping the parsed ones visible', () => {
      const { guard, warn } = makeGuard();
      const read = guard.inspect(
        parseListPlayersDetailed(playersReply(readablePlayerRow, unreadablePlayerRow)),
        parseListSquadsDetailed(''),
      );

      expect(read).toMatchObject({ playersOk: false, squadsOk: true, problems: ['players'] });
      expect(read.players).toHaveLength(1);
      const [fields, message] = warn.mock.calls[0] as [Record<string, unknown>, string];
      expect(message).toMatch(/rows the parser dropped/);
      expect(fields).toMatchObject({ problem: 'players', rows: 2, parsed: 1 });
      const logged = JSON.stringify(fields);
      expect(logged).not.toContain('Secret');
      expect(logged).not.toContain(STEAM);
    });

    it('distrusts a ListSquads reply with some squads the parser dropped', () => {
      const { guard, warn } = makeGuard();
      const read = guard.inspect(
        parseListPlayersDetailed(playersReply(readablePlayerRow)),
        parseListSquadsDetailed(
          ['Team ID: 1 (A)', squadRow, squadRow.replace('Locked: False', 'Locked: Maybe')].join(
            '\n',
          ),
        ),
      );

      expect(read).toMatchObject({ playersOk: true, squadsOk: false, problems: ['squads'] });
      expect(read.squads).toHaveLength(1);
      expect(warn.mock.calls[0]?.[1]).toMatch(/ListSquads reply has rows the parser dropped/);
    });

    it('emits a redacted rcon.roster_distrusted diagnostic event, once a minute per problem', () => {
      vi.useFakeTimers();
      try {
        const { guard, emit } = makeGuard();
        const inspect = () =>
          guard.inspect(
            parseListPlayersDetailed(playersReply(readablePlayerRow, unreadablePlayerRow)),
            parseListSquadsDetailed(''),
          );
        inspect();
        inspect();

        expect(emit).toHaveBeenCalledTimes(1);
        const event = emit.mock.calls[0]?.[0] as Record<string, unknown>;
        expect(event).toMatchObject({
          component: 'worker-rcon',
          kind: 'rcon.roster_distrusted',
          severity: 'warn',
          serverId: 'srv-1',
          payload: { problem: 'players', rows: 2, parsed: 1 },
        });
        expect(JSON.stringify(event)).not.toContain('Secret');
        expect(JSON.stringify(event)).not.toContain(STEAM);

        vi.advanceTimersByTime(61_000);
        inspect();
        expect(emit).toHaveBeenCalledTimes(2);
      } finally {
        vi.useRealTimers();
      }
    });

    it('works without a diag client', () => {
      const warn = vi.fn();
      const guard = new RosterParseGuard(
        { serverId: 'srv-1' } as Target,
        { log: { warn } } as unknown as SupervisorOptions,
      );

      const read = guard.inspect(
        parseListPlayersDetailed(playersReply(readablePlayerRow, unreadablePlayerRow)),
        parseListSquadsDetailed(''),
      );

      expect(read.playersOk).toBe(false);
      expect(warn).toHaveBeenCalledTimes(1);
    });
  });

  describe('a roster shorter than the server reports', () => {
    const inspectWith = (listed: number, reported: number | null) => {
      const { guard, warn, emit } = makeGuard();
      const read = guard.inspect(
        parseListPlayersDetailed(readablePlayers(listed)),
        parseListSquadsDetailed(''),
        reported,
      );
      return { read, warn, emit };
    };

    it('distrusts an empty roster while the server reports players', () => {
      const { read, warn, emit } = inspectWith(0, 30);

      expect(read).toMatchObject({ playersOk: false, problems: ['players'] });
      expect(warn.mock.calls[0]?.[0]).toMatchObject({
        problem: 'players',
        parsed: 0,
        reported: 30,
      });
      expect(emit).toHaveBeenCalledWith(
        expect.objectContaining({
          kind: 'rcon.roster_distrusted',
          payload: expect.objectContaining({ parsed: 0, reported: 30 }),
        }),
      );
    });

    it('distrusts a roster cut off well below the reported count', () => {
      expect(inspectWith(40, 80).read).toMatchObject({ playersOk: false, problems: ['players'] });
      expect(inspectWith(16, 20).read.playersOk).toBe(false);
    });

    it('trusts a roster within the slack for a player who joined between the two replies', () => {
      expect(inspectWith(17, 20).read.playersOk).toBe(true);
      expect(inspectWith(77, 80).read.playersOk).toBe(true);
      expect(inspectWith(75, 80).read.playersOk).toBe(true);
    });

    it('trusts an empty roster of an empty server and a small drift of a nearly empty one', () => {
      expect(inspectWith(0, 0).read).toMatchObject({ playersOk: true, problems: null });
      expect(inspectWith(0, 2).read.playersOk).toBe(true);
    });

    it('trusts a roster longer than the reported count', () => {
      expect(inspectWith(25, 20).read.playersOk).toBe(true);
    });

    it('does not judge by the count when the server reported none', () => {
      expect(inspectWith(0, null).read).toMatchObject({ playersOk: true, problems: null });
      expect(inspectWith(5, null).read.playersOk).toBe(true);
    });
  });
});
