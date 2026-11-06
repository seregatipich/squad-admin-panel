import { type ActivityFilter, pluralize } from './shared';
import type { AuditRow } from './types';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Gender = 'm' | 'f';

/** Past tense without the target. Feminine is «Панель», masculine is a person. */
interface ActionCopy {
  m: string;
  f: string;
}

interface TargetBit {
  text: string;
  href: string | null;
  /** A server name is quoted; an id and a place are not. */
  quoted: boolean;
  /** Place reads «на …» («на этом компьютере», «на 30 дней»). */
  place: boolean;
}

export interface ActivityOutcome {
  label: string;
  tone: 'warn' | 'crit';
  title: string;
}

/**
 * One audit row as a sentence a person can read.
 * `phrase` is the verb without the target; `target` is the thing it happened to.
 */
export type ActivityKind = 'user' | 'system' | 'guest';

export interface ActivityStory {
  actor: string;
  /** Пользователь, панель или гость — значок строки и поле «Тип» в подробностях. */
  kind: ActivityKind;
  /** Имя подсистемы. В строке журнала его нет: только в окне подробностей. */
  source: string | null;
  /** Запись пришла по ключу API, а не из сессии. */
  viaToken: boolean;
  actorHref: string | null;
  phrase: string;
  target: TargetBit | null;
  detail: string | null;
  outcome: ActivityOutcome | null;
  /** Сырой `action_type`. В строке его нет: только в окне подробностей. */
  code: string;
}

/**
 * What the panel calls itself when `actor_kind` is `system`.
 * The label is a subsystem name, not a person.
 */
const SYSTEM_ROLE: Record<string, string> = {
  'auto-prune': 'автоочистка диска',
  'worker-config-sync': 'синхронизация конфигов',
  'season-finalizer': 'закрытие сезона',
  'config-snapshot': 'снимок конфигов',
  'status-reconciler': 'сверка статуса серверов',
  'task-scheduler': 'расписание',
  'rcon-sync': 'синхронизация RCON',
  'automation-chat': 'правила чата',
  'automation-worker': 'правила автоматики',
  'role-expirer': 'снятие истёкших ролей',
  'clan-priority-expirer': 'снятие истёкшего приоритета клана',
  'periodic-orphan-sweep': 'уборка осиротевших данных',
  migrator: 'миграция',
  'ban-sync': 'синхронизация банов',
  'sync-worker': 'синхронизация',
  'local-mock': 'локальный стенд',
  'mint-owner-session': 'восстановление входа',
};

const VERBS: Record<string, readonly [string, string]> = {
  create: ['создал', 'создала'],
  update: ['изменил', 'изменила'],
  delete: ['удалил', 'удалила'],
  remove: ['убрал', 'убрала'],
  add: ['добавил', 'добавила'],
  prune: ['очистил', 'очистила'],
  restart: ['перезапустил', 'перезапустила'],
  start: ['запустил', 'запустила'],
  stop: ['остановил', 'остановила'],
  patch: ['изменил', 'изменила'],
  restore: ['восстановил', 'восстановила'],
  import: ['импортировал', 'импортировала'],
  review: ['рассмотрел', 'рассмотрела'],
  reindex: ['пересчитал', 'пересчитала'],
  reorder: ['переставил', 'переставила'],
  reset: ['сбросил', 'сбросила'],
  preview: ['проверил', 'проверила'],
  write: ['записал', 'записала'],
  disband: ['распустил', 'распустила'],
  cutover: ['переключил', 'переключила'],
  revert: ['отменил', 'отменила'],
  change: ['сменил', 'сменила'],
  set_next: ['назначил следующую карту', 'назначила следующую карту'],
  end_match: ['завершил матч', 'завершила матч'],
  broadcast: ['написал всем', 'написала всем'],
  retention: ['изменил срок хранения', 'изменила срок хранения'],
  ban: ['забанил', 'забанила'],
  kick: ['кикнул', 'кикнула'],
  warn: ['предупредил', 'предупредила'],
  complete: ['завершил', 'завершила'],
  recovery: ['восстановил', 'восстановила'],
};

