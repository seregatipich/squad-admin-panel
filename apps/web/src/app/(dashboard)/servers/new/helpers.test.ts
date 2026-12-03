import { describe, expect, it } from 'vitest';
import { adoptBody, createBody, EMPTY_ADOPT, EMPTY_CREATE, parseExtraArgs } from './helpers';

describe('createBody', () => {
  it('sends only the name when everything else is empty, so backend defaults apply', () => {
    expect(createBody({ ...EMPTY_CREATE, name: '  Alpha ' })).toEqual({
      ok: true,
      body: { name: 'Alpha' },
    });
  });

  it('carries the filled fields as numbers and a list', () => {
    const checked = createBody({
      ...EMPTY_CREATE,
      name: 'Alpha',
      slot: '3',
      buildId: 'b-9',
      allowedCpus: '0-3,8',
      memoryMaxMb: '4096',
      seedLiveAt: '50',
      seedHysteresis: '10',
      extraArgs: '-FIXEDMAXTICKRATE=64\n\n-Foo',
    });
    expect(checked).toEqual({
      ok: true,
      body: {
        name: 'Alpha',
        slot: 3,
        build_id: 'b-9',
        allowed_cpus: '0-3,8',
        memory_max_mb: 4096,
        seed_live_at: 50,
        seed_hysteresis: 10,
        extra_args: ['-FIXEDMAXTICKRATE=64', '-Foo'],
      },
    });
  });

  it.each([
    [{ name: '' }],
    [{ name: 'A', slot: '11' }],
    [{ name: 'A', allowedCpus: 'a-b' }],
    [{ name: 'A', memoryMaxMb: '100' }],
    [{ name: 'A', seedLiveAt: '5', seedHysteresis: '5' }],
    [{ name: 'A', extraArgs: 'no-dash' }],
  ])('rejects %j', (patch) => {
    expect(createBody({ ...EMPTY_CREATE, ...patch }).ok).toBe(false);
  });
});

describe('parseExtraArgs', () => {
  it('rejects shell characters and more than 16 parameters', () => {
    expect(parseExtraArgs('-A=$x').ok).toBe(false);
    expect(parseExtraArgs('-A="x"').ok).toBe(false);
    expect(parseExtraArgs(Array.from({ length: 17 }, (_, i) => `-A${i}`).join('\n')).ok).toBe(
      false,
    );
    expect(parseExtraArgs('').ok).toBe(true);
  });
});

describe('adoptBody', () => {
  const base = { ...EMPTY_ADOPT, dir: 'old-server', name: 'Old' };

  it('omits the ports unless they are kept', () => {
    expect(adoptBody(base)).toEqual({ ok: true, body: { dir: 'old-server', name: 'Old' } });
  });

  it('sends four distinct ports from 1024', () => {
    const kept = {
      ...base,
      keepPorts: true,
      game: '7787',
      query: '27165',
      beacon: '15000',
      rcon: '21114',
    };
    expect(adoptBody(kept)).toEqual({
      ok: true,
      body: {
        dir: 'old-server',
        name: 'Old',
        custom_ports: { game: 7787, query: 27165, beacon: 15000, rcon: 21114 },
      },
    });
    expect(adoptBody({ ...kept, rcon: '7787' }).ok).toBe(false);
    expect(adoptBody({ ...kept, game: '80' }).ok).toBe(false);
  });

  it.each(['', '..', 'a/b', 'a b'])('rejects the directory %j', (dir) => {
    expect(adoptBody({ ...base, dir }).ok).toBe(false);
  });
});
