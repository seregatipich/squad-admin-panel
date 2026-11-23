'use client';

import { useState } from 'react';
import { PlayerIdentityCell, PlayerIdLine } from '@/components/PlayerIdentityCell';
import { RequestErrorBanner } from '@/components/RequestErrorBanner';
import { ResponsiveList } from '@/components/templates';
import {
  AlertDialog,
  Badge,
  type BadgeTone,
  Button,
  Card,
  CardBody,
  CardHeader,
  DateTime,
  EmptyState,
  InlineBanner,
  SkeletonTable,
  Table,
  TableBody,
  TableHead,
  TableRow,
  Td,
  Th,
} from '@/components/ui';
import { ApiError, apiFetch } from '@/lib/api';
import { formatDateOrDash, formatDateTimeRu, formatDurationRu } from '@/lib/format';
import { describeLoadError } from '@/lib/load-error';
import { hasPermission, useMe } from '@/lib/me-context';
import { useApiResource } from '@/lib/use-polled-resource';
import { describeUnbanError } from '../player-card-helpers';
import { Code, HowItWorks, withCode } from './sections';

const POLL_MS = 60_000;

type BanState =
  | 'enforced'
  | 'ledger_only'
  | 'unknown'
  | 'mismatch'
  | 'unmanaged'
  | 'expired_in_file';

/** Один бан из `GET /api/v1/servers/:id/bans/effective`. */
export interface EffectiveBanRow {
  state: BanState;
  provenance: 'panel' | 'unmanaged';
  enforced_via: 'bans_cfg' | 'remote_list' | null;
  moderation_action_id: string | null;
  /** Событие лога, по которому бан «Не из панели» принимают в журнал. */
  observation_event_id: string | null;
  /**
   * Строка Bans.cfg, которую видит только файл (бан «Не из панели» без записи в логе): по ней же
   * бан принимают в журнал. `null` — бан из журнала панели или из лога.
   */
  file_line?: { id: string; expiry_unix: number } | null;
  /** Админ, названный в строке лога (`N/A` для RCON). */
  observed_admin_label: string | null;
  player_id: string | null;
  name: string;
  steam_id64: string | null;
  eos_id: string | null;
  reason: string | null;
  issued_at: string;
  /** `null` — бан бессрочный. */
  expires_at: string | null;
  observed_at: string | null;
  last_join_refused_at: string | null;
  /**
   * Есть ли строка игрока в Bans.cfg по последнему чтению файла. `null` — неизвестно: внешний
   * сервер, файл ещё не читали или бан держится списком панели.
   */
  line_in_file?: boolean | null;
  /** Когда первое чтение файла после выдачи бана не нашло ранее виденную строку; `null` — не известно. */
  gone_at?: string | null;
  /** Строка есть, но истекла, а журнал считает бан действующим; `null` — неизвестно. */
  expired_in_file?: boolean | null;
}

/**
 * Состояние скачивания списка банов игрой (issue #196, S6). `null` — проверка к серверу не
 * относится (сервер не запущен, у него нет привязанного токена банов или игра ни разу не
 * скачивала список).
 */
export interface StaleFetch {
  /**
   * Игра не скачала список на старте последнего матча, и есть бан, который держится только в
   * списке панели.
   */
  stale: boolean;
  /** Список не скачан на старте последнего матча (независимо от того, есть ли баны в списке). */
  overdue: boolean;
  /**
   * Панель может определить, пора ли игре скачивать список. При `false` значения `stale: false` и
   * `overdue: false` ничего не говорят о сервере (отсутствует в ответе старого API).
   */
  assessable?: boolean;
  /**
   * Почему проверить нельзя: `no_match_data` — панель не знает о матчах сервера (нет источника
   * логов), `match_start_too_old` — последний матч начался больше 3 часов назад (сервер
   * остановлен или обновляется).
   */
  unassessable_reason?: 'no_match_data' | 'match_start_too_old' | null;
  last_fetched_at: string;
  age_seconds: number;
  /** Старт последнего матча сервера; `null` — данных о матчах нет. */
  latest_match_started_at: string | null;
  /** Действующие баны панели, которые держатся только в списке. */
  list_only_bans: number;
}

