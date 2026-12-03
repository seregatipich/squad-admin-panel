import { GAME_WRITTEN_FILES } from '@squad/shared-config/bridge-methods';
import type { AlertDialogTone } from '@/components/ui';
import { ApiError } from '@/lib/api';

export const POLL_MS = 8000;

/**
 * A 403 (no `config:view`), 404 (no such route) or 409 (`external_server`: no config tree at
 * all) answers the same way on every later poll, so polling stops instead of re-bannering every
 * POLL_MS forever.
 */
export function isHardFailure(error: unknown): boolean {
  return (
    error instanceof ApiError &&
    (error.status === 403 || error.status === 404 || error.status === 409)
  );
}

/**
 * Why the page cannot show any file of this server, decided from the answer to the file list:
 * `external` — the server runs outside the panel host (409 `external_server`), so the panel has
 * no access to its files; `forbidden` — the caller lacks `config:view` (403).
 */
export type ConfigsUnavailable = 'forbidden';

/** The {@link ConfigsUnavailable} reason a failed file-list request stands for, or `null`. */
export function configsUnavailableReason(error: unknown): ConfigsUnavailable | null {
  if (!(error instanceof ApiError)) return null;
  if (error.status === 403) return 'forbidden';
  return null;
}

/**
 * One row of `GET /servers/:id/configs/:name/history`. `author_canonical_name` is the author's
 * player name, or the author label (`system`) for writes the panel made itself.
 */
export interface Version {
  id: string;
  sha256: string;
  parent_version_id: string | null;
  author_player_id: string | null;
  author_canonical_name: string;
  author_ip: string | null;
  message: string | null;
  size: number;
  created_at: string;
}

interface BlameLine {
  text: string;
  version_id: string;
  /** Player who wrote the line; `null` for lines the panel itself wrote. */
  author_player_id: string | null;
  created_at: string;
}

export interface BlameResponse {
  lines: BlameLine[];
  authors: Record<string, string>;
}

/**
 * Почему файл нельзя перезаписать целиком (откатить к версии панели, сбросить к дефолту, восстановить
 * версию), или `null`. Файлы, в которые пишет сама игра (в `Bans.cfg` — строка на каждый `AdminBan`),
 * перечислены в `GAME_WRITTEN_FILES` из `@squad/shared-config`, том же списке, по которому API отвечает
 * кодом `game_written_file`. Правки с диска можно принять, баны снимаются построчно через разбан.
 */
export function gameWrittenBlockedReason(name: string): string | null {
  return (GAME_WRITTEN_FILES as readonly string[]).includes(name)
    ? 'Файл дописывает сама игра при каждом бане, поэтому целиком его перезаписать нельзя: баны снимайте разбаном, а изменения на диске принимайте кнопкой «Принять».'
    : null;
}

export type Eol = 'LF' | 'CRLF';

/**
 * Byte-level shape of a file that Monaco does not keep: its model drops a
 * leading UTF-8 BOM and rewrites every line break to one EOL, so the editor's
 * text alone cannot reproduce what is on disk.
 *
 * @property hasBom The file starts with U+FEFF.
 * @property eol The dominant line terminator (CRLF when more than half of the
 *   line breaks are CRLF, otherwise LF; LF for a file without line breaks).
 * @property mixed The file mixes line terminators, so saving rewrites some of them.
 */
export interface FileFormat {
  hasBom: boolean;
  eol: Eol;
  mixed: boolean;
}

export const PLAIN_FORMAT: FileFormat = { hasBom: false, eol: 'LF', mixed: false };

const BOM = '\uFEFF';
const LINE_BREAK = /\r\n|\r|\n/g;

/**
 * Splits a file as read from disk into the text the editor works with and the
 * format needed to put it back: the BOM is stripped and every line break is
 * rewritten to the dominant EOL, which is exactly what Monaco's `getValue()`
 * returns for it. A lone CR counts as its own line terminator, as in Monaco.
 *
 * @param raw File content exactly as the API returned it.
 * @returns The editor text and the {@link FileFormat} to restore on save.
 */
export function decodeFile(raw: string): { text: string; format: FileFormat } {
  const hasBom = raw.startsWith(BOM);
  const body = hasBom ? raw.slice(BOM.length) : raw;
  const counts = { '\r\n': 0, '\r': 0, '\n': 0 };
  for (const lineBreak of body.match(LINE_BREAK) ?? []) {
    counts[lineBreak as keyof typeof counts] += 1;
  }
  const total = counts['\r\n'] + counts['\r'] + counts['\n'];
  const eol: Eol = counts['\r\n'] * 2 > total ? 'CRLF' : 'LF';
  const kinds = Object.values(counts).filter((count) => count > 0).length;
  return {
    text: normalizeEol(body, eol),
    format: { hasBom, eol, mixed: kinds > 1 },
  };
}

