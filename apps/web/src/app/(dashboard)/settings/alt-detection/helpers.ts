/** Pure, browser-safe CIDR validation mirroring the backend's CIDR validation (host bits under the mask must be zero) without `node:net`. */

const IPV4_OCTET = '(25[0-5]|2[0-4]\\d|1\\d\\d|[1-9]?\\d|0)';
const IPV4_PATTERN = new RegExp(`^${IPV4_OCTET}(\\.${IPV4_OCTET}){3}$`);

function isIpv4Address(address: string): boolean {
  return IPV4_PATTERN.test(address);
}

/** Converts an IPv4 address into the two trailing hextets of its IPv6-mapped form (RFC 4291 §2.5.5). */
function ipv4ToTrailingHextets(address: string): number[] {
  const [a, b, c, d] = address.split('.').map(Number);
  return [((a ?? 0) << 8) | (b ?? 0), ((c ?? 0) << 8) | (d ?? 0)];
}

/** Expands an IPv6 address (with optional `::` compression) into 8 hextets, or null if malformed. */
function expandIpv6Groups(address: string): number[] | null {
  const [firstPart, secondPart, ...rest] = address.split('::');
  if (rest.length > 0) return null;

  const parseHextets = (segment: string): number[] | null => {
    if (segment === '') return [];
    const pieces = segment.split(':');
    // An embedded IPv4 literal (e.g. `::ffff:192.0.2.1`) only ever appears as
    // the final piece and expands to two trailing hextets.
    const last = pieces[pieces.length - 1];
    if (pieces.length > 0 && last !== undefined && isIpv4Address(last)) {
      const head = pieces.slice(0, -1);
      if (head.some((g) => !/^[0-9a-fA-F]{1,4}$/.test(g))) return null;
      return [...head.map((g) => Number.parseInt(g, 16)), ...ipv4ToTrailingHextets(last)];
    }
    if (pieces.some((g) => !/^[0-9a-fA-F]{1,4}$/.test(g))) return null;
    return pieces.map((g) => Number.parseInt(g, 16));
  };

  if (secondPart === undefined) {
    const groups = parseHextets(firstPart ?? '');
    return groups && groups.length === 8 ? groups : null;
  }

  const head = parseHextets(firstPart ?? '');
  const tail = parseHextets(secondPart);
  if (head === null || tail === null) return null;
  const missing = 8 - head.length - tail.length;
  if (missing < 0) return null;
  return [...head, ...new Array<number>(missing).fill(0), ...tail];
}

function ipv4ToBigInt(address: string): bigint {
  return address.split('.').reduce((acc, octet) => (acc << 8n) | BigInt(Number(octet)), 0n);
}

function ipv6ToBigInt(groups: number[]): bigint {
  return groups.reduce((acc, group) => (acc << 16n) | BigInt(group), 0n);
}

/**
 * Validates a string as either a bare IPv4/IPv6 address or a CIDR block
 * whose host bits are all zero — i.e. what PostgreSQL's `cidr` column
 * accepts. `10.0.0.0/8` and a bare `10.0.0.5` are valid; `10.0.0.1/8` is
 * rejected (bit 8, a host bit under a /8 mask, is set).
 */
export function isValidIpOrCidr(input: string): boolean {
  const trimmed = input.trim();
  const slashIdx = trimmed.indexOf('/');
  const address = slashIdx === -1 ? trimmed : trimmed.slice(0, slashIdx);
  const prefixRaw = slashIdx === -1 ? null : trimmed.slice(slashIdx + 1);

  const ipv6Groups = expandIpv6Groups(address);
  const isV4 = isIpv4Address(address);
  const isV6 = ipv6Groups !== null;
  if (!isV4 && !isV6) return false;

  if (prefixRaw === null) return true;
  if (!/^\d+$/.test(prefixRaw)) return false;
  const prefix = Number(prefixRaw);
  const maxPrefix = isV4 ? 32 : 128;
  if (prefix < 0 || prefix > maxPrefix) return false;

  const value = isV4 ? ipv4ToBigInt(address) : ipv6ToBigInt(ipv6Groups as number[]);
  const hostBits = BigInt(maxPrefix - prefix);
  const hostMask = (1n << hostBits) - 1n;
  return (value & hostMask) === 0n;
}

import { ALT_MAX_CANDIDATES, ALT_SCORE_LIMIT, type AltDetection } from '@/lib/data/alt-detection';

/** Scoring fields in form order, with labels for the settings card. */
export const SCORE_FIELDS: ReadonlyArray<{
  key: keyof AltDetection;
  label: string;
  hint: string;
}> = [
  { key: 'shared_ip', label: 'Общий IP', hint: 'Очки за общий IP-адрес.' },
  { key: 'shared_name', label: 'Общий ник', hint: 'Очки за общий никнейм.' },
  {
    key: 'created_after_last_ban',
    label: 'Аккаунт после бана',
    hint: 'Один аккаунт появился после последнего бана другого.',
  },
  { key: 'close_steam_id', label: 'Близкие SteamID', hint: 'Очки, если SteamID64 ближе порога.' },
  {
    key: 'close_steam_id_range',
    label: 'Порог близости SteamID',
    hint: 'Разница SteamID64, не меньше 0.',
  },
  {
    key: 'coplay',
    label: 'Совместная игра',
    hint: 'Обычно отрицательное: играли вместе — вряд ли альты.',
  },
  {
    key: 'coplay_min_hours',
    label: 'Часов вместе',
    hint: 'Сколько часов совместной игры включают штраф, не меньше 0.',
  },
  { key: 'max_candidates', label: 'Кандидатов на игрока', hint: `От 1 до ${ALT_MAX_CANDIDATES}.` },
];

export type AltForm = Record<keyof AltDetection, string>;

export function formFromSettings(settings: AltDetection): AltForm {
  return Object.fromEntries(SCORE_FIELDS.map(({ key }) => [key, String(settings[key])])) as AltForm;
}

/** The `PUT` body for the form, or the first problem in Russian (mirrors `validate_settings`). */
export function settingsFromForm(
  form: AltForm,
): { ok: true; body: AltDetection } | { ok: false; error: string } {
  const body = {} as Record<keyof AltDetection, number>;
  for (const { key, label } of SCORE_FIELDS) {
    const raw = form[key].trim();
    const value = Number(raw);
    if (raw === '' || !Number.isInteger(value)) {
      return { ok: false, error: `«${label}» должно быть целым числом.` };
    }
    body[key] = value;
  }
  const scores = [
    body.shared_ip,
    body.shared_name,
    body.created_after_last_ban,
    body.close_steam_id,
    body.coplay,
  ];
  if (scores.some((score) => Math.abs(score) > ALT_SCORE_LIMIT)) {
    return { ok: false, error: `Очки — от -${ALT_SCORE_LIMIT} до ${ALT_SCORE_LIMIT}.` };
  }
  if (body.max_candidates < 1 || body.max_candidates > ALT_MAX_CANDIDATES) {
    return { ok: false, error: `«Кандидатов на игрока» — от 1 до ${ALT_MAX_CANDIDATES}.` };
  }
  if (body.close_steam_id_range < 0 || body.coplay_min_hours < 0) {
    return {
      ok: false,
      error: 'Порог близости SteamID и часы совместной игры не могут быть отрицательными.',
    };
  }
  return { ok: true, body };
}
