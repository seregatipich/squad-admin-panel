import { MEMORY_MAX_MB, MEMORY_MIN_MB, SERVER_NAME_MAX } from '@/lib/data/server-admin';
import {
  type AdoptServerBody,
  type CreateServerBody,
  MAX_EXTRA_ARGS,
  MAX_SLOT,
  type Ports,
} from '@/lib/data/server-create';
import { parseWholeNumber } from '../form-numbers';

/** Russian texts of the backend's machine codes (`service/lifecycle.rs:135-230`, `ready_build`). */
export const CREATE_ERRORS: Record<string, string> = {
  invalid_name: `Название — от 1 до ${SERVER_NAME_MAX} символов без управляющих.`,
  name_taken: 'Сервер с таким названием уже есть.',
  invalid_allowed_cpus: 'Список CPU вида 0-3,8: цифры, запятые и дефисы.',
  invalid_memory_max: `Память — от ${MEMORY_MIN_MB} до ${MEMORY_MAX_MB} МиБ.`,
  invalid_seed: 'Порог сидинга больше 0, гистерезис от 0 и меньше порога.',
  invalid_slot: `Слот — от 1 до ${MAX_SLOT}.`,
  invalid_extra_args:
    'Параметры запуска: -Ключ или -Ключ=Значение без пробелов и кавычек, не больше 16.',
  invalid_dir: 'Каталог — только имя папки в adopt/: буквы, цифры, точка, дефис и подчёркивание.',
  invalid_ports: 'Порты должны различаться и быть не меньше 1024.',
  build_not_ready: 'Выбранная сборка ещё не скачана.',
  no_build: 'Ни одна сборка ещё не скачана: сначала проверьте сборки.',
  no_free_slot: 'Свободных слотов нет.',
  slot_taken: 'Этот слот уже занят другим сервером.',
};

const EXTRA_ARG = /^-[A-Za-z][A-Za-z0-9_]{0,63}(=[A-Za-z0-9_.:,/+@-]{1,128})?$/;

/** One parameter per line; empty lines are dropped. The reserved keys are checked by the backend. */
export function parseExtraArgs(
  text: string,
): { ok: true; args: string[] } | { ok: false; error: string } {
  const args = text
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '');
  if (args.length > MAX_EXTRA_ARGS || args.some((arg) => !EXTRA_ARG.test(arg))) {
    return { ok: false, error: CREATE_ERRORS.invalid_extra_args as string };
  }
  return { ok: true, args };
}

export interface CreateForm {
  name: string;
  slot: string;
  buildId: string;
  allowedCpus: string;
  memoryMaxMb: string;
  seedLiveAt: string;
  seedHysteresis: string;
  extraArgs: string;
}

export const EMPTY_CREATE: CreateForm = {
  name: '',
  slot: '',
  buildId: '',
  allowedCpus: '',
  memoryMaxMb: '',
  seedLiveAt: '',
  seedHysteresis: '',
  extraArgs: '',
};

type Checked<T> = { ok: true; body: T } | { ok: false; error: string };

function checkName(raw: string): { ok: true; name: string } | { ok: false; error: string } {
  const name = raw.trim();
  if (name === '' || [...name].length > SERVER_NAME_MAX) {
    return { ok: false, error: CREATE_ERRORS.invalid_name as string };
  }
  return { ok: true, name };
}

/** The `POST /servers` body: empty optional fields stay out so the backend defaults apply. */
export function createBody(form: CreateForm): Checked<CreateServerBody> {
  const name = checkName(form.name);
  if (!name.ok) return name;
  const body: CreateServerBody = { name: name.name };

  if (form.slot.trim() !== '') {
    const slot = parseWholeNumber(form.slot, 'Слот', 1, MAX_SLOT);
    if (!slot.ok) return { ok: false, error: slot.message };
    body.slot = slot.value;
  }
  if (form.buildId !== '') body.build_id = form.buildId;
  const cpus = form.allowedCpus.trim();
  if (cpus !== '') {
    if (!/^\d[\d,-]{0,63}$/.test(cpus))
      return { ok: false, error: CREATE_ERRORS.invalid_allowed_cpus as string };
    body.allowed_cpus = cpus;
  }
  if (form.memoryMaxMb.trim() !== '') {
    const memory = parseWholeNumber(form.memoryMaxMb, 'Память, МиБ', MEMORY_MIN_MB, MEMORY_MAX_MB);
    if (!memory.ok) return { ok: false, error: memory.message };
    body.memory_max_mb = memory.value;
  }
  const liveAt =
    form.seedLiveAt.trim() === ''
      ? null
      : parseWholeNumber(form.seedLiveAt, 'Порог сидинга', 1, 32767);
  if (liveAt && !liveAt.ok) return { ok: false, error: liveAt.message };
  const hysteresis =
    form.seedHysteresis.trim() === ''
      ? null
      : parseWholeNumber(form.seedHysteresis, 'Гистерезис', 0, 32767);
  if (hysteresis && !hysteresis.ok) return { ok: false, error: hysteresis.message };
  if (liveAt) body.seed_live_at = liveAt.value;
  if (hysteresis) body.seed_hysteresis = hysteresis.value;
  if (liveAt && hysteresis && hysteresis.value >= liveAt.value) {
    return { ok: false, error: CREATE_ERRORS.invalid_seed as string };
  }
  const extra = parseExtraArgs(form.extraArgs);
  if (!extra.ok) return extra;
  if (extra.args.length > 0) body.extra_args = extra.args;
  return { ok: true, body };
}

export interface AdoptForm {
  dir: string;
  name: string;
  keepPorts: boolean;
  game: string;
  query: string;
  beacon: string;
  rcon: string;
  extraArgs: string;
}

export const EMPTY_ADOPT: AdoptForm = {
  dir: '',
  name: '',
  keepPorts: false,
  game: '',
  query: '',
  beacon: '',
  rcon: '',
  extraArgs: '',
};

/** The `POST /servers/adopt` body; the ports go only when the operator keeps the old ones. */
export function adoptBody(form: AdoptForm): Checked<AdoptServerBody> {
  const dir = form.dir.trim();
  if (!/^[A-Za-z0-9._-]{1,64}$/.test(dir) || dir === '.' || dir === '..') {
    return { ok: false, error: CREATE_ERRORS.invalid_dir as string };
  }
  const name = checkName(form.name);
  if (!name.ok) return name;
  const body: AdoptServerBody = { dir, name: name.name };
  if (form.keepPorts) {
    const entries = [
      ['game', 'Порт игры', form.game],
      ['query', 'Порт запросов', form.query],
      ['beacon', 'Порт beacon', form.beacon],
      ['rcon', 'Порт RCON', form.rcon],
    ] as const;
    const ports: Partial<Ports> = {};
    for (const [key, label, raw] of entries) {
      const parsed = parseWholeNumber(raw, label, 1024, 65535);
      if (!parsed.ok) return { ok: false, error: parsed.message };
      ports[key] = parsed.value;
    }
    const values = Object.values(ports);
    if (new Set(values).size !== values.length) {
      return { ok: false, error: CREATE_ERRORS.invalid_ports as string };
    }
    body.custom_ports = ports as Ports;
  }
  const extra = parseExtraArgs(form.extraArgs);
  if (!extra.ok) return extra;
  if (extra.args.length > 0) body.extra_args = extra.args;
  return { ok: true, body };
}