const NOUNS: Record<string, string> = {
  server: 'сервер',
  host: 'компьютер',
  role: 'роль',
  clan: 'клан',
  player: 'игрока',
  whitelist: 'вайтлист',
  moderation: 'наказание',
  config: 'конфиг',
  settings: 'настройки',
  integration: 'интеграцию',
  discord: 'Discord',
  template: 'шаблон',
  map: 'карту',
  chat_flag_rule: 'правило чата',
  chat_flags: 'флаги чата',
  scheduled_task: 'задачу по расписанию',
  automation_rule: 'правило автоматики',
  banned_name: 'запрещённый ник',
  member: 'участника',
  application: 'заявку',
};

/** Phrases a dotted code would garble. The target, when there is one, is appended. */
const ACTIONS: Record<string, ActionCopy> = {
  'host.docker_prune': {
    m: 'убрал неиспользуемые образы Docker',
    f: 'убрала неиспользуемые образы Docker',
  },
  'server.restart': { m: 'перезапустил сервер', f: 'перезапустила сервер' },
  'server.start': { m: 'запустил сервер', f: 'запустила сервер' },
  'server.stop': { m: 'остановил сервер', f: 'остановила сервер' },
  'server.create': { m: 'создал сервер', f: 'создала сервер' },
  'server.delete': { m: 'удалил сервер', f: 'удалила сервер' },
  'server.patch': { m: 'изменил сервер', f: 'изменила сервер' },
  'server.update_settings': { m: 'изменил настройки сервера', f: 'изменила настройки сервера' },
  'server.game_update': { m: 'обновил игру на сервере', f: 'обновила игру на сервере' },
  'server.broadcast': { m: 'написал всем на сервере', f: 'написала всем на сервере' },
  'server.player_message': { m: 'написал игроку на сервере', f: 'написала игроку на сервере' },
  'server.squad_message': { m: 'написал отряду на сервере', f: 'написала отряду на сервере' },
  'server.map.change': { m: 'сменил карту на сервере', f: 'сменила карту на сервере' },
  'server.map.set_next': {
    m: 'назначил следующую карту на сервере',
    f: 'назначила следующую карту на сервере',
  },
  'server.map.end_match': { m: 'завершил матч на сервере', f: 'завершила матч на сервере' },
  'server.config.write': { m: 'записал конфиг сервера', f: 'записала конфиг сервера' },
  'server.config.restore': { m: 'восстановил конфиг сервера', f: 'восстановила конфиг сервера' },
  'server.squad_disband': { m: 'распустил отряд на сервере', f: 'распустила отряд на сервере' },
  'integration.discord.template.update': {
    m: 'изменил шаблон Discord',
    f: 'изменила шаблон Discord',
  },
  'integration.discord.template.reset': {
    m: 'сбросил шаблон Discord',
    f: 'сбросила шаблон Discord',
  },
  'integration.discord.template.preview': {
    m: 'проверил шаблон Discord',
    f: 'проверила шаблон Discord',
  },
  'moderation.action': { m: 'выдал наказание игроку', f: 'выдала наказание игроку' },
  'moderation.revert': { m: 'отменил наказание игрока', f: 'отменила наказание игрока' },
  'player.ban': { m: 'забанил игрока', f: 'забанила игрока' },
  'setup.complete': {
    m: 'завершил первоначальную настройку',
    f: 'завершила первоначальную настройку',
  },
  'owner.session.recovery': { m: 'восстановил вход игрока', f: 'восстановила вход игрока' },
  'moderation.bulk_action': { m: 'выдал наказание нескольким', f: 'выдала наказание нескольким' },
  'settings.chat_flags.retention': {
    m: 'изменил срок хранения флагов чата',
    f: 'изменила срок хранения флагов чата',
  },
  'chat_flag_rule.reindex': {
    m: 'пересчитал индекс флагов чата',
    f: 'пересчитала индекс флагов чата',
  },
};