/**
 * Turns the editor text back into file content: line breaks follow the file's
 * original EOL and the BOM, if the file had one, is put back in front.
 *
 * @param text Text taken from the editor.
 * @param format Format detected by {@link decodeFile} when the file was loaded.
 * @returns The content to send to the API. For a file that was neither mixed
 *   nor edited it equals the loaded content byte for byte.
 */
export function encodeFile(text: string, format: FileFormat): string {
  return (format.hasBom ? BOM : '') + normalizeEol(text, format.eol);
}

function normalizeEol(text: string, eol: Eol): string {
  return text.replace(LINE_BREAK, eol === 'CRLF' ? '\r\n' : '\n');
}

export function mixedEolNotice(eol: Eol): { title: string; description: string } {
  return {
    title: 'В файле смешанные переводы строк',
    description: `При сохранении они будут приведены к ${eol}: так записана большая часть файла. Подтвердите, чтобы сохранять файл в таком виде.`,
  };
}

export type Tab = 'editor' | 'history' | 'blame';

export const TABS = [
  { value: 'editor', label: 'Редактор' },
  { value: 'history', label: 'История' },
  { value: 'blame', label: 'Blame' },
];

/**
 * Вопрос, на который оператор ещё не ответил. Диалог подтверждения асинхронный, поэтому
 * намерение хранится: пока окно открыто, страница помнит, что собиралась сделать.
 */
export type Confirmation =
  | { kind: 'switch-file'; name: string }
  | { kind: 'leave-page'; href: string }
  | { kind: 'load-disk-version' }
  | { kind: 'overwrite-disk-version' }
  | { kind: 'restore'; versionId: string; name: string }
  | { kind: 'restart' }
  | { kind: 'drift'; name: string; action: 'accept' | 'revert' }
  | { kind: 'reset'; name: string };

/** Файл, который панель читает замаскированным и не принимает обратно: PUT и restore отвечают 400. */
export const PANEL_MANAGED_FILE = 'License.cfg';

/** Предупреждение для действий, которые перечитывают открытый файл поверх правок в редакторе. */
export const UNSAVED_EDITS_WARNING = ' Несохранённые правки в редакторе будут потеряны.';

export function confirmationText(c: Confirmation): {
  title: string;
  body: string;
  confirmLabel: string;
  tone: AlertDialogTone;
} {
  switch (c.kind) {
    case 'switch-file':
      return {
        title: 'Открыть другой файл?',
        body: 'В открытом файле есть несохранённые правки. Если открыть другой файл, они пропадут — на диске и в истории останется прежнее содержимое.',
        confirmLabel: 'Открыть без сохранения',
        tone: 'default',
      };
    case 'leave-page':
      return {
        title: 'Уйти со страницы?',
        body: 'В открытом файле есть несохранённые правки. Если уйти, они пропадут — на диске и в истории останется прежнее содержимое.',
        confirmLabel: 'Уйти без сохранения',
        tone: 'destructive',
      };
    case 'load-disk-version':
      return {
        title: 'Загрузить версию с диска?',
        body: 'Версия с диска заменит содержимое редактора, ваши несохранённые правки пропадут.',
        confirmLabel: 'Заменить мои правки версией с диска',
        tone: 'destructive',
      };
    case 'overwrite-disk-version':
      return {
        title: 'Перезаписать версию на диске своими правками?',
        body: 'Изменения, появившиеся на диске после открытия файла, будут затёрты следующим сохранением. Перед этим панель сохранит их в историю отдельной версией.',
        confirmLabel: 'Перезаписать осознанно',
        tone: 'destructive',
      };
    case 'restore':
      return {
        title: 'Восстановить эту версию?',
        body: `Содержимое версии станет новой версией файла. История сохранится целиком, ничего не удаляется; если на диске есть правки, которых нет в истории, они сохранятся отдельной версией.${
          c.name === 'Admins.cfg'
            ? ' Блок панели между //SQUAD-PANEL BEGIN и END останется таким, как на диске: восстанавливается только текст вне блока.'
            : ''
        }`,
        confirmLabel: 'Восстановить как новую версию',
        tone: 'default',
      };
    case 'restart':
      return {
        title: 'Перезапустить сервер?',
        body: 'Игроки будут отключены на время рестарта.',
        confirmLabel: 'Перезапустить сервер',
        tone: 'default',
      };
    case 'drift':
      return c.action === 'accept'
        ? {
            title: `Принять правку ${c.name} с диска?`,
            body: 'Содержимое файла с диска станет новой версией в панели.',
            confirmLabel: 'Принять правку с диска',
            tone: 'default',
          }
        : {
            title: `Откатить ${c.name} к версии панели?`,
            body: 'Ручные изменения на диске будут перезаписаны версией панели. Перед этим панель сохранит их в историю отдельной версией.',
            confirmLabel: 'Откатить к версии панели',
            tone: 'destructive',
          };
    case 'reset':
      return {
        title: `Сбросить ${c.name} к депо-дефолту?`,
        body: 'Текущее содержимое файла будет заменено шаблоном из поставки. Прежнее содержимое останется в истории версий.',
        confirmLabel: 'Сбросить к дефолту',
        tone: 'default',
      };
  }
}