interface EffectiveBansResponse {
  server_id: string;
  generated_at: string;
  observation_days: number;
  log_observation: 'container' | 'ssh' | 'none';
  /** `none` — внешний сервер: панель не читает его Bans.cfg. */
  file_observation?: 'container' | 'none';
  /** Время первого чтения Bans.cfg сервера панелью; `null` — файл ещё не читали. */
  file_observed_since?: string | null;
  stale_fetch?: StaleFetch | null;
  /** Сколько всего строк Bans.cfg «Не из панели» (с учётом не показанных). Нет поля у старого API. */
  unmanaged_file_total?: number;
  /** Строк Bans.cfg «Не из панели» больше, чем показано: список обрезан по самым новым. */
  unmanaged_file_truncated?: boolean;
  bans: EffectiveBanRow[];
}

const STATE_INFO: Record<BanState, { label: string; tone: BadgeTone; hint: string }> = {
  enforced: {
    label: 'Действует',
    tone: 'good',
    hint: 'Игра применила бан: он виден в её логе или сервер скачал список после выдачи бана.',
  },
  ledger_only: {
    label: 'Только в панели',
    tone: 'warn',
    hint: 'Панель считает игрока забаненным, но ничто не показывает, что игра это применила (нет строки в логе, список ещё не скачан или строка пропала из Bans.cfg).',
  },
  unknown: {
    label: 'Неизвестно',
    tone: 'neutral',
    hint: 'Панель считает игрока забаненным, а у сервера нет источника логов: отсутствие строки в логе ничего не доказывает. Проверить можно только в самом Bans.cfg.',
  },
  mismatch: {
    label: 'Срок не совпадает',
    tone: 'warn',
    hint: 'Игра записала бан в лог с другим сроком, чем в журнале панели (разница больше 5 секунд или один из сроков бессрочный). Запись журнала не меняется: решите, какая сторона верна.',
  },
  unmanaged: {
    label: 'Не из панели',
    tone: 'neutral',
    hint: 'Бан увиден в логе игры или как строка в Bans.cfg сервера панели, но в журнале панели его нет: админ в игре, другой инструмент или правка файла вручную.',
  },
  expired_in_file: {
    label: 'Истёк в файле',
    tone: 'warn',
    hint: 'Журнал панели считает бан действующим, но строка игрока в Bans.cfg уже истекла: игра его не применяет. Срок в журнале и в файле расходится.',
  },
};

const VIA_LABEL = { bans_cfg: 'Bans.cfg', remote_list: 'Список панели' } as const;

type FileLineInfo = { label: string; tone: BadgeTone; hint: string };

/**
 * Что известно о строке бана в Bans.cfg. Строки видны только у серверов панели: файл внешнего
 * сервера панель не читает, для него и для сервера, файл которого ещё не читали, ответ
 * «неизвестно». Бан в списке панели строки в файле не имеет по замыслу. Для бана «Не из панели»
 * строка показана так же, как для бана из журнала.
 */
