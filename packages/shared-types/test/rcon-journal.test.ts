import { describe, expect, it } from 'vitest';
import {
  buildJournalRecord,
  isRconPollTraffic,
  journalRecordFromFields,
  journalRecordToFields,
  RCON_JOURNAL_REPLY_MAX_BYTES,
  type RconJournalEvent,
} from '../src/rcon-journal.js';

const SERVER_ID = '019dbac8-ceb0-77ab-859b-bfa9a282ee2c';
const PLAYER_ID = '019dbac8-ceb0-77ab-859b-bfa9a282ee2d';
const NOW = Date.UTC(2026, 9, 27, 12, 0, 0);

function event(overrides: Partial<RconJournalEvent> = {}): RconJournalEvent {
  return {
    phase: 'sent',
    command: 'AdminBroadcast hello',
    requestId: 'req-1',
    source: 'api:server.broadcast',
    actorPlayerId: PLAYER_ID,
    ...overrides,
  };
}

function build(overrides: Partial<RconJournalEvent> = {}, password?: string) {
  return buildJournalRecord(SERVER_ID, event(overrides), password, NOW);
}

describe('buildJournalRecord', () => {
  it('attributes the row: server, request, source, actor and time', () => {
    const record = build();

    expect(record).toMatchObject({
      server_id: SERVER_ID,
      request_id: 'req-1',
      source: 'api:server.broadcast',
      actor_player_id: PLAYER_ID,
      phase: 'sent',
      verb: 'AdminBroadcast',
      ts: '2026-10-27T12:00:00.000Z',
    });
    expect(record.id).toMatch(/^[0-9a-f-]{36}$/);
  });

  it.each([
    ['AdminBroadcast Server restart in five minutes', 'AdminBroadcast', '[text 30 chars]'],
    ['AdminWarn 76561198000000001 stop that now', 'AdminWarn', '76561198000000001 [text 13 chars]'],
    ['AdminKick 76561198000000001 racism', 'AdminKick', '76561198000000001 [text 6 chars]'],
    [
      'AdminBan 76561198000000001 7d cheating, 3 reports',
      'AdminBan',
      '76561198000000001 7d [text 19 chars]',
    ],
  ])('replaces the free text of %s by its length and keeps the target', (command, verb, args) => {
    const record = build({ command });

    expect(record.verb).toBe(verb);
    expect(record.args_redacted).toBe(args);
  });

  it('keeps the arguments of a command that carries no free text', () => {
    expect(build({ command: 'AdminSetNextLayer Gorodok_RAAS_v1' }).args_redacted).toBe(
      'Gorodok_RAAS_v1',
    );
    expect(build({ command: 'AdminEndMatch' }).args_redacted).toBeNull();
  });

  it('never stores the connection password, in the command, the reply or the arguments', () => {
    const canary = 'hunter2-canary-secret';
    const record = build(
      {
        command: `AdminSetNextLayer ${canary}`,
        phase: 'replied',
        reply: `echo ${canary} echo`,
      },
      canary,
    );

    expect(JSON.stringify(record)).not.toContain(canary);
    expect(record.args_redacted).toBe('[redacted]');
    expect(record.reply_redacted).toBe('echo [redacted] echo');
  });

  it('removes free text from a reply that echoes it', () => {
    const record = build({
      command: 'AdminWarn 76561198000000001 you are warned',
      phase: 'replied',
      reply: 'Remote admin has warned player: you are warned',
    });

    expect(record.reply_redacted).toBe('Remote admin has warned player: [text]');
  });

  it('keeps only the size of a list reply', () => {
    const reply = 'ID: 1 | Online IDs: EOS: 0002abc | Name: Somebody | Team ID: 1';
    const record = build({ command: 'ListPlayers', source: 'tool', phase: 'replied', reply });

    expect(record.reply_redacted).toBeNull();
    expect(record.reply_bytes).toBe(new TextEncoder().encode(reply).byteLength);
  });

  it('cuts a stored reply to 512 bytes without splitting a character', () => {
    const record = build({
      command: 'AdminEndMatch',
      phase: 'replied',
      reply: 'я'.repeat(600),
    });

    expect(
      new TextEncoder().encode(record.reply_redacted as string).byteLength,
    ).toBeLessThanOrEqual(RCON_JOURNAL_REPLY_MAX_BYTES);
    expect(record.reply_bytes).toBe(1200);
  });

  it('marks a known rejection text and calls everything else unknown, never accepted', () => {
    const rejected = build({
      command: 'AdminKick 99 reason',
      phase: 'replied',
      reply: 'ERROR: Unable to find player with name or id (99)',
    });
    const other = build({
      command: 'AdminKick 99 reason',
      phase: 'replied',
      reply: 'Kicked player 99',
    });

    expect(rejected.reply_verdict).toBe('rejected');
    expect(other.reply_verdict).toBe('unknown');
    expect(build().reply_verdict).toBeNull();
  });

  it('records a command refused before it was built by its name and reason', () => {
    const record = build({
      phase: 'refused',
      command: null,
      verb: 'AdminKick',
      reason: 'invalid_request',
    });

    expect(record).toMatchObject({
      verb: 'AdminKick',
      reason: 'invalid_request',
      args_redacted: null,
    });
  });

  it('names an unattributed caller unknown instead of leaving the source empty', () => {
    expect(build({ source: '' }).source).toBe('unknown');
  });
});