/**
 * Итог `AdminReloadServerConfig` после записи файла — поле `reload` ответов PUT, restore и
 * reset-default (`ReloadOutcome` в `apps/api/src/lib/server-configs/reload.ts`).
 */
export type ReloadOutcome =
  | { applied: true; via?: string; command?: string; response?: string }
  | {
      applied: false;
      reason: 'not_running' | 'no_credentials' | 'rcon_failed' | 'not_hot_reload';
      detail?: string;
    };

/** Поля ответа записи версии, по которым видно, что стало с файлом и с сервером. */
export interface WriteResult {
  behavior?: string;
  unchanged?: boolean;
  disk_repaired?: boolean;
  sha256?: string;
  reload?: ReloadOutcome;
}

/**
 * Сообщение оператору после записи файла: записано ли что-нибудь и когда правка дойдёт до игры.
 *
 * Для файлов «на лету» панель сразу шлёт серверу `AdminReloadServerConfig`, и текст говорит, чем
 * это кончилось: «применено» только когда сервер подтвердил перечитывание. Сбой RCON — не сбой
 * записи, поэтому файл сохранён, а сообщение получает тон `warn` и говорит, как применить правку.
 *
 * @param result Ответ API на запись.
 * @param done Чем начинается сообщение: «Сохранено», «Восстановлено как новая версия», …
 * @returns Текст и тон полосы сообщения.
 */
export function describeWriteResult(
  result: WriteResult,
  done: string,
): { text: string; tone: 'good' | 'warn' } {
  if (result.unchanged && !result.disk_repaired) {
    return { text: 'Нет изменений — версия не создана', tone: 'good' };
  }
  if (result.behavior === 'requires_restart') {
    return { text: `${done} — применится после рестарта сервера`, tone: 'good' };
  }
  if (result.behavior === 'rotation') {
    return { text: `${done} — применится со следующего матча`, tone: 'good' };
  }
  const reload = result.reload;
  if (!reload) return { text: done, tone: 'good' };
  if (reload.applied) {
    return { text: `${done} и применено: сервер перечитал конфиги`, tone: 'good' };
  }
  switch (reload.reason) {
    case 'not_running':
      return { text: `${done} — сервер не запущен, файл прочитается при запуске`, tone: 'good' };
    case 'no_credentials':
      return {
        text: `${done}, но не применено: у панели нет RCON-доступа к серверу. Правка вступит в силу после рестарта.`,
        tone: 'warn',
      };
    case 'rcon_failed':
      return {
        text: `${done}, но сервер не подтвердил перечитывание конфигов${reload.detail ? ` (${reload.detail})` : ''}. Правка вступит в силу после рестарта.`,
        tone: 'warn',
      };
    case 'not_hot_reload':
      return { text: done, tone: 'good' };
  }
}

/**
 * Права, которых запись в файл требует сверх `config:edit` / `config:rollback`. Зеркало
 * `FILE_WRITE_PERMISSION` из `apps/api/src/lib/server-configs/common.ts`: сервер проверяет их
 * сам, здесь они нужны, чтобы не предлагать действие, которое закончится ответом 403.
 */
const FILE_WRITE_PERMISSION: Record<string, string> = {
  'Bans.cfg': 'mod:ban_perm',
  'RemoteBanListHosts.cfg': 'mod:ban_perm',
  'Admins.cfg': 'user:manage_roles',
  'RemoteAdminListHosts.cfg': 'user:manage_roles',
};

/**
 * Почему оператору нельзя менять файл, или `null`, когда можно.
 *
 * @param permissions Права из `/api/v1/me`; `undefined`, пока ответ не получен
 *   или не удался: тогда действие не запрещается, решение остаётся за API.
 * @param name Имя файла.
 * @param action `edit` — правка, сброс к дефолту, принятие дрейфа (`config:edit`);
 *   `rollback` — восстановление версии и откат дрейфа (`config:rollback`).
 */