export function describeActivity(
  row: AuditRow,
  servers: ReadonlyMap<string, string>,
): ActivityStory {
  const actor = describeActor(row);
  const outcome = describeOutcome(row.status_code);
  return {
    actor: actor.name,
    kind: actor.kind,
    source: actor.source,
    viaToken: actor.viaToken,
    actorHref: actor.href,
    phrase: phraseFor(row.action_type, actor.gender),
    target: targetFor(row, servers),
    detail: contextDetail(row.context, outcome !== null),
    outcome,
    code: row.action_type,
  };
}

export function matchesActivityFilter(row: AuditRow, filter: ActivityFilter): boolean {
  if (filter === 'all') return true;
  if (filter === 'errors') return typeof row.status_code === 'number' && row.status_code >= 400;
  if (filter === 'user') {
    return (
      row.actor_kind === 'steam' ||
      row.actor_kind === 'user' ||
      /^(auth|session|user)\./.test(row.action_type)
    );
  }
  if (filter === 'server') return /^server\./.test(row.action_type);
  if (filter === 'infra') return /^(host|config|depot|bridge)\./.test(row.action_type);
  return true;
}

function describeActor(row: AuditRow): {
  name: string;
  kind: ActivityKind;
  source: string | null;
  viaToken: boolean;
  href: string | null;
  gender: Gender;
} {
  if (row.actor_system_label === 'http-anonymous') {
    return {
      name: 'Гость',
      kind: 'guest',
      source: null,
      viaToken: false,
      href: null,
      gender: 'm',
    };
  }
  if (row.actor_kind === 'system') {
    return {
      name: 'Панель',
      kind: 'system',
      source: systemRole(row.actor_system_label),
      viaToken: false,
      href: null,
      gender: 'f',
    };
  }
  if (row.actor_kind === 'steam' || row.actor_kind === 'user') {
    const name = row.actor_name?.trim();
    return {
      name: name || 'Оператор',
      kind: 'user',
      source: null,
      viaToken: Boolean(row.actor_token_id),
      href: row.actor_player_id ? `/all-players/${row.actor_player_id}` : null,
      gender: 'm',
    };
  }
  return {
    name: row.actor_kind,
    kind: 'system',
    source: null,
    viaToken: false,
    href: null,
    gender: 'm',
  };
}

function systemRole(label: string | null | undefined): string | null {
  if (!label || label === 'panel') return null;
  return SYSTEM_ROLE[label] ?? label.replaceAll('-', ' ').replaceAll('_', ' ');
}

const CONTEXT_LABEL: Record<string, string> = {
  reclaimed_human: 'Освобождено',
  error: 'Ошибка',
  reason: 'Причина',
  method: 'Метод',
  url: 'Адрес',
  exit_code: 'Код выхода',
  duration_ms: 'Длительность',
};

/** Служебный шум запроса: в окне подробностей его нет. */
const CONTEXT_SKIP = new Set(['userAgent', 'requestId', 'statusCode']);

/**
 * Короткие факты `context` для окна подробностей.
 * Нулевой объём очистки (`0B`) не показываем: это не событие.
 */
export function contextFacts(
  context: Record<string, unknown> | null | undefined,
): { label: string; value: string }[] {
  if (!context) return [];
  const facts: { label: string; value: string }[] = [];
  for (const [key, raw] of Object.entries(context)) {
    if (CONTEXT_SKIP.has(key) || raw == null || raw === '') continue;
    if (key === 'reclaimed_human' && (raw === '0B' || raw === '0 B' || raw === '0')) continue;
    if (key === 'reclaimed_bytes' && (raw === 0 || raw === '0')) continue;
    if (key === 'duration_ms' && typeof raw === 'number') {
      facts.push({ label: 'Длительность', value: `${raw} мс` });
      continue;
    }
    const value = factValue(raw);
    if (!value) continue;
    facts.push({ label: CONTEXT_LABEL[key] ?? key, value });
  }
  return facts;
}

