import { expect, it } from 'vitest';
import { LogFeedMonitor } from '../../src/log-ingest/match/log-lost.js';

const SERVER_ID = 'server-1';
const START = Date.parse('2026-09-20T10:00:00.000Z');

it('keeps the newest line time and ignores older lines re-read after it', () => {
  const monitor = new LogFeedMonitor(() => START);
  monitor.recordLine(SERVER_ID, new Date(START - 1_000));
  monitor.recordLine(SERVER_ID, new Date(START - 5_000));

  expect(monitor.observation(SERVER_ID).lastLineAt?.getTime()).toBe(START - 1_000);
});

it('records a line stamped ahead of the clock as the time it was received', () => {
  let clock = START;
  const monitor = new LogFeedMonitor(() => clock);
  monitor.recordLine(SERVER_ID, new Date(START + 365 * 24 * 60 * 60 * 1000));

  expect(monitor.observation(SERVER_ID).lastLineAt?.getTime()).toBe(START);

  clock += 60_000;
  monitor.recordLine(SERVER_ID, new Date(clock - 1_000));
  expect(monitor.observation(SERVER_ID).lastLineAt?.getTime()).toBe(clock - 1_000);
});

it('reports no line for a server that delivered none and the process start for a server never attached', () => {
  const monitor = new LogFeedMonitor(() => START);

  expect(monitor.observation(SERVER_ID)).toEqual({
    observedSince: new Date(START),
    lastLineAt: null,
  });
});

it('measures the observation from the first attach and keeps it across redials', () => {
  let clock = START;
  const monitor = new LogFeedMonitor(() => clock);
  clock += 60_000;
  monitor.attach(SERVER_ID);
  clock += 60_000;
  monitor.attach(SERVER_ID);

  expect(monitor.observation(SERVER_ID).observedSince.getTime()).toBe(START + 60_000);
});
