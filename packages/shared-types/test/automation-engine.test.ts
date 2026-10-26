import { describe, expect, it, vi } from 'vitest';
import {
  type AutomationRuleInput,
  type AutomationTriggerInput,
  createInvalidActionReporter,
  evaluate,
} from '../src/automation-engine.js';

const SERVER_A = '00000000-0000-0000-0000-0000000000aa';
const SERVER_B = '00000000-0000-0000-0000-0000000000bb';

function rule(overrides: Partial<AutomationRuleInput>): AutomationRuleInput {
  return {
    id: 'rule-1',
    serverId: null,
    name: 'test rule',
    conditionType: 'chat_keyword',
    condition: { keyword: 'hello' },
    actionType: 'warn',
    action: { message: 'hi' },
    enabled: true,
    ...overrides,
  };
}

function trigger(overrides: Partial<AutomationTriggerInput>): AutomationTriggerInput {
  return { serverId: SERVER_A, now: new Date('2026-07-24T12:00:00.000Z'), ...overrides };
}

describe('evaluate — chat_keyword', () => {
  it('matches when the keyword is contained (case-insensitive by default)', () => {
    const matches = evaluate(trigger({ chatMessage: 'Well HELLO there' }), [
      rule({ conditionType: 'chat_keyword', condition: { keyword: 'hello' } }),
    ]);
    expect(matches).toHaveLength(1);
    expect(matches[0]?.matched).toMatchObject({ keyword: 'hello', match: 'contains' });
    expect(matches[0]?.actionType).toBe('warn');
  });

  it('does not match when the keyword is absent', () => {
    const matches = evaluate(trigger({ chatMessage: 'goodbye' }), [
      rule({ conditionType: 'chat_keyword', condition: { keyword: 'hello' } }),
    ]);
    expect(matches).toHaveLength(0);
  });

  it('respects caseSensitive matching', () => {
    const cfg = { keyword: 'Hello', caseSensitive: true };
    expect(evaluate(trigger({ chatMessage: 'hello' }), [rule({ condition: cfg })])).toHaveLength(0);
    expect(evaluate(trigger({ chatMessage: 'Hello' }), [rule({ condition: cfg })])).toHaveLength(1);
  });

  it('exact match requires the whole trimmed message to equal the keyword', () => {
    const cfg = { keyword: 'ready', match: 'exact' };
    expect(
      evaluate(trigger({ chatMessage: '  ready  ' }), [rule({ condition: cfg })]),
    ).toHaveLength(1);
    expect(
      evaluate(trigger({ chatMessage: 'ready set go' }), [rule({ condition: cfg })]),
    ).toHaveLength(0);
  });

  it('word match requires a whole-word hit', () => {
    const cfg = { keyword: 'ban', match: 'word' };
    expect(
      evaluate(trigger({ chatMessage: 'please ban him' }), [rule({ condition: cfg })]),
    ).toHaveLength(1);
    expect(
      evaluate(trigger({ chatMessage: 'urban legend' }), [rule({ condition: cfg })]),
    ).toHaveLength(0);
  });

  // #53 (#1176): without the `u` flag `\W` treated every Cyrillic letter as a
  // boundary, so a Russian 'word' rule degenerated into 'contains'.
  it('word match respects Cyrillic word boundaries', () => {
    const cfg = { keyword: 'бан', match: 'word' };
    expect(evaluate(trigger({ chatMessage: 'обанана' }), [rule({ condition: cfg })])).toHaveLength(
      0,
    );
    expect(evaluate(trigger({ chatMessage: 'банан' }), [rule({ condition: cfg })])).toHaveLength(0);
    expect(
      evaluate(trigger({ chatMessage: 'дайте БАН, пожалуйста' }), [rule({ condition: cfg })]),
    ).toHaveLength(1);
    expect(evaluate(trigger({ chatMessage: 'бан' }), [rule({ condition: cfg })])).toHaveLength(1);
  });

  it('never matches a chat rule when the trigger carries no chat message', () => {
    const matches = evaluate(trigger({ playerCount: 50 }), [
      rule({ conditionType: 'chat_keyword' }),
    ]);
    expect(matches).toHaveLength(0);
  });

  it('drops a chat rule whose condition config is invalid', () => {
    expect(
      evaluate(trigger({ chatMessage: 'hello' }), [
        rule({ conditionType: 'chat_keyword', condition: { keyword: '' } }),
      ]),
    ).toHaveLength(0);
  });
});

