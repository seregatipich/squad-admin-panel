import { describe, expect, it } from 'vitest';
import { findLastCron5Occurrence, isValidCron5, parseCron5 } from '../src/cron5.js';

describe('parseCron5 / isValidCron5', () => {
  it('parses a well-formed 5-field expression', () => {
    const expr = parseCron5('0 10 * * 6');
    expect(expr).toEqual({
      minute: [0],
      hour: [10],
      dayOfMonth: null,
      month: null,
      dayOfWeek: [6],
      dayOfMonthStar: true,
      dayOfWeekStar: false,
    });
  });

  it('parses comma lists and step expressions', () => {
    const expr = parseCron5('0,30 */6 1,15 * *');
    expect(expr.minute).toEqual([0, 30]);
    expect(expr.hour).toEqual([0, 6, 12, 18]);
    expect(expr.dayOfMonth).toEqual([1, 15]);

    const numericStart = parseCron5('* * 5/10 * *');
    expect(numericStart.dayOfMonth).toEqual([5, 15, 25]);
  });

  it('rejects an expression without exactly 5 fields', () => {
    expect(isValidCron5('* * * *')).toBe(false);
    expect(isValidCron5('* * * * * *')).toBe(false);
  });

  it('rejects out-of-range values', () => {
    expect(isValidCron5('60 * * * *')).toBe(false);
    expect(isValidCron5('* 24 * * *')).toBe(false);
    expect(isValidCron5('* * 32 * *')).toBe(false);
    expect(isValidCron5('* * * 13 *')).toBe(false);
    expect(isValidCron5('* * * * 7')).toBe(false);
  });

  it('rejects ranges and non-standard extensions', () => {
    expect(isValidCron5('0 1-5 * * *')).toBe(false);
    expect(isValidCron5('0 0 * * 6L')).toBe(false);
  });

  it('accepts a valid expression', () => {
    expect(isValidCron5('*/2 * * * *')).toBe(true);
  });

  it('rejects a step expression with a non-positive step', () => {
    expect(isValidCron5('*/0 * * * *')).toBe(false);
  });
});

describe('findLastCron5Occurrence', () => {
  it('finds a quarterly occurrence more than 40 days behind `now` (#1014)', () => {
    // Quarterly cron, cursor ~235 days behind; latest occurrence is 2026-07-01.
    const occurrence = findLastCron5Occurrence(
      '0 0 1 1,4,7,10 *',
      new Date('2026-02-05T00:00:00.000Z'),
      new Date('2026-09-28T00:00:00.000Z'),
    );
    expect(occurrence?.toISOString()).toBe('2026-07-01T00:00:00.000Z');
  });

  it('finds an annual occurrence after a full year of downtime', () => {
    const occurrence = findLastCron5Occurrence(
      '0 0 1 1 *',
      new Date('2025-01-02T00:00:00.000Z'),
      new Date('2026-09-28T00:00:00.000Z'),
    );
    expect(occurrence?.toISOString()).toBe('2026-01-01T00:00:00.000Z');
  });

  it('returns the latest of several minutes listed within one hour', () => {
    const occurrence = findLastCron5Occurrence(
      '5,35,20 9 * * *',
      new Date('2026-09-20T00:00:00.000Z'),
      new Date('2026-09-28T09:30:00.000Z'),
    );
    expect(occurrence?.toISOString()).toBe('2026-09-28T09:20:00.000Z');
  });

  it('collapses multiple missed daily occurrences after a long pause to the single latest one', () => {
    // A daily 00:00 task paused for 100 days fires once, at the most recent midnight.
    const occurrence = findLastCron5Occurrence(
      '0 0 * * *',
      new Date('2026-06-20T00:00:01.000Z'),
      new Date('2026-09-28T12:00:00.000Z'),
    );
    expect(occurrence?.toISOString()).toBe('2026-09-28T00:00:00.000Z');
  });

  it('returns null when the range contains no occurrence', () => {
    const occurrence = findLastCron5Occurrence(
      '0 10 * * 6',
      new Date('2026-07-01T00:00:00.000Z'),
      new Date('2026-07-02T00:00:00.000Z'),
    );
    expect(occurrence).toBeNull();
  });

  it('returns null when `from` is after `to`', () => {
    const occurrence = findLastCron5Occurrence(
      '0 10 * * 6',
      new Date('2026-07-14T00:00:00.000Z'),
      new Date('2026-07-01T00:00:00.000Z'),
    );
    expect(occurrence).toBeNull();
  });

  it('matches either day field when both day-of-month and day-of-week are restricted', () => {
    // 2026-07-01 is a Wednesday (day-of-month hit), 2026-07-04 a Saturday (day-of-week hit).
    const from = new Date('2026-06-30T00:00:00.000Z');
    expect(
      findLastCron5Occurrence(
        '0 10 1 * 6',
        from,
        new Date('2026-07-03T00:00:00.000Z'),
      )?.toISOString(),
    ).toBe('2026-07-01T10:00:00.000Z');
    expect(
      findLastCron5Occurrence(
        '0 10 1 * 6',
        from,
        new Date('2026-07-05T00:00:00.000Z'),
      )?.toISOString(),
    ).toBe('2026-07-04T10:00:00.000Z');
  });

  it('honours a day-of-week only restriction', () => {
    const occurrence = findLastCron5Occurrence(
      '0 10 * * 6',
      new Date('2026-07-01T00:00:00.000Z'),
      new Date('2026-07-14T23:59:00.000Z'),
    );
    expect(occurrence?.toISOString()).toBe('2026-07-11T10:00:00.000Z');
  });

  it('skips a candidate before `from` on the first day, then finds none', () => {
    const occurrence = findLastCron5Occurrence(
      '0 10 * * *',
      new Date('2026-07-11T10:30:00.000Z'),
      new Date('2026-07-11T12:00:00.000Z'),
    );
    expect(occurrence).toBeNull();
  });

  it('skips candidates after `to` on the last day and returns the latest one inside the window', () => {
    const occurrence = findLastCron5Occurrence(
      '0 10,12 * * *',
      new Date('2026-07-11T09:00:00.000Z'),
      new Date('2026-07-11T11:00:00.000Z'),
    );
    expect(occurrence?.toISOString()).toBe('2026-07-11T10:00:00.000Z');
  });

  it('scans every minute of a wildcard hour and every hour of a wildcard minute', () => {
    const to = new Date('2026-07-11T15:45:30.000Z');
    const from = new Date('2026-07-11T00:00:00.000Z');
    expect(findLastCron5Occurrence('30 * * * *', from, to)?.toISOString()).toBe(
      '2026-07-11T15:30:00.000Z',
    );
    expect(findLastCron5Occurrence('* 10 * * *', from, to)?.toISOString()).toBe(
      '2026-07-11T10:59:00.000Z',
    );
  });
});