function describeFileLine(
  ban: EffectiveBanRow,
  fileObservation: EffectiveBansResponse['file_observation'],
): FileLineInfo | null {
  if (ban.enforced_via !== 'bans_cfg' && ban.provenance !== 'unmanaged') return null;
  if (fileObservation === 'none') {
    return {
      label: 'неизвестно',
      tone: 'neutral',
      hint: 'У внешнего сервера панель не читает Bans.cfg: есть ли строка бана в файле, она не знает.',
    };
  }
  if (ban.gone_at) {
    return {
      label: `Пропала ${formatDateOrDash(ban.gone_at)}`,
      tone: 'warn',
      hint: 'Строка была в Bans.cfg и пропала (удалена вручную или в игре). Время — первое чтение файла, которое её не нашло. Игра может держать бан в памяти до следующего матча.',
    };
  }
  if (ban.expired_in_file) {
    return {
      label: 'Истекла',
      tone: 'warn',
      hint: 'Строка игрока в Bans.cfg есть, но её срок прошёл.',
    };
  }
  if (ban.line_in_file === true) {
    return { label: 'Есть', tone: 'good', hint: 'Строка игрока есть в Bans.cfg.' };
  }
  if (ban.line_in_file === false) {
    return {
      label: 'Нет',
      tone: 'neutral',
      hint: 'Строки игрока нет в Bans.cfg, и панель её не видела: бан мог не попасть в файл или строку убрали до первого чтения.',
    };
  }
  return {
    label: 'неизвестно',
    tone: 'neutral',
    hint: 'Панель ещё не прочитала Bans.cfg этого сервера.',
  };
}

function FileLineBadge({
  ban,
  fileObservation,
}: {
  ban: EffectiveBanRow;
  fileObservation: EffectiveBansResponse['file_observation'];
}) {
  const line = describeFileLine(ban, fileObservation);
  if (!line) return '—';
  return (
    <Badge tone={line.tone} size="sm" title={line.hint}>
      {line.label}
    </Badge>
  );
}

const ADOPT_ERROR_TEXT: Record<string, string> = {
  forbidden: 'Недостаточно прав: нужны разрешение на перманентный бан и право ban в игре.',
  server_not_found: 'Сервер не найден.',
  unmanaged_ban_not_found:
    'Этот бан больше не «Не из панели»: он истёк, снят, уже принят или его строка пропала из Bans.cfg. Обновите список.',
  already_adopted: 'Этот бан уже принят в журнал. Обновите список.',
  player_unknown:
    'Панель ещё не видела этого игрока, поэтому запись в журнале не создаётся. Игрок появится после первого захода на любой сервер панели.',
  ledger_ban_exists:
    'У игрока уже есть действующий бан в журнале на этом сервере. Строка в файле может быть дольше: дождитесь окончания бана в журнале и усыновите её, либо снимите бан и выдайте постоянный.',
};

function describeAdoptError(error: unknown): string {
  if (error instanceof ApiError) {
    const code = error.codeOrStatus();
    const text = typeof code === 'string' ? ADOPT_ERROR_TEXT[code] : undefined;
    if (text) return text;
  }
  return describeLoadError(error);
}

/**
 * Тело запроса на принятие бана «Не из панели» в журнал: по событию лога или по строке Bans.cfg.
 * `null`, если принять нельзя: игрок неизвестен панели, нет ни события, ни строки в файле или
 * строка уже пропала из файла.
 */
function banKey(ban: EffectiveBanRow): string {
  return (
    ban.moderation_action_id ??
    ban.observation_event_id ??
    (ban.file_line ? `${ban.file_line.id}:${ban.file_line.expiry_unix}` : ban.issued_at)
  );
}

function adoptTargetOf(ban: EffectiveBanRow): object | null {
  if (ban.state !== 'unmanaged' || !ban.player_id) return null;
  if (ban.observation_event_id) {
    return {
      observation_event_id: ban.observation_event_id,
      reason: `Принят из лога игры (админ: ${ban.observed_admin_label ?? 'неизвестно'})`,
    };
  }
  if (ban.file_line && ban.line_in_file === true) {
    return {
      file_line: ban.file_line,
      reason: 'Принят из Bans.cfg сервера (строки без записи в журнале)',
    };
  }
  return null;
}

interface PendingAction {
  kind: 'adopt' | 'remove';
  ban: EffectiveBanRow;
}

const UNASSESSABLE_REASON_TEXT = {
  no_match_data:
    'Панель не знает о матчах этого сервера (нет источника логов), поэтому не видит, когда игре пора скачивать список.',
  match_start_too_old:
    'Последний матч начался слишком давно (больше 3 часов назад): сервер остановлен или обновляется, поэтому скачивание не ожидается.',
} as const;