describe('evaluate — player_count', () => {
  const pcRule = (condition: unknown) =>
    rule({
      conditionType: 'player_count',
      condition,
      actionType: 'notify_admin',
      action: { message: 'seeding' },
    });

  it('matches when count is over the gte threshold', () => {
    const matches = evaluate(trigger({ playerCount: 80 }), [
      pcRule({ operator: 'gte', threshold: 60 }),
    ]);
    expect(matches).toHaveLength(1);
    expect(matches[0]?.matched).toMatchObject({ observed: 80, threshold: 60, operator: 'gte' });
  });

  it('does not match when count is under the threshold', () => {
    expect(
      evaluate(trigger({ playerCount: 40 }), [pcRule({ operator: 'gte', threshold: 60 })]),
    ).toHaveLength(0);
  });

  it('supports lt / lte / gt / eq operators at the boundary', () => {
    expect(
      evaluate(trigger({ playerCount: 0 }), [pcRule({ operator: 'lte', threshold: 0 })]),
    ).toHaveLength(1);
    expect(
      evaluate(trigger({ playerCount: 1 }), [pcRule({ operator: 'eq', threshold: 1 })]),
    ).toHaveLength(1);
    expect(
      evaluate(trigger({ playerCount: 2 }), [pcRule({ operator: 'eq', threshold: 1 })]),
    ).toHaveLength(0);
    expect(
      evaluate(trigger({ playerCount: 5 }), [pcRule({ operator: 'lt', threshold: 6 })]),
    ).toHaveLength(1);
    expect(
      evaluate(trigger({ playerCount: 7 }), [pcRule({ operator: 'gt', threshold: 6 })]),
    ).toHaveLength(1);
  });

  it('never matches when the trigger carries no player count', () => {
    expect(evaluate(trigger({ chatMessage: 'x' }), [pcRule({ threshold: 1 })])).toHaveLength(0);
  });
});

describe('evaluate — time_of_day', () => {
  const todRule = (condition: unknown) =>
    rule({
      conditionType: 'time_of_day',
      condition,
      actionType: 'notify_admin',
      action: { message: 'night' },
    });

  it('matches inside a same-day UTC window', () => {
    const matches = evaluate(trigger({ now: new Date('2026-07-24T12:00:00Z') }), [
      todRule({ startMinute: 600, endMinute: 800, timezone: 'UTC' }),
    ]);
    expect(matches).toHaveLength(1);
    expect(matches[0]?.matched).toMatchObject({ minute: 720 });
  });

  it('does not match outside the window', () => {
    expect(
      evaluate(trigger({ now: new Date('2026-07-24T12:00:00Z') }), [
        todRule({ startMinute: 0, endMinute: 300, timezone: 'UTC' }),
      ]),
    ).toHaveLength(0);
  });

  it('matches an overnight window that wraps past midnight', () => {
    expect(
      evaluate(trigger({ now: new Date('2026-07-24T01:00:00Z') }), [
        todRule({ startMinute: 1380, endMinute: 120, timezone: 'UTC' }),
      ]),
    ).toHaveLength(1);
  });

  it('restricts to configured weekdays', () => {
    expect(
      evaluate(trigger({ now: new Date('2026-07-24T12:00:00Z') }), [
        todRule({ startMinute: 0, endMinute: 1439, timezone: 'UTC', weekdays: [5] }),
      ]),
    ).toHaveLength(1);
    expect(
      evaluate(trigger({ now: new Date('2026-07-24T12:00:00Z') }), [
        todRule({ startMinute: 0, endMinute: 1439, timezone: 'UTC', weekdays: [0] }),
      ]),
    ).toHaveLength(0);
  });

  it('ties the after-midnight part of an overnight window to its start weekday (#1178)', () => {
    const friday2300To0200 = todRule({
      startMinute: 1380,
      endMinute: 120,
      timezone: 'UTC',
      weekdays: [5],
    });
    // Friday 2026-07-24 23:30 and Saturday 00:30 both belong to the Friday window.
    expect(
      evaluate(trigger({ now: new Date('2026-07-24T23:30:00Z') }), [friday2300To0200]),
    ).toHaveLength(1);
    expect(
      evaluate(trigger({ now: new Date('2026-07-25T00:30:00Z') }), [friday2300To0200]),
    ).toHaveLength(1);
    // Friday 00:30 belongs to the Thursday window, Saturday 23:30 to Saturday's.
    expect(
      evaluate(trigger({ now: new Date('2026-07-24T00:30:00Z') }), [friday2300To0200]),
    ).toHaveLength(0);
    expect(
      evaluate(trigger({ now: new Date('2026-07-25T23:30:00Z') }), [friday2300To0200]),
    ).toHaveLength(0);
  });

  it('honours the configured timezone', () => {
    expect(
      evaluate(trigger({ now: new Date('2026-07-24T23:00:00Z') }), [
        todRule({ startMinute: 470, endMinute: 490, timezone: 'Asia/Tokyo' }),
      ]),
    ).toHaveLength(1);
  });

  it('does not match (and does not throw) when the timezone is unresolvable', () => {
    expect(
      evaluate(trigger({ now: new Date('2026-07-24T12:00:00Z') }), [
        todRule({ startMinute: 0, endMinute: 1439, timezone: 'Not/AZone' }),
      ]),
    ).toHaveLength(0);
  });
});

