import { describe, expect, it } from 'vitest';
import { parseReconcileArgs } from '../src/dossier/reconcile-cli.js';

describe('parseReconcileArgs', () => {
  it('defaults to a dry run over every row', () => {
    expect(parseReconcileArgs([])).toEqual({});
  });

  it('reads --repair and --retained-only in any order', () => {
    expect(parseReconcileArgs(['--repair', '--retained-only'])).toEqual({
      repair: true,
      retainedOnly: true,
    });
    expect(parseReconcileArgs(['--retained-only'])).toEqual({ retainedOnly: true });
  });

  it('refuses an unknown argument instead of silently running a different mode', () => {
    expect(() => parseReconcileArgs(['--repiar'])).toThrow(/unknown argument --repiar/);
  });
});