function parseResponse(body: unknown): EffectiveBansResponse | null {
  if (typeof body !== 'object' || body === null) return null;
  const value = body as Partial<EffectiveBansResponse>;
  return Array.isArray(value.bans) ? (value as EffectiveBansResponse) : null;
}

/**
 * Секция настроек сервера «Действующие баны» (issue #196, фазы 3 и 4).
 *
 * Собирается из журнала банов панели и строк лога игры (`ban.observed`, `ban.join_refused`).
 * Для сервера панели добавлен столбец «Строка в Bans.cfg» (`line_in_file`, `gone_at`,
 * `expired_in_file`): их даёт чтение файла воркером config-sync; у внешнего сервера и пока файл
 * не прочитан там «неизвестно». Строка Bans.cfg сервера панели, которую не объясняет ни одна
 * запись журнала (правка вручную, другой инструмент, автокик за тимкилл), показана как «Не из
 * панели» с `file_line`; после удаления строки из файла у неё появляется `gone_at`. Таких строк
 * показано не больше лимита API (самые новые), при обрезке над таблицей стоит предупреждение с
 * числом строк в файле (`unmanaged_file_truncated`). Бан, выданный в
 * игре без источника логов, у внешнего сервера не виден. Список доступен пользователям с
 * `player:view`.
 *
 * Когда игра не скачала список банов панели на старте последнего матча (`stale_fetch.stale`) и
 * в таблице есть хотя бы один бан, который держится только в списке, над таблицей показано
 * предупреждение: при неудачном скачивании игра загружает 0 банов из списка (issue #196, S6).
 * Без таких банов предупреждения нет: терять нечего. Поведение бана не меняется.
 *
 * Когда проверить скачивание нельзя (`stale_fetch.assessable === false`: у сервера нет данных о
 * матчах или последний матч начался больше 3 часов назад) и в таблице есть бан, который
 * держится только в списке, показано нейтральное сообщение: отсутствие предупреждения тогда не
 * значит, что список скачивается.
 *
 * Бан «Не из панели» можно принять в журнал («Принять в журнал», нужно `mod:ban_perm`): панель
 * создаёт запись о бане по строке лога или по строке Bans.cfg (со сроком этой строки), игре
 * ничего не отправляется, а сама запись попадает в опубликованный список банов. Строку, которой
 * уже нет в файле, принять нельзя. «Принять и снять» (дополнительно `mod:unban`) сразу откатывает
 * принятый бан обычным разбаном, то есть удаляет строку из Bans.cfg сервера панели.
 *
 * @param serverId Сервер, баны которого показаны.
 */
