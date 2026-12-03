/** Pure helpers for the automation-rules "Test" (dry-run) action; testable without mounting the page. */

const WEEKDAY_INDEX: Record<string, number> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
};

/** Weekday (0=Sun) and the local-minus-UTC offset (minutes) of `date` in `timeZone`. */
function zoneInfo(
  date: Date,
  timeZone: string,
): { year: number; month: number; day: number; weekday: number; offsetMinutes: number } {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    weekday: 'short',
    hour12: false,
  }).formatToParts(date);
  const map: Record<string, string> = {};
  for (const p of parts) map[p.type] = p.value;
  const year = Number(map.year);
  const month = Number(map.month);
  const day = Number(map.day);
  const asUtc = Date.UTC(
    year,
    month - 1,
    day,
    Number(map.hour) % 24,
    Number(map.minute),
    Number(map.second),
  );
  return {
    year,
    month,
    day,
    weekday: WEEKDAY_INDEX[map.weekday ?? ''] ?? 0,
    offsetMinutes: (asUtc - date.getTime()) / 60_000,
  };
}

/**
 * Picks a timestamp inside the rule's configured window (mirrors `matchTimeOfDay` in `@squad/shared-types`), so the sample does not
 * depend on when the operator clicked "Test". `referenceNow` defaults to the real current time; tests pin it.
 */
export function sampleTimeOfDay(
  condition: Record<string, unknown>,
  referenceNow: Date = new Date(),
): string {
  const timezone = typeof condition.timezone === 'string' ? condition.timezone : 'UTC';
  const startMinute = Number(condition.startMinute ?? 0);
  const weekdays = Array.isArray(condition.weekdays)
    ? (condition.weekdays as unknown[]).filter((w): w is number => typeof w === 'number')
    : null;

  let info: ReturnType<typeof zoneInfo>;
  try {
    info = zoneInfo(referenceNow, timezone);
  } catch {
    return referenceNow.toISOString();
  }

  let dayOffset = 0;
  if (weekdays && weekdays.length > 0) {
    for (let delta = 0; delta < 7; delta++) {
      if (weekdays.includes((info.weekday + delta) % 7)) {
        dayOffset = delta;
        break;
      }
    }
  }

  const zonedMidnightAsUtc = Date.UTC(info.year, info.month - 1, info.day + dayOffset);
  const targetMs = zonedMidnightAsUtc + startMinute * 60_000 - info.offsetMinutes * 60_000;
  return new Date(targetMs).toISOString();
}

/** Builds the dry-run trigger payload for `POST /api/v1/automation-rules/:id/test`. */
export function sampleFor(
  conditionType: string,
  condition: Record<string, unknown>,
  referenceNow?: Date,
): Record<string, unknown> {
  switch (conditionType) {
    case 'chat_keyword':
      return {
        chat_message: String(condition.keyword ?? ''),
        player: { steam_id64: '76561190000000001', name: 'DryRunPlayer' },
      };
    case 'player_count': {
      const threshold = Number(condition.threshold ?? 0);
      const operator = condition.operator;
      // gt/lt at exactly `threshold` never matches — offset the sample by
      // one so the dry-run reflects the operator, not just the number.
      const playerCount =
        operator === 'gt'
          ? threshold + 1
          : operator === 'lt'
            ? Math.max(threshold - 1, 0)
            : threshold;
      return { player_count: playerCount };
    }
    case 'time_of_day':
      return { now: sampleTimeOfDay(condition, referenceNow) };
    case 'player_flag': {
      const flag = String(condition.flag ?? '');
      // `present: false` conditions match when the flag is ABSENT; a sample
      // that always includes the flag could never demonstrate that case.
      const present = condition.present !== false;
      return {
        player_flags: present ? [flag] : [],
        player: { steam_id64: '76561190000000001', name: 'DryRunPlayer' },
      };
    }
    default:
      return {};
  }
}

const OPERATOR_SIGN: Record<string, string> = { gte: '≥', lte: '≤', gt: '>', lt: '<', eq: '=' };
const WEEKDAY_SHORT = ['вс', 'пн', 'вт', 'ср', 'чт', 'пт', 'сб'];

function quote(value: unknown, max = 60): string {
  const text = String(value ?? '');
  return `«${text.length > max ? `${text.slice(0, max - 1)}…` : text}»`;
}

function clock(minute: unknown): string | null {
  if (typeof minute !== 'number' || !Number.isFinite(minute)) return null;
  const h = Math.floor(minute / 60) % 24;
  const m = Math.floor(minute % 60);
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

/**
 * Человеческое описание совпадения из истории запусков (§2.G): вместо сырого JSON —
 * «Слово «чит» в сообщении «…»», «Игроков 82 ≥ 80». Поля — как их пишет
 * `automation-engine` (`@squad/shared-types`); незнакомая форма — пары «ключ: значение».
 */
export function describeMatched(conditionType: string | null, matched: unknown): string {
  if (!matched || typeof matched !== 'object') return '—';
  const m = matched as Record<string, unknown>;
  switch (conditionType) {
    case 'chat_keyword':
      if (m.keyword !== undefined)
        return m.message !== undefined
          ? `Слово ${quote(m.keyword)} в сообщении ${quote(m.message)}`
          : `Слово ${quote(m.keyword)}`;
      break;
    case 'player_count':
      if (typeof m.observed === 'number')
        return `Игроков ${m.observed} ${OPERATOR_SIGN[String(m.operator)] ?? String(m.operator ?? '')} ${String(m.threshold ?? '')}`.trim();
      break;
    case 'time_of_day': {
      const at = clock(m.minute);
      if (at) {
        const day = typeof m.weekday === 'number' ? WEEKDAY_SHORT[m.weekday] : undefined;
        return day ? `Время ${at}, ${day}` : `Время ${at}`;
      }
      break;
    }
    case 'player_flag':
      if (m.flag !== undefined) return `Флаг ${quote(m.flag)}: ${m.has ? 'есть' : 'нет'}`;
      break;
    case null:
      break;
  }
  const pairs = Object.entries(m).map(
    ([key, value]) =>
      `${key}: ${typeof value === 'object' ? JSON.stringify(value) : String(value)}`,
  );
  return pairs.length > 0 ? pairs.join(' · ') : '—';
}