describe('evaluate — player_flag', () => {
  const flagRule = (condition: unknown) =>
    rule({
      conditionType: 'player_flag',
      condition,
      actionType: 'warn',
      action: { message: 'watched' },
    });

  it('matches when a required flag is present', () => {
    const matches = evaluate(trigger({ playerFlags: ['vip', 'watched'] }), [
      flagRule({ flag: 'watched', present: true }),
    ]);
    expect(matches).toHaveLength(1);
    expect(matches[0]?.matched).toMatchObject({ flag: 'watched', has: true });
  });

  it('does not match when the required flag is absent', () => {
    expect(
      evaluate(trigger({ playerFlags: ['vip'] }), [flagRule({ flag: 'watched', present: true })]),
    ).toHaveLength(0);
  });

  it('matches on absence when present=false', () => {
    expect(
      evaluate(trigger({ playerFlags: ['vip'] }), [flagRule({ flag: 'watched', present: false })]),
    ).toHaveLength(1);
  });

  it('never matches when the trigger carries no flags', () => {
    expect(evaluate(trigger({ chatMessage: 'x' }), [flagRule({ flag: 'watched' })])).toHaveLength(
      0,
    );
  });
});

describe('evaluate — scoping & guards', () => {
  it('skips disabled rules', () => {
    expect(evaluate(trigger({ chatMessage: 'hello' }), [rule({ enabled: false })])).toHaveLength(0);
  });

  it('a server-scoped rule ignores other servers', () => {
    expect(
      evaluate(trigger({ serverId: SERVER_B, chatMessage: 'hello' }), [
        rule({ serverId: SERVER_A }),
      ]),
    ).toHaveLength(0);
    expect(
      evaluate(trigger({ serverId: SERVER_A, chatMessage: 'hello' }), [
        rule({ serverId: SERVER_A }),
      ]),
    ).toHaveLength(1);
  });

  it('a global rule matches every server', () => {
    expect(
      evaluate(trigger({ serverId: SERVER_B, chatMessage: 'hello' }), [rule({ serverId: null })]),
    ).toHaveLength(1);
  });

  it('drops a rule whose action config is invalid', () => {
    expect(
      evaluate(trigger({ chatMessage: 'hello' }), [
        rule({ actionType: 'rcon_command', action: { command: 'NotACommand' } }),
      ]),
    ).toHaveLength(0);
  });

  // A rule saved before layer ids were required (#260) stops parsing; the engine must say so.
  it('reports a matched rule whose layer argument is a display name instead of dropping it silently', () => {
    const stale = rule({
      actionType: 'rcon_command',
      action: { command: 'AdminSetNextLayer', args: ['Narva RAAS v1'] },
    });
    const reported: AutomationRuleInput[] = [];
    const matches = evaluate(trigger({ chatMessage: 'hello' }), [stale], {
      onInvalidAction: (skipped) => reported.push(skipped),
    });
    expect(matches).toHaveLength(0);
    expect(reported).toEqual([stale]);
  });

  it('does not report an invalid action for a rule whose condition did not match', () => {
    const reported: AutomationRuleInput[] = [];
    evaluate(
      trigger({ chatMessage: 'goodbye' }),
      [rule({ actionType: 'rcon_command', action: { command: 'NotACommand' } })],
      { onInvalidAction: (skipped) => reported.push(skipped) },
    );
    expect(reported).toEqual([]);
  });

  it.each(['chat_keyword', 'player_count', 'time_of_day', 'player_flag'] as const)(
    'drops a %s rule whose condition config is empty',
    (conditionType) => {
      expect(
        evaluate(trigger({ chatMessage: 'hello' }), [rule({ conditionType, condition: {} })]),
      ).toHaveLength(0);
    },
  );

  it('matches a kick rule and carries its reason', () => {
    const matches = evaluate(trigger({ chatMessage: 'hello' }), [
      rule({ actionType: 'kick', action: { reason: 'spam' } }),
    ]);
    expect(matches).toHaveLength(1);
    expect(matches[0]).toMatchObject({ actionType: 'kick', action: { reason: 'spam' } });
  });

  it.each(['rcon_command', 'kick', 'warn', 'notify_admin'] as const)(
    'drops a %s rule whose action config is empty',
    (actionType) => {
      expect(
        evaluate(trigger({ chatMessage: 'hello' }), [rule({ actionType, action: {} })]),
      ).toHaveLength(0);
    },
  );

  it('matches a rule of every action type with a valid action', () => {
    const actions = {
      rcon_command: { command: 'AdminEndMatch' },
      kick: { reason: 'spam' },
      warn: { message: 'hi' },
      notify_admin: { message: 'look' },
    } as const;
    for (const [actionType, action] of Object.entries(actions)) {
      const matches = evaluate(trigger({ chatMessage: 'hello' }), [
        rule({ actionType: actionType as keyof typeof actions, action }),
      ]);
      expect(matches).toHaveLength(1);
      expect(matches[0]).toMatchObject({ actionType, action });
    }
  });

  it('carries the player ref onto the match', () => {
    const player = { playerId: 'p1', steamId64: '76561190000000001', eosId: null, name: 'Alice' };
    const matches = evaluate(trigger({ chatMessage: 'hello', player }), [rule({})]);
    expect(matches[0]?.player).toEqual(player);
  });
});

