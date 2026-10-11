import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Regression #1315: the web `LiveEvent` union declared `match.started` and `match.ended`, and two
 * widgets subscribed to them, but the API never published such frames — the subscriptions were
 * silently dead. The API and the web client now import one union
 * (`packages/shared-types/src/live-events.ts`), so a frame type known to only one side cannot
 * exist; these tests pin the content of that union.
 */
const UNION_FILE = path.resolve(__dirname, '../../../packages/shared-types/src/live-events.ts');

function liveEventTypes(): Set<string> {
  const source = readFileSync(UNION_FILE, 'utf8');
  const start = source.indexOf('export type LiveEvent =');
  if (start < 0) throw new Error(`no LiveEvent union in ${UNION_FILE}`);
  const union = source.slice(start, source.indexOf('\n\n', start));
  return new Set(Array.from(union.matchAll(/^\s+type: '([^']+)';$/gm), (match) => match[1] ?? ''));
}

describe('live event union', () => {
  it('is read from the one shared declaration the API and the web client import', () => {
    const web = readFileSync(path.resolve(__dirname, '../src/lib/live-bus.ts'), 'utf8');
    const api = readFileSync(path.resolve(__dirname, '../../api/src/plugins/live-bus.ts'), 'utf8');

    expect(liveEventTypes().size).toBeGreaterThan(10);
    for (const source of [web, api]) {
      expect(source).not.toContain('export type LiveEvent =');
      expect(source).toContain("'@squad/shared-types'");
    }
  });

  /**
   * Regression #1300/#829: the API `vote.ended` payload omitted `server_id` although log-ingest
   * publishes it (`apps/workers/log-ingest/src/vote/store.ts`), so API-side code typed against
   * the union could not read it.
   */
  it('declares the server_id that log-ingest publishes in the vote.ended payload', () => {
    const source = readFileSync(UNION_FILE, 'utf8');
    const start = source.indexOf("type: 'vote.ended';");
    const block = source.slice(start, source.indexOf("type: 'report.created';", start));

    expect(start).toBeGreaterThan(0);
    expect(block).toContain('server_id: string;');
  });

  /**
   * Worker-published frames the API deliberately does not model: `banname.matched` is sent to the
   * live-bus channel by log-ingest but has no consumer, and the Redis bridge drops it
   * (`apps/api/test/live-bus-redis-frames.test.ts`); `bansync.*` is kept off the channel
   * (`apps/workers/ban-sync/src/events.ts`). Modelling one of them means choosing its audience,
   * so it must be a deliberate change that edits this list.
   */
  it('keeps worker-only frame types out of the union', () => {
    const workerOnly = ['banname.matched', 'bansync.completed', 'bansync.failed'];
    const types = liveEventTypes();

    expect(workerOnly.filter((type) => types.has(type))).toEqual([]);
  });
});
