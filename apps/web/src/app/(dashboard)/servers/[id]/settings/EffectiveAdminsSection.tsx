'use client';

import { useState } from 'react';
import { PlayerIdentityCell, PlayerIdLine } from '@/components/PlayerIdentityCell';
import { RequestErrorBanner } from '@/components/RequestErrorBanner';
import { ResponsiveList } from '@/components/templates';
import {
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
import { formatDateOrDash } from '@/lib/format';
import { hasPermission, useMe } from '@/lib/me-context';
import { useApiResource } from '@/lib/use-polled-resource';
import { HowItWorks, withCode } from './sections';

const POLL_MS = 60_000;

type Delivery = 'remote_list' | 'file' | 'none';
type SkipReason = 'no_permissions' | 'unsafe_role_name' | 'role_not_listed' | 'no_eos_id';

/** Группа из `GET /api/v1/servers/:id/admins/effective`. */
export interface EffectiveAdminGroupRow {
  name: string;
  permissions: string[];
  in_list: boolean;
  skip_reason: 'no_permissions' | 'unsafe_role_name' | null;
}

/** Запись админа из `GET /api/v1/servers/:id/admins/effective`. */
export interface EffectiveAdminRow {
  eos_id: string | null;
  steam_id64: string | null;
  player_id: string | null;
  name: string | null;
  role: string;
  permissions: string[];
  comment: string | null;
  source: 'role' | 'clan_priority';
  in_list: boolean;
  skip_reason: SkipReason | null;
}

/** Запись `Admin=` из Admins.cfg сервера панели вне блока панели (`unmanaged_admins`). */
export interface UnmanagedAdminRow {
  /** SteamID64 или EOS ID из строки файла. */
  id: string;
  id_kind: 'steam' | 'eos';
  steam_id64: string | null;
  eos_id: string | null;
  /** `null` — панель не знает игрока с таким ID. */
  player_id: string | null;
  name: string | null;
  group: string;
  permissions: string[];
  comment: string | null;
}

/** Строка `Group=` из Admins.cfg сервера панели вне блока панели (`unmanaged_groups`). */
export interface UnmanagedGroupRow {
  name: string;
  permissions: string[];
  comment: string | null;
}

interface EffectiveAdminsResponse {
  server_id: string;
  generated_at: string;
  runtime: 'container' | 'external';
  delivery: Delivery;
  admins_via_remote_list: boolean;
  pull: { token_count: number; last_fetched_at: string | null; pulling: boolean };
  groups_count: number;
  admins_count: number;
  groups: EffectiveAdminGroupRow[];
  admins: EffectiveAdminRow[];
  /** `none` — внешний сервер: его Admins.cfg панель не читает. Нет поля у старого API. */
  file_observation?: 'container' | 'none';
  /** Чем кончилось чтение Admins.cfg; `null` — файл не читали (внешний сервер). */
  file_state?: 'read' | 'missing' | 'unreadable' | null;
  /** Не больше `UNMANAGED_ENTRIES_LIMIT` записей каждого вида; остальные только посчитаны. */
  unmanaged_groups?: UnmanagedGroupRow[];
  unmanaged_admins?: UnmanagedAdminRow[];
  /** Сколько всего строк `Group=` / `Admin=` вне блока панели в файле. Нет поля у старого API. */
  unmanaged_groups_total?: number;
  unmanaged_admins_total?: number;
  /** Список записей вне блока панели обрезан: в файле их больше, чем показано. */
  unmanaged_truncated?: boolean;
}

const DELIVERY_INFO: Record<Delivery, { label: string; tone: BadgeTone }> = {
  remote_list: { label: 'Из списка панели', tone: 'good' },
  file: { label: 'Блок в Admins.cfg', tone: 'neutral' },
  none: { label: 'Не доставляются', tone: 'warn' },
};

const SKIP_TEXT: Record<SkipReason, string> = {
  no_permissions: 'у роли нет прав Squad',
  unsafe_role_name:
    'имя роли нельзя записать в Admins.cfg (двоеточие, запятая, слэш, управляющие символы) или оно зарезервировано (ClanPriority)',
  role_not_listed: 'роль игрока не попадает в список',
  no_eos_id: 'у игрока нет EOS ID, а список строится по EOS',
};

function parseResponse(body: unknown): EffectiveAdminsResponse | null {
  if (typeof body !== 'object' || body === null) return null;
  const value = body as Partial<EffectiveAdminsResponse>;
  return Array.isArray(value.admins) && Array.isArray(value.groups) && value.pull
    ? (value as EffectiveAdminsResponse)
    : null;
}

/** Пояснение к способу доставки: что именно пишет панель и откуда игра берёт записи. */
function deliveryText(data: EffectiveAdminsResponse): string {
  const lastFetch = formatDateOrDash(data.pull.last_fetched_at, 'не запрашивался');
  if (data.delivery === 'remote_list') {
    return `Сервер скачивает список админов с панели (последний запрос: ${lastFetch}), config-sync не пишет Admins.cfg.`;
  }
  if (data.delivery === 'file') {
    const pulls = data.pull.pulling
      ? ` Сервер также скачивает список (последний запрос: ${lastFetch}); записи в обоих источниках одни и те же.`
      : '';
    return `Config-sync записывает в Admins.cfg управляемый блок панели.${pulls}`;
  }
  return 'Это внешний сервер: панель не может писать в его файлы, а он не скачивает список админов с панели. Записи ниже панель на этот сервер не доставляет.';
}

/** Пояснение к чтению Admins.cfg: что показано под таблицей записей вне блока панели. */
function OutsideBlockNotice({ data }: { data: EffectiveAdminsResponse }) {
  if (data.file_observation === 'none') {
    return (
      <p className="text-sm text-ink-2">
        {withCode(
          'Admins.cfg внешнего сервера панель не читает: записи вне блока панели неизвестны.',
        )}
      </p>
    );
  }
  if (data.file_state === 'unreadable') {
    return (
      <InlineBanner
        tone="warn"
        title={withCode('Не удалось прочитать Admins.cfg')}
        description="Записи вне блока панели неизвестны: панель не смогла получить файл у хоста. Повторите позже."
      />
    );
  }
  if (data.file_state === 'missing') {
    return <p className="text-sm text-ink-2">{withCode('Файла Admins.cfg у сервера ещё нет.')}</p>;
  }
  const listed = (data.unmanaged_groups?.length ?? 0) + (data.unmanaged_admins?.length ?? 0);
  if (listed > 0) return null;
  return (
    <p className="text-sm text-ink-2">{withCode('Вне блока панели в Admins.cfg записей нет.')}</p>
  );
}

/** Предупреждение, что файл длиннее показанного: сколько записей в нём и сколько показано. */
function TruncatedNotice({ data }: { data: EffectiveAdminsResponse }) {
  if (!data.unmanaged_truncated) return null;
  const admins = `Admin=: показано ${data.unmanaged_admins?.length ?? 0} из ${data.unmanaged_admins_total ?? '?'}`;
  const groups = `Group=: показано ${data.unmanaged_groups?.length ?? 0} из ${data.unmanaged_groups_total ?? '?'}`;
  return (
    <InlineBanner
      tone="warn"
      title={withCode('Показана только часть записей Admins.cfg')}
      description={`В файле вне блока панели записей больше, чем показывает список (первые по порядку в файле). ${admins}; ${groups}.`}
    />
  );
}

/**
 * Секция настроек сервера «Действующие админы» (issue #196, фаза 4): только чтение.
 *
 * Список панели собирается из ролей, админов и клановых приоритетов (те же данные, что пишет
 * config-sync и отдаёт список для серверов) и времени запросов токена списка админов, привязанного
 * к серверу. У сервера панели дополнительно читается Admins.cfg (через bridge, без записи), и
 * записи `Group=` / `Admin=` вне блока панели показаны отдельной таблицей «Не из панели»: их
 * добавили вручную или другой инструмент. У внешнего сервера файл не читается. Переключатель «Не
 * писать Admins.cfg» выключен по умолчанию: пока сервер не замечен скачивающим список, панель
 * продолжает писать блок в файл. Доступна пользователям с `admin_group:view`.
 *
 * @param serverId Сервер, админы которого показаны.
 */
/** Сколько админов видно до «Показать всех». */
const ADMINS_PREVIEW = 10;

export function EffectiveAdminsSection({ serverId }: { serverId: string }) {
  const { me } = useMe();
  const canView = hasPermission(me, 'admin_group:view');
  const resource = useApiResource<EffectiveAdminsResponse>(
    `/api/v1/servers/${serverId}/admins/effective`,
    { parse: parseResponse, intervalMs: POLL_MS, enabled: canView },
  );
  const data = resource.data;
  const admins = data?.admins ?? [];
  const excludedGroups = data?.groups.filter((group) => !group.in_list) ?? [];
  const unmanagedGroups = data?.unmanaged_groups ?? [];
  const unmanagedAdmins = data?.unmanaged_admins ?? [];
  // Длинный список — первые строки и «Показать всех»: страница настроек не тонет в таблице.
  const [showAllAdmins, setShowAllAdmins] = useState(false);
  const shownAdmins = showAllAdmins ? admins : admins.slice(0, ADMINS_PREVIEW);

  return (
    // biome-ignore lint/correctness/useUniqueElementIds: fixed anchor target for deep links; rendered once per page
    <section id="effective-admins" aria-label="Действующие админы" className="space-y-3">
      <Card padding="none">
        <CardHeader
          title="Действующие админы"
          count={admins.length > 0 ? admins.length : undefined}
        />
        <CardBody>
          <HowItWorks summary="Кого сервер получает админом из списка панели и чего нет в нём.">
            <p>
              {withCode(
                'Список панели собран из ролей и админов панели и времени запросов токена списка, привязанного к серверу, а не из чтения Admins.cfg. Записи Admins.cfg вне блока панели (добавлены вручную или другим инструментом) показаны отдельно ниже у серверов панели. Админы чужих списков и файл внешнего сервера здесь не видны.',
              )}
            </p>
          </HowItWorks>
        </CardBody>
        {me !== null && !canView ? (
          <EmptyState
            title="Нет доступа"
            description="Список действующих админов доступен пользователям с разрешением admin_group:view."
          />
        ) : (
          <div className="space-y-3 px-4 pb-4">
            {resource.errorMessage ? (
              <RequestErrorBanner
                message={resource.errorMessage}
                onRetry={() => void resource.refresh()}
              />
            ) : null}
            {me === null || resource.loading ? (
              <SkeletonTable rows={3} cols={5} label="Загрузка действующих админов" />
            ) : data ? (
              <>
                <div className="space-y-1">
                  <div className="flex items-center gap-2 text-sm text-ink">
                    <Badge tone={DELIVERY_INFO[data.delivery].tone} size="sm">
                      {DELIVERY_INFO[data.delivery].label}
                    </Badge>
                    <span>
                      В списке панели: {data.admins_count} админов в {data.groups_count} группах
                    </span>
                  </div>
                  <p className="text-xs text-ink-3">{withCode(deliveryText(data))}</p>
                  <p className="text-xs text-ink-3">
                    Это число строк Admin= в списке панели; после загрузки списка игра пишет в лог
                    «Loaded N Unique Admins», и N должно совпасть (игра может посчитать меньше, если
                    один EOS ID стоит в двух группах).
                  </p>
                </div>
                {data.admins_via_remote_list && !data.pull.pulling ? (
                  <InlineBanner
                    tone="warn"
                    title="Переключатель включён, но сервер не скачивает список"
                    description={
                      data.runtime === 'container'
                        ? withCode(
                            'Пока сервер не скачивает список, панель по-прежнему пишет блок в Admins.cfg.',
                          )
                        : 'Это внешний сервер, поэтому сейчас эти записи не доставляются никак.'
                    }
                  />
                ) : null}
                {data.delivery === 'remote_list' ? (
                  <InlineBanner
                    tone="info"
                    title="Админы идут только через список панели"
                    description={withCode(
                      'Переключатель «Не писать Admins.cfg» включают вручную, по умолчанию он выключен. Что делает игра с админами, если список не скачался, не проверено; для банов измерено: при старте матча с неудачной загрузкой список банов загружается пустым.',
                    )}
                  />
                ) : null}
                {excludedGroups.length > 0 ? (
                  <InlineBanner
                    tone="warn"
                    title="Часть ролей не попадает в список"
                    description={excludedGroups
                      .map(
                        (group) =>
                          `${group.name}: ${group.skip_reason ? SKIP_TEXT[group.skip_reason] : ''}`,
                      )
                      .join('; ')}
                  />
                ) : null}
                {admins.length === 0 ? (
                  <p className="text-sm text-ink-2">В панели нет админов с ролью.</p>
                ) : (
                  // На телефоне — карточки: права и «В списке» уходили за край (recheck NB2).
                  <ResponsiveList
                    label="Действующие админы"
                    items={shownAdmins}
                    getKey={adminKey}
                    renderCard={(admin) => (
                      <div className="space-y-1.5 px-3 py-2.5">
                        <div className="flex items-start justify-between gap-2">
                          <PlayerIdentityCell
                            name={admin.name ?? '—'}
                            playerId={admin.steam_id64 ?? admin.eos_id}
                          />
                          <InListBadge admin={admin} />
                        </div>
                        <p className="text-xs text-ink-2">
                          {admin.role}
                          <span className="text-ink-3">
                            {admin.source === 'clan_priority' ? ' · клан (приоритет)' : ' · роль'}
                          </span>
                        </p>
                        <p className="font-mono text-[11px] break-words text-ink-3">
                          {admin.permissions.join(', ') || '—'}
                        </p>
                        {admin.comment ? (
                          <p className="text-xs text-ink-3">{admin.comment}</p>
                        ) : null}
                        {admin.skip_reason ? (
                          <p className="text-xs text-ink-3">
                            {withCode(SKIP_TEXT[admin.skip_reason])}
                          </p>
                        ) : null}
                      </div>
                    )}
                    table={
                      <Table ariaLabel="Действующие админы">
                        <TableHead>
                          <tr>
                            {/* Источник — второй строкой под группой, EOS ID обрезан посередине:
                                таблица помещается в колонку настроек (ревью B4, W5). */}
                            <Th>Игрок</Th>
                            <Th>Группа</Th>
                            <Th>Права</Th>
                            <Th>Комментарий</Th>
                            <Th>В списке</Th>
                          </tr>
                        </TableHead>
                        <TableBody>
                          {shownAdmins.map((admin) => (
                            <TableRow key={adminKey(admin)}>
                              <Td>
                                <PlayerIdentityCell
                                  name={admin.name ?? '—'}
                                  playerId={admin.steam_id64 ?? admin.eos_id}
                                />
                                {admin.steam_id64 && admin.eos_id ? (
                                  <PlayerIdLine value={admin.eos_id} middle />
                                ) : null}
                              </Td>
                              <Td className="text-xs text-ink-2">
                                <div>{admin.role}</div>
                                <div className="text-ink-3">
                                  {admin.source === 'clan_priority' ? 'Клан (приоритет)' : 'Роль'}
                                </div>
                              </Td>
                              <Td className="text-xs text-ink-3">
                                {admin.permissions.join(', ') || '—'}
                              </Td>
                              <Td className="text-xs text-ink-3">{admin.comment ?? '—'}</Td>
                              <Td>
                                <InListBadge admin={admin} />
                                {admin.skip_reason ? (
                                  <div className="mt-1 text-xs text-ink-3">
                                    {withCode(SKIP_TEXT[admin.skip_reason])}
                                  </div>
                                ) : null}
                              </Td>
                            </TableRow>
                          ))}
                        </TableBody>
                      </Table>
                    }
                  />
                )}
                {admins.length > ADMINS_PREVIEW && !showAllAdmins ? (
                  <Button size="sm" variant="ghost" onClick={() => setShowAllAdmins(true)}>
                    {`Показать всех (${admins.length})`}
                  </Button>
                ) : null}
                {data.file_observation === undefined ? null : (
                  <div className="space-y-2 pt-2" data-testid="admins-outside-block">
                    <h3 className="text-sm font-medium text-ink">
                      {withCode('Записи Admins.cfg вне блока панели')}
                    </h3>
                    <OutsideBlockNotice data={data} />
                    <TruncatedNotice data={data} />
                    {unmanagedGroups.length > 0 ? (
                      <p className="text-xs text-ink-3">
                        Группы вне блока панели:{' '}
                        {unmanagedGroups
                          .map((group) => `${group.name} (${group.permissions.join(', ') || '—'})`)
                          .join('; ')}
                      </p>
                    ) : null}
                    {unmanagedAdmins.length > 0 ? (
                      <Table ariaLabel="Записи вне блока панели">
                        <TableHead>
                          <tr>
                            <Th>Игрок</Th>
                            <Th>Группа</Th>
                            <Th>Права</Th>
                            <Th>Комментарий</Th>
                            <Th>Источник</Th>
                          </tr>
                        </TableHead>
                        <TableBody>
                          {unmanagedAdmins.map((admin, index) => (
                            <TableRow key={`${admin.id}-${admin.group}-${index}`}>
                              <Td>
                                <PlayerIdentityCell
                                  name={admin.name ?? '—'}
                                  playerId={admin.steam_id64 ?? admin.eos_id ?? admin.id}
                                />
                                {admin.steam_id64 && admin.eos_id ? (
                                  <PlayerIdLine value={admin.eos_id} middle />
                                ) : null}
                                {admin.player_id ? null : (
                                  <div className="text-xs text-ink-3">игрок неизвестен панели</div>
                                )}
                              </Td>
                              <Td className="text-xs text-ink-2">{admin.group}</Td>
                              <Td className="text-xs text-ink-3">
                                {admin.permissions.join(', ') || '—'}
                              </Td>
                              <Td className="text-xs text-ink-3">{admin.comment ?? '—'}</Td>
                              <Td>
                                <Badge
                                  tone="neutral"
                                  size="sm"
                                  title="Запись в Admins.cfg вне блока панели: панель её не писала и не меняет."
                                >
                                  Не из панели
                                </Badge>
                              </Td>
                            </TableRow>
                          ))}
                        </TableBody>
                      </Table>
                    ) : null}
                  </div>
                )}
              </>
            ) : null}
          </div>
        )}
      </Card>
    </section>
  );
}

function adminKey(admin: EffectiveAdminRow): string {
  return `${admin.player_id ?? admin.eos_id}-${admin.source}`;
}

function InListBadge({ admin }: { admin: EffectiveAdminRow }) {
  return admin.in_list ? (
    <Badge tone="good" size="sm">
      Да
    </Badge>
  ) : (
    <Badge
      tone="warn"
      size="sm"
      title={admin.skip_reason ? SKIP_TEXT[admin.skip_reason] : undefined}
    >
      Нет
    </Badge>
  );
}
