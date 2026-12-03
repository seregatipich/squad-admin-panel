import {
  LICENSE_MAX_BYTES,
  MEMORY_MAX_MB,
  MEMORY_MIN_MB,
  type PatchServerBody,
  SERVER_NAME_MAX,
  type ServerView,
} from '@/lib/data/server-admin';

/** Russian texts of the backend's machine codes for the settings screen. */
export const SERVER_ERRORS: Record<string, string> = {
  not_found: 'Сервер не найден: возможно, его уже удалили.',
  name_taken: 'Сервер с таким названием уже есть.',
  invalid_name: `Название — от 1 до ${SERVER_NAME_MAX} символов без управляющих.`,
  invalid_allowed_cpus: 'Список CPU вида 0-3,8: цифры, запятые и дефисы.',
  invalid_memory_max: `Память — от ${MEMORY_MIN_MB} до ${MEMORY_MAX_MB} МиБ.`,
  invalid_seed: 'Порог сидинга больше 0, гистерезис от 0 и меньше порога.',
  invalid_license: 'Лицензия — непустой текст до 64 КиБ.',
  invalid_force_after: 'Ожидание конца раунда — от 1 до 1440 минут.',
  confirm_mismatch: 'Подтверждение не совпало с названием сервера.',
  server_running: 'Сначала остановите сервер.',
  server_not_ready: 'Сервер создаётся или удаляется — подождите.',
  server_busy: 'С сервером уже что-то делают. Повторите позже.',
  build_not_ready: 'Сборка ещё не скачана.',
  no_maintenance: 'Плановых работ на сервере нет.',
};

/** A form field as typed. */
export interface ParamsForm {
  name: string;
  allowedCpus: string;
  memoryMaxMb: string;
  seedLiveAt: string;
  seedHysteresis: string;
}

export function formFromServer(server: ServerView): ParamsForm {
  return {
    name: server.name,
    allowedCpus: server.allowed_cpus ?? '',
    memoryMaxMb: String(server.memory_max_mb),
    seedLiveAt: String(server.seed_live_at),
    seedHysteresis: String(server.seed_hysteresis),
  };
}

const whole = (text: string): number | null => {
  const trimmed = text.trim();
  if (!/^-?\d+$/.test(trimmed)) return null;
  return Number(trimmed);
};

/**
 * The `PATCH` body with only the changed fields (mirrors `check_name`, `check_allowed_cpus` and
 * `check_limits` in `service/lifecycle.rs`), `{}` when nothing changed, or the first problem.
 */
export function patchFromForm(
  form: ParamsForm,
  server: ServerView,
): { ok: true; body: PatchServerBody } | { ok: false; error: string } {
  const body: PatchServerBody = {};
  const name = form.name.trim();
  if (name === '' || [...name].length > SERVER_NAME_MAX) {
    return { ok: false, error: SERVER_ERRORS.invalid_name as string };
  }
  if (name !== server.name) body.name = name;

  const cpus = form.allowedCpus.trim();
  if (cpus !== '' && !/^\d[\d,-]{0,63}$/.test(cpus)) {
    return { ok: false, error: SERVER_ERRORS.invalid_allowed_cpus as string };
  }
  if (cpus !== (server.allowed_cpus ?? '')) body.allowed_cpus = cpus === '' ? null : cpus;

  const memory = whole(form.memoryMaxMb);
  if (memory === null || memory < MEMORY_MIN_MB || memory > MEMORY_MAX_MB) {
    return { ok: false, error: SERVER_ERRORS.invalid_memory_max as string };
  }
  if (memory !== server.memory_max_mb) body.memory_max_mb = memory;

  const liveAt = whole(form.seedLiveAt);
  const hysteresis = whole(form.seedHysteresis);
  if (
    liveAt === null ||
    hysteresis === null ||
    liveAt <= 0 ||
    hysteresis < 0 ||
    hysteresis >= liveAt
  ) {
    return { ok: false, error: SERVER_ERRORS.invalid_seed as string };
  }
  if (liveAt !== server.seed_live_at) body.seed_live_at = liveAt;
  if (hysteresis !== server.seed_hysteresis) body.seed_hysteresis = hysteresis;
  return { ok: true, body };
}

/** Problem with the licence text (`set_license`, `service/lifecycle.rs:1465`), or null. */
export function validateLicense(content: string): string | null {
  if (
    content.trim() === '' ||
    new TextEncoder().encode(content).length > LICENSE_MAX_BYTES ||
    content.includes('\0')
  ) {
    return SERVER_ERRORS.invalid_license as string;
  }
  return null;
}

const STATE_LABEL: Record<string, string> = {
  creating: 'Создаётся',
  stopped: 'Остановлен',
  starting: 'Запускается',
  running: 'Работает',
  stopping: 'Останавливается',
  crashed: 'Упал',
  failed: 'Ошибка',
  removing: 'Удаляется',
  removed: 'Удалён',
};

export function stateLabel(state: string): string {
  return STATE_LABEL[state] ?? state;
}

export type StateTone = 'good' | 'warn' | 'crit' | 'neutral';

export function stateTone(state: string): StateTone {
  if (state === 'running') return 'good';
  if (state === 'crashed' || state === 'failed') return 'crit';
  if (state === 'starting' || state === 'stopping' || state === 'creating' || state === 'removing')
    return 'warn';
  return 'neutral';
}

/** Which lifecycle buttons make sense in a state (the API still decides). */
export function lifecycleAvailability(state: string): {
  start: boolean;
  stop: boolean;
  restart: boolean;
  forceStop: boolean;
  reinstall: boolean;
} {
  const idle = state === 'stopped' || state === 'crashed' || state === 'failed';
  const busy = state === 'creating' || state === 'removing' || state === 'removed';
  return {
    start: idle,
    stop: state === 'running' || state === 'starting',
    restart: state === 'running',
    forceStop: !busy && !idle,
    reinstall: idle,
  };
}
