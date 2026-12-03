import { TASK_MESSAGE_MAX, type TaskAction, type TaskMode } from '@/lib/data/server-ops';

export const ACTION_LABELS: Record<TaskAction, string> = {
  restart: 'Рестарт',
  stop: 'Остановка',
  start: 'Запуск',
  broadcast: 'Объявление',
};

export const MODE_LABELS: Record<TaskMode, string> = {
  now: 'сразу',
  round_end: 'после конца раунда',
};

/** Russian texts of the backend's machine codes (`service/scheduled_tasks.rs:195-230`). */
export const SCHEDULE_ERRORS: Record<string, string> = {
  not_found: 'Задача или сервер не найдены: возможно, их уже удалили.',
  invalid_cron:
    'Расписание не принято: пять полей cron в UTC, и оно должно когда-нибудь сработать.',
  invalid_action: 'Действие — рестарт, остановка, запуск или объявление.',
  invalid_mode: 'Режим — сразу или после конца раунда.',
  invalid_message: `Текст объявления — от 1 до ${TASK_MESSAGE_MAX} символов; объявлению он обязателен.`,
};

const WEEKDAYS_RU = ['вс', 'пн', 'вт', 'ср', 'чт', 'пт', 'сб'];

/**
 * Человеческое описание частых 5-полевых cron (UTC): «Ежедневно в 04:15 UTC», «Каждый час в :30»,
 * «Каждые 15 мин», «пн, ср в 06:00 UTC», «Ежемесячно, 1-го в 03:00 UTC». Прочее — `null`, тогда
 * остаётся только само выражение.
 */
export function describeCron(expr: string): string | null {
  const parts = expr.trim().split(/\s+/);
  if (parts.length !== 5) return null;
  const [min, hour, dom, mon, dow] = parts as [string, string, string, string, string];
  const num = (v: string) => /^\d{1,2}$/.test(v);
  const at = () => `${hour.padStart(2, '0')}:${min.padStart(2, '0')} UTC`;
  if (/^\*\/\d+$/.test(min) && hour === '*' && dom === '*' && mon === '*' && dow === '*') {
    return `Каждые ${min.slice(2)} мин`;
  }
  if (num(min) && hour === '*' && dom === '*' && mon === '*' && dow === '*') {
    return `Каждый час в :${min.padStart(2, '0')}`;
  }
  if (!num(min) || !num(hour) || mon !== '*') return null;
  if (dom === '*' && dow === '*') return `Ежедневно в ${at()}`;
  if (dom === '*' && /^[0-7](,[0-7])*$/.test(dow)) {
    const days = dow.split(',').map((d) => WEEKDAYS_RU[Number(d) % 7]);
    return `${days.join(', ')} в ${at()}`;
  }
  if (num(dom) && dow === '*') return `Ежемесячно, ${dom}-го в ${at()}`;
  return null;
}

export interface TaskForm {
  cron: string;
  action: TaskAction;
  mode: TaskMode;
  message: string;
}

export const EMPTY_FORM: TaskForm = { cron: '', action: 'restart', mode: 'now', message: '' };

/**
 * The `POST` body, or the first problem. The full cron grammar lives in the backend
 * (`Cron::parse`, `invalid_cron`); here only the field count is checked.
 */
export function bodyFromForm(
  form: TaskForm,
):
  | { ok: true; body: { cron: string; action: TaskAction; mode: TaskMode; message?: string } }
  | { ok: false; error: string } {
  const cron = form.cron.trim().split(/\s+/).join(' ');
  if (cron.split(' ').length !== 5) {
    return { ok: false, error: 'Расписание — пять полей cron, например «0 4 * * *» (UTC).' };
  }
  const message = form.message.trim();
  if (form.action === 'broadcast' && message === '') {
    return { ok: false, error: SCHEDULE_ERRORS.invalid_message as string };
  }
  if ([...message].length > TASK_MESSAGE_MAX) {
    return { ok: false, error: SCHEDULE_ERRORS.invalid_message as string };
  }
  return {
    ok: true,
    body: {
      cron,
      action: form.action,
      mode: form.mode,
      ...(message !== '' ? { message } : {}),
    },
  };
}
