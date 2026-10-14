/**
 * Parse Squad's `ShowNextMap` RCON response.
 *
 * Typical outputs:
 *   Next level is Fallujah, layer is Fallujah_RAAS_v1
 *   Next level is , layer is To be voted
 *   Next map is not defined
 *
 * The last sentence is what Squad v10.6.0 (Steam buildid 25594911) answers
 * while no next layer is set; it is a normal "nothing queued" reply, not a
 * format change (#146).
 */

export interface RconNextMap {
  level: string | null;
  layer: string | null;
}

const NEXT_MAP = /^Next level is\s*(.*?),\s*layer is\s*(.*?)\s*$/;
const NEXT_MAP_NOT_DEFINED = /^Next map is not defined\.?$/i;

function normalizePart(value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed || trimmed === 'To be voted') return null;
  return trimmed;
}

export function parseShowNextMap(raw: string): RconNextMap | null {
  const text = raw.trim();
  if (NEXT_MAP_NOT_DEFINED.test(text)) return { level: null, layer: null };
  const match = NEXT_MAP.exec(text);
  if (!match) return null;
  return {
    level: normalizePart(match[1] as string),
    layer: normalizePart(match[2] as string),
  };
}