function factValue(raw: unknown): string | null {
  if (typeof raw === 'string' || typeof raw === 'number' || typeof raw === 'boolean') {
    return String(raw);
  }
  if (
    Array.isArray(raw) &&
    raw.every((item) => typeof item === 'string' || typeof item === 'number')
  ) {
    return raw.join(', ');
  }
  return null;
}

function phraseFor(action: string, gender: Gender): string {
  const known = ACTIONS[action];
  if (known) return gender === 'f' ? known.f : known.m;
  const parts = action.split('.');
  const verbKey = parts[parts.length - 1] ?? action;
  const verb = VERBS[verbKey];
  const nounKey = parts.length > 1 ? parts[parts.length - 2] : undefined;
  const noun = nounKey ? NOUNS[nounKey] : undefined;
  if (verb && noun) return `${gender === 'f' ? verb[1] : verb[0]} ${noun}`;
  if (verb && parts.length === 1) return gender === 'f' ? verb[1] : verb[0];
  const readable = action.replaceAll(/[._]/g, ' ');
  return gender === 'f' ? `выполнила «${readable}»` : `выполнил «${readable}»`;
}

function targetFor(row: AuditRow, servers: ReadonlyMap<string, string>): TargetBit | null {
  const id = row.target_id;
  const type = row.target_type;
  if (id && /^days:(\d+)$/.test(id)) {
    const days = Number(id.slice(5));
    return {
      text: `${days} ${pluralize(days, 'день', 'дня', 'дней')}`,
      href: null,
      quoted: false,
      place: true,
    };
  }
  if (type === 'host') {
    return { text: 'этом компьютере', href: null, quoted: false, place: true };
  }
  if (type === 'server' && id) {
    const name = servers.get(id)?.trim();
    if (name) return { text: name, href: `/servers/${id}`, quoted: true, place: false };
    return {
      text: shortId(id),
      href: UUID_RE.test(id) ? `/servers/${id}` : null,
      quoted: false,
      place: false,
    };
  }
  if (type === 'player' && id) {
    return {
      text: shortId(id),
      href: UUID_RE.test(id) ? `/all-players/${id}` : null,
      quoted: false,
      place: false,
    };
  }
  if (type === 'clan' && id && UUID_RE.test(id)) {
    return { text: shortId(id), href: `/clans/${id}`, quoted: false, place: false };
  }
  if (!id || UUID_RE.test(id)) return null;
  return { text: id, href: null, quoted: false, place: false };
}

function shortId(id: string): string {
  return UUID_RE.test(id) ? id.slice(0, 8) : id;
}

/**
 * A successful call has no outcome: «инфо» on every row said nothing.
 * A failure names what went wrong, and the title keeps the HTTP code.
 */
export function describeOutcome(code: number | null): ActivityOutcome | null {
  if (code == null || code < 400) return null;
  if (code >= 500) {
    return {
      label: 'Не удалось',
      tone: 'crit',
      title: `Панель не смогла это сделать (ответ ${code})`,
    };
  }
  if (code === 401 || code === 403) {
    return { label: 'Нет доступа', tone: 'warn', title: `Запрос отклонён (ответ ${code})` };
  }
  return { label: 'Отклонено', tone: 'warn', title: `Запрос не принят (ответ ${code})` };
}

function contextDetail(
  context: Record<string, unknown> | null | undefined,
  failed: boolean,
): string | null {
  if (!context) return null;
  const reclaimed = context.reclaimed_human;
  if (
    typeof reclaimed === 'string' &&
    reclaimed.trim() &&
    !/^0+(?:\.0+)?\s*\S*$/.test(reclaimed.trim())
  ) {
    return `освобождено ${reclaimed.trim()}`;
  }
  if (!failed) return null;
  const error = context.error;
  if (typeof error !== 'string') return null;
  const text = error.replace(/\s+/g, ' ').trim();
  if (!text || text.length > 140) return null;
  return text;
}