describe('createInvalidActionReporter', () => {
  const stale = rule({
    id: 'stale-rule',
    name: 'night map',
    actionType: 'rcon_command',
    action: { command: 'AdminSetNextLayer', args: ['Narva RAAS v1'] },
  });

  it('logs the rule and what is wrong with its action', () => {
    const log = { warn: vi.fn() };
    createInvalidActionReporter()(log, stale);
    expect(log.warn).toHaveBeenCalledTimes(1);
    const [fields, message] = log.warn.mock.calls[0] as [Record<string, unknown>, string];
    expect(fields).toMatchObject({
      ruleId: 'stale-rule',
      ruleName: 'night map',
      actionType: 'rcon_command',
      issues: ['AdminSetNextLayer expects a Squad layer id such as Kohat_RAAS_v2'],
    });
    expect(message).toContain('save the rule again');
  });

  it('logs no issues for a rule whose action validates again', () => {
    const log = { warn: vi.fn() };
    const fixed = { ...stale, action: { command: 'AdminSetNextLayer', args: ['Narva_RAAS_v1'] } };
    createInvalidActionReporter()(log, fixed);
    expect(log.warn).toHaveBeenCalledTimes(1);
    expect(log.warn.mock.calls[0]?.[0]).toMatchObject({ issues: [] });
  });

  it('reports a rule once per interval and each rule on its own clock', () => {
    const log = { warn: vi.fn() };
    let clock = 0;
    const report = createInvalidActionReporter(1_000, () => clock);
    report(log, stale);
    clock = 999;
    report(log, stale);
    expect(log.warn).toHaveBeenCalledTimes(1);
    report(log, { ...stale, id: 'other-rule' });
    expect(log.warn).toHaveBeenCalledTimes(2);
    clock = 1_000;
    report(log, stale);
    expect(log.warn).toHaveBeenCalledTimes(3);
  });
});
