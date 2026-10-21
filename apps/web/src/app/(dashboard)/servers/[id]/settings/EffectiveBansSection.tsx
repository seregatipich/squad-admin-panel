'use client';

import { useState } from 'react';
import { RequestErrorBanner } from '@/components/RequestErrorBanner';
import {
  AlertDialog,
  Badge,
  type BadgeTone,
  Button,
  Card,
  CardBody,
  CardHeader,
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

const POLL_MS = 60_000;

type BanState = 'enforced' | 'ledger_only' | 'unknown' | 'mismatch' | 'unmanaged';

/** Один бан из `GET /api/v1/servers/:id/bans/effective`. */
export interface EffectiveBanRow {
  state: BanState;
  provenance: 'panel' | 'unmanaged';
  enforced_via: 'bans_cfg' | 'remote_list' | null;
  moderation_action_id: string | null;
  /** Событие лога, по которому бан «Не из панели» принимают в журнал. */
  observation_event_id: string | null;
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
  stale_fetch?: StaleFetch | null;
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
    hint: 'Панель считает игрока забаненным, но ничто не показывает, что игра это применила (нет строки в логе или список ещё не скачан).',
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
    hint: 'Бан увиден в логе игры, но в журнале панели его нет: админ в игре или другой инструмент.',
  },
};

const VIA_LABEL = { bans_cfg: 'Bans.cfg', remote_list: 'Список панели' } as const;

const ADOPT_ERROR_TEXT: Record<string, string> = {
  forbidden: 'Недостаточно прав: нужны разрешение на перманентный бан и право ban в игре.',
  server_not_found: 'Сервер не найден.',
  unmanaged_ban_not_found:
    'Этот бан больше не «Не из панели»: он истёк, снят или уже принят. Обновите список.',
  already_adopted: 'Этот бан уже принят в журнал. Обновите список.',
  player_unknown:
    'Панель ещё не видела этого игрока, поэтому запись в журнале не создаётся. Игрок появится после первого захода на любой сервер панели.',
  ledger_ban_exists: 'У игрока уже есть действующий бан в журнале на этом сервере.',
};

function describeAdoptError(error: unknown): string {
  if (error instanceof ApiError) {
    const code = error.codeOrStatus();
    const text = typeof code === 'string' ? ADOPT_ERROR_TEXT[code] : undefined;
    if (text) return text;
  }
  return describeLoadError(error);
}

interface PendingAction {
  kind: 'adopt' | 'remove';
  ban: EffectiveBanRow;
}

function parseResponse(body: unknown): EffectiveBansResponse | null {
  if (typeof body !== 'object' || body === null) return null;
  const value = body as Partial<EffectiveBansResponse>;
  return Array.isArray(value.bans) ? (value as EffectiveBansResponse) : null;
}