describe('isRconPollTraffic', () => {
  it('skips the pollers own commands only', () => {
    expect(isRconPollTraffic('ListPlayers', 'poll')).toBe(true);
    expect(isRconPollTraffic('ShowServerInfo', 'keepalive')).toBe(true);
  });

  it('journals a poll verb sent by anything else and any other verb from the poller', () => {
    expect(isRconPollTraffic('ListPlayers', 'unknown')).toBe(false);
    expect(isRconPollTraffic('ListPlayers', 'worker:script')).toBe(false);
    expect(isRconPollTraffic('AdminKick 1 x', 'poll')).toBe(false);
    expect(isRconPollTraffic('SomethingNew', 'poll')).toBe(false);
  });
});

describe('journal edge shapes', () => {
  it('keeps a kept-argument verb without free text as its arguments only', () => {
    const record = build({ command: 'AdminWarn 76561198000000001' });

    expect(record.args_redacted).toBe('76561198000000001');
  });

  it('names the verb unknown when a refusal carries neither a command nor a verb', () => {
    const record = build({ command: null, phase: 'refused' });

    expect(record.verb).toBe('unknown');
    expect(record.args_redacted).toBeNull();
  });

  it('reads the numeric reply size and duration back from the stream entry', () => {
    const record = build({ reply: 'ok', durationMs: 12, phase: 'replied' });

    expect(journalRecordFromFields(journalRecordToFields(record))).toMatchObject({
      reply_bytes: 2,
      duration_ms: 12,
    });
  });
});

describe('journal rollup and connection fields', () => {
  const CONNECTION_ID = '019dbac8-ceb0-77ab-859b-bfa9a282ee2e';
  const MINUTE_START = Date.UTC(2026, 9, 27, 11, 59, 0);

  it('stores a poll rollup dated by its minute, with the counts of that minute', () => {
    const record = build({
      phase: 'rollup',
      command: 'ListPlayers',
      requestId: null,
      source: 'poll',
      connectionId: CONNECTION_ID,
      at: MINUTE_START,
      durationMs: 41,
      rollup: { count: 12, errors: 1, maxDurationMs: 88 },
    });

    expect(record).toMatchObject({
      phase: 'rollup',
      verb: 'ListPlayers',
      ts: new Date(MINUTE_START).toISOString(),
      connection_id: CONNECTION_ID,
      poll_count: 12,
      poll_errors: 1,
      duration_ms: 41,
      duration_max_ms: 88,
      reply_redacted: null,
    });
  });

  it('leaves the rollup columns empty on an ordinary command', () => {
    const record = build();

    expect(record).toMatchObject({
      connection_id: null,
      poll_count: null,
      poll_errors: null,
      duration_max_ms: null,
    });
  });

  it('reads the rollup counts back from the stream entry as numbers', () => {
    const record = build({
      phase: 'rollup',
      command: 'ListSquads',
      connectionId: CONNECTION_ID,
      rollup: { count: 3, errors: 0, maxDurationMs: 9 },
    });

    expect(journalRecordFromFields(journalRecordToFields(record))).toEqual(record);
  });
});

describe('journal stream fields', () => {
  it('round-trips a record, leaving null fields out of the entry', () => {
    const record = build({ command: 'AdminEndMatch' });
    const fields = journalRecordToFields(record);

    expect(fields).not.toContain('args_redacted');
    expect(journalRecordFromFields(fields)).toEqual(record);
  });

  it('reads a malformed entry as null', () => {
    expect(journalRecordFromFields(['phase', 'sent'])).toBeNull();
    expect(
      journalRecordFromFields(journalRecordToFields({ ...build(), phase: 'applied' as never })),
    ).toBeNull();
  });
});
