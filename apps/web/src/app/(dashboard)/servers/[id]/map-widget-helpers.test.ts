import { describe, expect, it } from 'vitest';
import {
  canSubmitLayer,
  describeMapSide,
  filterLayers,
  formatMatchElapsed,
  layerLabel,
} from './map-widget-helpers';

describe('formatMatchElapsed', () => {
  const started = '2026-07-14T10:00:00.000Z';

  it('returns em-dash when there is no open match', () => {
    expect(formatMatchElapsed(null, Date.parse(started))).toBe('—');
  });

  it('returns em-dash for an unparseable timestamp', () => {
    expect(formatMatchElapsed('not-a-date', Date.parse(started))).toBe('—');
  });

  it('formats 0 elapsed seconds as "0 мин"', () => {
    expect(formatMatchElapsed(started, Date.parse(started))).toBe('0 мин');
  });

  it('formats 59 elapsed minutes without hours', () => {
    const now = Date.parse(started) + 59 * 60_000;
    expect(formatMatchElapsed(started, now)).toBe('59 мин');
  });

  it('formats over an hour as "H ч MM мин"', () => {
    const now = Date.parse(started) + 65 * 60_000;
    expect(formatMatchElapsed(started, now)).toBe('1 ч 05 мин');
  });

  it('never returns a negative elapsed time when now is before started', () => {
    const now = Date.parse(started) - 5_000;
    expect(formatMatchElapsed(started, now)).toBe('0 мин');
  });
});

describe('canSubmitLayer', () => {
  it('is false when nothing is selected', () => {
    expect(canSubmitLayer(null, false)).toBe(false);
    expect(canSubmitLayer(null, true)).toBe(false);
  });

  it('is false for a deprecated layer without the confirm checkbox', () => {
    expect(canSubmitLayer({ deprecated: true }, false)).toBe(false);
  });

  it('is true for a deprecated layer with the confirm checkbox ticked', () => {
    expect(canSubmitLayer({ deprecated: true }, true)).toBe(true);
  });

  it('is true for a non-deprecated layer regardless of the checkbox', () => {
    expect(canSubmitLayer({ deprecated: false }, false)).toBe(true);
    expect(canSubmitLayer({ deprecated: false }, true)).toBe(true);
  });
});

describe('layerLabel', () => {
  it('joins map, gamemode and version, never the id', () => {
    expect(
      layerLabel({ name: 'Kohat_RAAS_v2', map: 'Kohat', gamemode: 'RAAS', version: 'v2' }),
    ).toBe('Kohat RAAS v2');
  });
});

describe('describeMapSide', () => {
  it('reads a catalog layer like the picker and shows the Squad id underneath', () => {
    expect(
      describeMapSide({
        layer: 'Kohat_RAAS_v2',
        map: 'Kohat',
        gamemode: 'RAAS',
        version: 'v2',
      }),
    ).toEqual({ title: 'Kohat RAAS v2', detail: 'Kohat_RAAS_v2' });
  });

  it('falls back to the raw id with the known map and gamemode for a layer the catalog lacks', () => {
    expect(
      describeMapSide({ layer: 'Mystery_RAAS_v1', map: null, gamemode: 'RAAS', version: null }),
    ).toEqual({ title: 'Mystery_RAAS_v1', detail: '— · RAAS' });
    expect(describeMapSide({ layer: 'Mystery_RAAS_v1', map: null, gamemode: null })).toEqual({
      title: 'Mystery_RAAS_v1',
      detail: '—',
    });
  });
});

describe('filterLayers', () => {
  const rows = [
    { name: 'Yehorivka_RAAS_v1', map: 'Yehorivka', gamemode: 'RAAS', version: 'v1' },
    { name: 'FoolsRoad_AAS_v1', map: "Fool's Road", gamemode: 'AAS', version: 'v1' },
    { name: 'Narva_Skirmish_v1', map: 'Narva', gamemode: 'Skirmish', version: 'v1' },
  ];

  it('returns every row for an empty/whitespace query', () => {
    expect(filterLayers(rows, '')).toEqual(rows);
    expect(filterLayers(rows, '   ')).toEqual(rows);
  });

  it('matches case-insensitively on a substring of the label', () => {
    expect(filterLayers(rows, 'yehorivka')).toEqual([rows[0]]);
    expect(filterLayers(rows, 'RAAS')).toEqual([rows[0]]);
    expect(filterLayers(rows, "fool's")).toEqual([rows[1]]);
    expect(filterLayers(rows, 'narva skirmish')).toEqual([rows[2]]);
  });

  it('matches a substring of the layer id as well', () => {
    expect(filterLayers(rows, 'foolsroad_aas')).toEqual([rows[1]]);
    expect(filterLayers(rows, '_v1')).toEqual(rows);
  });

  it('returns an empty array when nothing matches', () => {
    expect(filterLayers(rows, 'nonexistent')).toEqual([]);
  });
});