export function writeBlockedReason(
  permissions: readonly string[] | undefined,
  name: string,
  action: 'edit' | 'rollback',
): string | null {
  if (!permissions) return null;
  const required = [action === 'edit' ? 'config:edit' : 'config:rollback'];
  const filePermission = FILE_WRITE_PERMISSION[name];
  if (filePermission) required.push(filePermission);
  const missing = required.find((key) => !permissions.includes(key));
  return missing ? `Недостаточно прав: для этого действия нужно право ${missing}.` : null;
}

const CONFIG_ERROR_TEXT: Record<string, string> = {
  // garnison-backend (`features/servers/service/configs.rs`, `core/agent.rs`)
  config_conflict: 'Файл изменился на диске с момента открытия.',
  agent_not_found: 'Файла нет на диске.',
  agent_unavailable: 'Агент хоста недоступен. Повторите позже.',
  agent_timeout: 'Агент хоста не ответил вовремя. Повторите позже.',
  config_forbidden: 'Файл хранит секреты, панель его не показывает.',
  invalid_config_file: 'Через панель доступны только rnsquadjs.json и файлы <имя>.cfg/.txt.',
  invalid_config: 'Конфиг должен быть текстом не больше 1 МиБ.',
  invalid_server_cfg: 'Server.cfg не прошёл проверку: исправьте строку и сохраните снова.',
  invalid_rnsquadjs: 'rnsquadjs.json не прошёл проверку.',
  invalid_sha256: 'Неверная контрольная сумма открытой версии. Перечитайте файл.',
  no_default: 'Для этого файла нет шаблона по умолчанию.',
  stale_base: 'Файл изменился на диске с момента открытия.',
  rcon_credentials_managed:
    'Password и Port в Rcon.cfg задаёт панель, менять их вручную нельзя: иначе панель потеряет доступ к RCON.',
  rcon_password_unavailable:
    'Пароль RCON в панели неизвестен, поэтому замаскированную строку Password= не из чего восстановить.',
  panel_managed_file: 'Файл управляется панелью и не принимает правок.',
  managed_file: 'Файл управляется панелью отдельным механизмом.',
  file_not_in_allowlist: 'Этот файл нельзя менять через панель.',
  file_not_found: 'Файла нет на диске.',
  bridge_read_failed:
    'Панель не смогла прочитать файл с диска сервера: мост хоста недоступен или нет доступа к файлу. Повторите позже.',
  version_not_found: 'Такой версии нет в истории.',
  game_written_file:
    'Файл дописывает сама игра, поэтому целиком его перезаписать нельзя. Баны снимайте разбаном, изменения на диске принимайте.',
  depot_default_unavailable: 'Шаблон файла из поставки недоступен.',
  no_drift: 'Файл на диске уже совпадает с версией панели.',
  diff_too_large: 'Версии слишком велики для сравнения.',
  external_server: 'У внешнего сервера нет конфигурации под управлением панели.',
  not_found: 'Сервер не найден.',
};

/**
 * Русский текст для полосы ошибки вместо сырого `HTTP 403: {...}`.
 *
 * Код ошибки берётся из JSON-тела ответа API; когда он неизвестен, остаётся
 * текст по статусу. Не-HTTP ошибка (сеть, таймаут) показывает собственное
 * сообщение.
 */
export function describeConfigError(error: unknown): string {
  if (!(error instanceof ApiError)) {
    return error instanceof Error ? error.message : String(error);
  }
  const body = error.jsonBody<{ required_permission?: unknown }>();
  const code = error.errorCode() ?? null;
  if (code === 'forbidden' || (!code && error.status === 403)) {
    const required = body?.required_permission;
    return typeof required === 'string'
      ? `Недостаточно прав: нужно право ${required}.`
      : 'Недостаточно прав для этого действия.';
  }
  if (code && CONFIG_ERROR_TEXT[code]) return CONFIG_ERROR_TEXT[code];
  if (error.status === 401) return 'Сессия истекла, войдите заново.';
  if (error.status === 413) {
    return 'Файл слишком большой: сервер не принимает тело запроса такого размера.';
  }
  if (code === 'validation_failed') {
    return 'Запрос отклонён проверкой данных: файл не длиннее 1 048 576 символов, комментарий не длиннее 500.';
  }
  if (error.status >= 500) return `Ошибка сервера (HTTP ${error.status}). Повторите позже.`;
  return `HTTP ${error.status}`;
}
