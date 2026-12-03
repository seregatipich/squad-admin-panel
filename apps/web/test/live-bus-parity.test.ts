import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Regression #1315: the web `LiveEvent` union declared `match.started` and `match.ended`, and two
 * widgets subscribed to them, but the API never published such frames — the subscriptions were
 * silently dead. The union now lives in one declaration
 * (`packages/shared-types/src/live-events.ts`) that the web client imports instead of redeclaring,
 * so these tests pin its content against the frames garnison-backend publishes.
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
  it('is read from the one shared declaration the web client imports', () => {
    const web = readFileSync(path.resolve(__dirname, '../src/lib/live-bus.ts'), 'utf8');

    expect(liveEventTypes().size).toBeGreaterThan(10);
    expect(web).not.toContain('export type LiveEvent =');
    expect(web).toContain("'@squad/shared-types'");
  });

  /**
   * Backend-internal frames the live bus deliberately does not carry: `banname.matched` has no
   * consumer and the backend's bridge drops it; `bansync.*` is kept off the channel. Modelling one
   * of them means choosing its audience, so it must be a deliberate change that edits this list.
   */
  it('keeps worker-only frame types out of the union', () => {
    const workerOnly = ['banname.matched', 'bansync.completed', 'bansync.failed'];
    const types = liveEventTypes();

    expect(workerOnly.filter((type) => types.has(type))).toEqual([]);
  });
});