export function EffectiveBansSection({ serverId }: { serverId: string }) {
  const { me } = useMe();
  const canView = hasPermission(me, 'player:view');
  const resource = useApiResource<EffectiveBansResponse>(
    `/api/v1/servers/${serverId}/bans/effective`,
    { parse: parseResponse, intervalMs: POLL_MS, enabled: canView },
  );
  const data = resource.data;
  const bans = data?.bans ?? [];
  const staleFetch = data?.stale_fetch?.stale ? data.stale_fetch : null;
  const unassessableFetch = data?.stale_fetch?.assessable === false ? data.stale_fetch : null;
  const listOnlyBans = bans.filter((ban) => ban.enforced_via === 'remote_list').length;
  const canAdopt = hasPermission(me, 'mod:ban_perm');
  const canRemove = canAdopt && hasPermission(me, 'mod:unban');

  /** «Принять в журнал» и «Принять и снять»: столбиком в таблице, в ряд в карточке телефона. */
  const banActions = (ban: EffectiveBanRow, row = false) =>
    adoptTargetOf(ban) ? (
      <div className={row ? 'flex flex-wrap gap-2' : 'flex flex-col items-stretch gap-1.5'}>
        <Button size="sm" variant="secondary" onClick={() => setPending({ kind: 'adopt', ban })}>
          Принять в журнал
        </Button>
        {canRemove ? (
          // Outline with red text and no red fill even on hover: the red fill belongs to the
          // confirmation dialog only (recheck, condition 1).
          <Button
            size="sm"
            variant="secondary"
            className="border-crit/60 text-crit-ink"
            onClick={() => setPending({ kind: 'remove', ban })}
          >
            Принять и снять
          </Button>
        ) : null}
      </div>
    ) : ban.state === 'unmanaged' && !ban.player_id ? (
      <span className="text-xs text-ink-3">игрок неизвестен панели</span>
    ) : null;
  const [pending, setPending] = useState<PendingAction | null>(null);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionNotice, setActionNotice] = useState<string | null>(null);

  async function confirmPending() {
    if (!pending) return;
    const { kind, ban } = pending;
    const adoptTarget = adoptTargetOf(ban);
    if (!adoptTarget) return;
    setBusy(true);
    setActionError(null);
    setActionNotice(null);
    let adoptedId: string | null = null;
    try {
      const adopted = await apiFetch<{ moderation_action_id: string }>(
        `/api/v1/servers/${serverId}/bans/adopt`,
        {
          method: 'POST',
          json: adoptTarget,
        },
      );
      adoptedId = adopted.moderation_action_id;
    } catch (error) {
      setActionError(describeAdoptError(error));
    }
    if (adoptedId && kind === 'remove') {
      try {
        await apiFetch(`/api/v1/moderation-actions/${adoptedId}/revert`, {
          method: 'POST',
          json: {
            reason: ban.file_line
              ? 'Снят после принятия в журнал из Bans.cfg'
              : 'Снят после принятия в журнал из лога игры',
          },
        });
        setActionNotice(`Бан игрока ${ban.name} принят в журнал и снят.`);
      } catch (error) {
        setActionError(
          `Бан принят в журнал, но снять его не удалось: ${describeUnbanError(error)} Он остался в журнале как бан панели; снять его можно из истории модерации игрока.`,
        );
      }
    } else if (adoptedId) {
      setActionNotice(`Бан игрока ${ban.name} принят в журнал.`);
    }
    setBusy(false);
    setPending(null);
    await resource.refresh();
  }

  return (
    // biome-ignore lint/correctness/useUniqueElementIds: fixed anchor target for deep links; rendered once per page
    <section id="effective-bans" aria-label="Действующие баны" className="space-y-3">
      <Card padding="none">
        <CardHeader title="Действующие баны" count={bans.length > 0 ? bans.length : undefined} />
        <CardBody>
          <HowItWorks
            summary={withCode(
              'Баны, которые сейчас действуют на сервере: из журнала панели, лога игры и Bans.cfg.',
            )}
          >
            <p>
              Список собран из журнала банов панели и строк лога игры за последние{' '}
              {data?.observation_days ?? 90} дней. У серверов панели <Code>Bans.cfg</Code> читается
              раз в минуту: по нему видно, пропала ли строка бана из файла и истекла ли она, а
              строки, которых нет в журнале панели, показаны как «Не из панели». Файл внешнего
              сервера панель не читает (там «неизвестно»), а лог не показывает строку, которую
              удалили из файла вручную, поэтому бан «Не из панели» из лога остаётся в списке до
              конца срока бана; строка из файла остаётся неделю после удаления.
            </p>
          </HowItWorks>
        </CardBody>
        {me !== null && !canView ? (
          <EmptyState
            title="Нет доступа"
            description="Список действующих банов доступен пользователям с разрешением player:view."
          />
        ) : (
          <div className="space-y-3 px-4 pb-4">
            {staleFetch && listOnlyBans > 0 ? (
              <InlineBanner
                tone="crit"
                title="Игра не скачала список банов на старте матча"
                description={`Последнее скачивание: ${formatDateTimeRu(staleFetch.last_fetched_at)} (${formatDurationRu(staleFetch.age_seconds)} назад)${staleFetch.latest_match_started_at ? `, а последний матч начался ${formatDateTimeRu(staleFetch.latest_match_started_at)}` : ''}. Игра скачивает список на старте каждого матча; если скачивание не удалось, она загрузила 0 банов из него. Баны, которые держатся только в списке панели, могут не действовать в этом матче (таких банов в таблице: ${listOnlyBans}). Проверьте, что адрес списка доступен игровому серверу.`}
              />
            ) : null}
            {unassessableFetch && listOnlyBans > 0 ? (
              <InlineBanner
                tone="info"
                title="Нельзя проверить, скачивает ли игра список банов"
                description={`${UNASSESSABLE_REASON_TEXT[unassessableFetch.unassessable_reason ?? 'no_match_data']} Это не значит, что список скачивается: баны, которые держатся только в списке панели (таких банов в таблице: ${listOnlyBans}), могут не действовать, если игра не скачала список на старте матча.`}
              />
            ) : null}
            {data?.log_observation === 'none' ? (
              <InlineBanner
                tone="warn"
                title="У сервера нет источника логов"
                description="Баны, выданные в игре админами или другими инструментами, здесь не видны: панель узнаёт о них только из лога игры. Настройте источник логов в разделе выше."
              />
            ) : null}
            {actionError ? (
              <InlineBanner
                tone="crit"
                title="Не удалось выполнить действие"
                description={actionError}
                onDismiss={() => setActionError(null)}
                dismissLabel="Скрыть сообщение"
              />
            ) : null}
            {actionNotice ? (
              <InlineBanner
                tone="good"
                title={actionNotice}
                onDismiss={() => setActionNotice(null)}
                dismissLabel="Скрыть сообщение"
              />
            ) : null}
            {resource.errorMessage ? (
              <RequestErrorBanner
                message={resource.errorMessage}
                onRetry={() => void resource.refresh()}
              />
            ) : null}
            {data?.unmanaged_file_truncated ? (
              <InlineBanner
                tone="warn"
                title={withCode('Показана только часть строк Bans.cfg')}
                description={`В файле ${data.unmanaged_file_total ?? 'много'} строк, которых нет в журнале панели; в списке самые новые: ${bans.filter((ban) => ban.file_line).length}. Остальные в списке не показаны.`}
              />
            ) : null}
            {me === null || resource.loading ? (
              <SkeletonTable rows={3} cols={5} label="Загрузка действующих банов" />
            ) : data && bans.length === 0 ? (
              <p className="text-sm text-ink-2">Действующих банов на этом сервере нет.</p>
            ) : data ? (
              // На телефоне — карточки: пять колонок уходили за край вместе с действиями (recheck NB2).
              <ResponsiveList
                label="Действующие баны"
                items={bans}
                getKey={banKey}
                renderCard={(ban) => (
                  <div className="space-y-2 px-3 py-2.5">
                    <div className="flex items-start justify-between gap-2">
                      <PlayerIdentityCell name={ban.name} playerId={ban.steam_id64 ?? ban.eos_id} />
                      <Badge
                        tone={STATE_INFO[ban.state].tone}
                        size="sm"
                        title={STATE_INFO[ban.state].hint}
                      >
                        {STATE_INFO[ban.state].label}
                      </Badge>
                    </div>
                    {ban.reason ? <p className="text-xs text-ink-2">{ban.reason}</p> : null}
                    <div className="flex flex-wrap gap-x-3 gap-y-0.5 font-mono text-[11px] text-ink-3">
                      <span>
                        до <DateTime value={ban.expires_at} fallback="навсегда" />
                      </span>
                      <span>
                        выдан <DateTime value={ban.issued_at} />
                      </span>
                      {ban.enforced_via ? <span>{VIA_LABEL[ban.enforced_via]}</span> : null}
                      <FileLineBadge ban={ban} fileObservation={data.file_observation} />
                    </div>
                    {canAdopt ? banActions(ban, true) : null}
                  </div>
                )}
                table={
                  <Table ariaLabel="Действующие баны">
                    <TableHead>
                      <tr>
                        {/* Пять колонок вместо девяти: путь и строка файла — под состоянием, дата
                            выдачи и отказ во входе — под сроком. Так таблица помещается в колонку
                            настроек без прокрутки вбок (ревью B4). */}
                        <Th>Игрок</Th>
                        <Th>Состояние · путь</Th>
                        <Th>Причина</Th>
                        <Th>Срок</Th>
                        {canAdopt ? (
                          <Th>
                            <span className="sr-only">Действия</span>
                          </Th>
                        ) : null}
                      </tr>
                    </TableHead>
                    <TableBody>
                      {bans.map((ban) => (
                        <TableRow key={banKey(ban)}>
                          <Td>
                            <PlayerIdentityCell
                              name={ban.name}
                              playerId={ban.steam_id64 ?? ban.eos_id}
                            />
                            {ban.steam_id64 && ban.eos_id ? (
                              <PlayerIdLine value={ban.eos_id} middle />
                            ) : null}
                          </Td>
                          <Td>
                            <div className="flex flex-col items-start gap-1">
                              <Badge
                                tone={STATE_INFO[ban.state].tone}
                                size="sm"
                                title={STATE_INFO[ban.state].hint}
                              >
                                {STATE_INFO[ban.state].label}
                              </Badge>
                              <span className="text-xs text-ink-3">
                                {ban.enforced_via ? VIA_LABEL[ban.enforced_via] : '—'}
                              </span>
                              <span className="text-xs text-ink-3" title="Строка в Bans.cfg">
                                <FileLineBadge ban={ban} fileObservation={data.file_observation} />
                              </span>
                            </div>
                          </Td>
                          <Td className="text-xs text-ink-2">{ban.reason ?? '—'}</Td>
                          <Td className="text-xs whitespace-nowrap text-ink-3">
                            <div className="text-ink-2">
                              <DateTime value={ban.expires_at} fallback="навсегда" />
                            </div>
                            <div title="Выдан">
                              выдан <DateTime value={ban.issued_at} />
                            </div>
                            {ban.last_join_refused_at ? (
                              <div title="Последний отказ во входе">
                                отказ во входе <DateTime value={ban.last_join_refused_at} />
                              </div>
                            ) : null}
                          </Td>
                          {canAdopt ? <Td>{banActions(ban)}</Td> : null}
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                }
              />
            ) : null}
          </div>
        )}
      </Card>
      <AlertDialog
        open={pending !== null}
        onClose={() => {
          if (!busy) setPending(null);
        }}
        title={pending?.kind === 'remove' ? 'Принять бан и снять его' : 'Принять бан в журнал'}
        tone={pending?.kind === 'remove' ? 'destructive' : 'default'}
        body={
          pending?.kind === 'remove' ? (
            // Имя игрока — данные, в <code> не превращается; технические имена — только в тексте панели.
            <>
              Панель запишет бан игрока {pending.ban.name} в журнал и сразу снимет его обычным
              разбаном: удалит строку из <Code>Bans.cfg</Code> сервера. На внешнем сервере файла
              нет, снять бан не получится, и бан останется в журнале. В игре бан перестанет
              действовать при следующем старте матча.
            </>
          ) : (
            <>
              Панель запишет бан игрока {pending?.ban.name ?? ''} в журнал по{' '}
              {pending?.ban.file_line ? (
                <>
                  строке <Code>Bans.cfg</Code>
                </>
              ) : (
                'строке лога'
              )}
              . Игре ничего не отправляется. С этого момента бан виден на карточке игрока, его можно
              снять в панели, и он попадает в список банов, который скачивают серверы (для токена
              без привязки к серверу — на все серверы).
            </>
          )
        }
        confirmLabel={pending?.kind === 'remove' ? 'Принять и снять' : 'Принять в журнал'}
        busy={busy}
        onConfirm={() => void confirmPending()}
      />
    </section>
  );
}