/**
 * Секция настроек сервера «Действующие баны» (issue #196, фазы 3 и 4).
 *
 * Собирается из журнала банов панели и строк лога игры (`ban.observed`, `ban.join_refused`);
 * файл Bans.cfg не читается. Поэтому бан, выданный в игре без источника логов, не виден, а
 * строку, удалённую из файла вручную, лог не покажет. Список доступен пользователям с
 * `player:view`.
 *
 * Когда игра не скачала список банов панели на старте последнего матча (`stale_fetch.stale`) и
 * в таблице есть хотя бы один бан, который держится только в списке, над таблицей показано
 * предупреждение: при неудачном скачивании игра загружает 0 банов из списка (issue #196, S6).
 * Без таких банов предупреждения нет: терять нечего. Поведение бана не меняется.
 *
 * Бан «Не из панели» можно принять в журнал («Принять в журнал», нужно `mod:ban_perm`): панель
 * создаёт запись о бане по строке лога, игре ничего не отправляется, а сама запись попадает в
 * опубликованный список банов. «Принять и снять» (дополнительно `mod:unban`) сразу откатывает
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
  const listOnlyBans = bans.filter((ban) => ban.enforced_via === 'remote_list').length;
  const canAdopt = hasPermission(me, 'mod:ban_perm');
  const canRemove = canAdopt && hasPermission(me, 'mod:unban');
  const [pending, setPending] = useState<PendingAction | null>(null);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionNotice, setActionNotice] = useState<string | null>(null);

  async function confirmPending() {
    if (!pending?.ban.observation_event_id) return;
    const { kind, ban } = pending;
    setBusy(true);
    setActionError(null);
    setActionNotice(null);
    let adoptedId: string | null = null;
    try {
      const adopted = await apiFetch<{ moderation_action_id: string }>(
        `/api/v1/servers/${serverId}/bans/adopt`,
        {
          method: 'POST',
          json: {
            observation_event_id: ban.observation_event_id,
            reason: `Принят из лога игры (админ: ${ban.observed_admin_label ?? 'неизвестно'})`,
          },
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
          json: { reason: 'Снят после принятия в журнал из лога игры' },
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
          <p className="text-sm text-ink-2">
            Список собран из журнала банов панели и строк лога игры за последние{' '}
            {data?.observation_days ?? 90} дней, а не из чтения Bans.cfg. Лог не показывает строку,
            которую удалили из файла вручную, поэтому «Не из панели» остаётся в списке до конца
            срока бана.
          </p>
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
            {me === null || resource.loading ? (
              <SkeletonTable rows={3} cols={7} label="Загрузка действующих банов" />
            ) : data && bans.length === 0 ? (
              <p className="text-sm text-ink-2">Действующих банов на этом сервере нет.</p>
            ) : data ? (
              <Table ariaLabel="Действующие баны">
                <TableHead>
                  <tr>
                    <Th>Игрок</Th>
                    <Th>Состояние</Th>
                    <Th>Путь</Th>
                    <Th>Причина</Th>
                    <Th>Выдан</Th>
                    <Th>Срок</Th>
                    <Th>Отказ во входе</Th>
                    {canAdopt ? <Th>Действия</Th> : null}
                  </tr>
                </TableHead>
                <TableBody>
                  {bans.map((ban) => (
                    <TableRow
                      key={ban.moderation_action_id ?? ban.observation_event_id ?? ban.issued_at}
                    >
                      <Td>
                        <div className="text-sm text-ink">{ban.name}</div>
                        <div className="font-mono text-xs text-ink-3">
                          {[ban.steam_id64, ban.eos_id].filter(Boolean).join(' · ')}
                        </div>
                      </Td>
                      <Td>
                        <Badge
                          tone={STATE_INFO[ban.state].tone}
                          size="sm"
                          title={STATE_INFO[ban.state].hint}
                        >
                          {STATE_INFO[ban.state].label}
                        </Badge>
                      </Td>
                      <Td className="text-xs text-ink-3">
                        {ban.enforced_via ? VIA_LABEL[ban.enforced_via] : '—'}
                      </Td>
                      <Td className="text-xs text-ink-2">{ban.reason ?? '—'}</Td>
                      <Td className="text-xs text-ink-3">{formatDateOrDash(ban.issued_at)}</Td>
                      <Td className="text-xs text-ink-3">
                        {formatDateOrDash(ban.expires_at, 'навсегда')}
                      </Td>
                      <Td className="text-xs text-ink-3">
                        {formatDateOrDash(ban.last_join_refused_at)}
                      </Td>
                      {canAdopt ? (
                        <Td>
                          {ban.state === 'unmanaged' &&
                          ban.observation_event_id &&
                          ban.player_id ? (
                            <div className="flex gap-1.5">
                              <Button
                                size="sm"
                                variant="secondary"
                                onClick={() => setPending({ kind: 'adopt', ban })}
                              >
                                Принять в журнал
                              </Button>
                              {canRemove ? (
                                <Button
                                  size="sm"
                                  variant="destructive"
                                  onClick={() => setPending({ kind: 'remove', ban })}
                                >
                                  Принять и снять
                                </Button>
                              ) : null}
                            </div>
                          ) : null}
                        </Td>
                      ) : null}
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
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
          pending?.kind === 'remove'
            ? `Панель запишет бан игрока ${pending.ban.name} в журнал и сразу снимет его обычным разбаном: удалит строку из Bans.cfg сервера. На внешнем сервере файла нет, снять бан не получится, и бан останется в журнале. В игре бан перестанет действовать при следующем старте матча.`
            : `Панель запишет бан игрока ${pending?.ban.name ?? ''} в журнал по строке лога. Игре ничего не отправляется. С этого момента бан виден на карточке игрока, его можно снять в панели, и он попадает в список банов, который скачивают серверы (для токена без привязки к серверу — на все серверы).`
        }
        confirmLabel={pending?.kind === 'remove' ? 'Принять и снять' : 'Принять в журнал'}
        busy={busy}
        onConfirm={() => void confirmPending()}
      />
    </section>
  );
}