describe('findLastCron5Occurrence day-field rule', () => {
  const occursOn = (expression: string, day: string) =>
    findLastCron5Occurrence(
      expression,
      new Date(`${day}T00:00:00.000Z`),
      new Date(`${day}T00:00:30.000Z`),
    ) !== null;

  it('ANDs a stepped day-of-month with day-of-week', () => {
    expect(
      findLastCron5Occurrence(
        '0 12 */2 * 1',
        new Date('2026-10-13T11:00:00.000Z'),
        new Date('2026-10-13T12:00:30.000Z'),
      ),
    ).toBeNull();
  });

  it('ANDs a restricted day-of-month with a stepped day-of-week', () => {
    // 2026-10-06 is a Tuesday (day 6): an even weekday, not day 1.
    expect(
      findLastCron5Occurrence(
        '0 12 1 * */2',
        new Date('2026-10-06T11:00:00.000Z'),
        new Date('2026-10-06T12:00:30.000Z'),
      ),
    ).toBeNull();
  });

  it('still fires an OR-ed day-of-week on its own day', () => {
    // 2026-07-11 is a Saturday that is not day 1 of the month.
    expect(
      findLastCron5Occurrence(
        '0 0 1 * 6',
        new Date('2026-07-11T00:00:00.000Z'),
        new Date('2026-07-11T00:00:30.000Z'),
      )?.toISOString(),
    ).toBe('2026-07-11T00:00:00.000Z');
  });

  it('ORs day-of-month and day-of-week when both are restricted', () => {
    expect(occursOn('0 0 1 * 6', '2026-07-01')).toBe(true);
    expect(occursOn('0 0 1 * 6', '2026-07-11')).toBe(true);
    expect(occursOn('0 0 1 * 6', '2026-07-02')).toBe(false);
  });

  it('ANDs a stepped day-of-month with day-of-week like Vixie cron (#1183)', () => {
    expect(occursOn('0 0 */2 * 1', '2026-09-28')).toBe(false);
    expect(occursOn('0 0 */2 * 1', '2026-09-21')).toBe(true);
    expect(occursOn('0 0 */2 * 1', '2026-09-23')).toBe(false);
  });

  it('rejects a day outside a day-of-month-only expression', () => {
    expect(occursOn('0 0 1 * *', '2026-07-02')).toBe(false);
  });
});
