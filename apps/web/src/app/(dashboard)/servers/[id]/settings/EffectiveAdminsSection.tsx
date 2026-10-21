'use client';

import { RequestErrorBanner } from '@/components/RequestErrorBanner';
import {
  Badge,
  type BadgeTone,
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
}

const DELIVERY_INFO: Record<Delivery, { label: string; tone: BadgeTone }> = {
  remote_list: { label: 'Из списка панели', tone: 'good' },
  file: { label: 'Блок в Admins.cfg', tone: 'neutral' },
  none: { label: 'Не доставляются', tone: 'warn' },
};

const SKIP_TEXT: Record<SkipReason, string> = {
  no_permissions: 'у роли нет прав Squad',
  unsafe_role_name:
    'имя роли нельзя записать в Admins.cfg (двоеточие, запятая, слэш, управляющие символы)',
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

/**
 * Секция настроек сервера «Действующие админы» (issue #196, фаза 4): только чтение.
 *
 * Собирается из ролей, админов и клановых приоритетов панели (те же данные, что пишет config-sync
 * и отдаёт список для серверов) и времени запросов токена списка админов, привязанного к серверу;
 * Admins.cfg не читается. Поэтому записи, добавленные в файл вручную или другим инструментом,
 * здесь не видны. Переключатель «Не писать Admins.cfg» выключен по умолчанию: пока сервер не
 * замечен скачивающим список, панель продолжает писать блок в файл. Доступна пользователям с
 * `admin_group:view`.
 *
 * @param serverId Сервер, админы которого показаны.
 */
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

  return (
    // biome-ignore lint/correctness/useUniqueElementIds: fixed anchor target for deep links; rendered once per page
    <section id="effective-admins" aria-label="Действующие админы" className="space-y-3">
      <Card padding="none">
        <CardHeader
          title="Действующие админы"
          count={admins.length > 0 ? admins.length : undefined}
        />
        <CardBody>
          <p className="text-sm text-ink-2">
            Список собран из ролей и админов панели и времени запросов токена списка, привязанного к
            серверу, а не из чтения Admins.cfg. Записи, которые добавили в файл вручную или другой
            инструмент, и админы чужих списков здесь не видны.
          </p>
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
              <SkeletonTable rows={3} cols={6} label="Загрузка действующих админов" />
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
                  <p className="text-xs text-ink-3">{deliveryText(data)}</p>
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
                        ? 'Пока сервер не скачивает список, панель по-прежнему пишет блок в Admins.cfg.'
                        : 'Это внешний сервер, поэтому сейчас эти записи не доставляются никак.'
                    }
                  />
                ) : null}
                {data.delivery === 'remote_list' ? (
                  <InlineBanner
                    tone="info"
                    title="Админы идут только через список панели"
                    description="Переключатель «Не писать Admins.cfg» включают вручную, по умолчанию он выключен. Что делает игра с админами, если список не скачался, не проверено; для банов измерено: при старте матча с неудачной загрузкой список банов загружается пустым."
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
                  <Table ariaLabel="Действующие админы">
                    <TableHead>
                      <tr>
                        <Th>Игрок</Th>
                        <Th>Группа</Th>
                        <Th>Права</Th>
                        <Th>Комментарий</Th>
                        <Th>Источник</Th>
                        <Th>В списке</Th>
                      </tr>
                    </TableHead>
                    <TableBody>
                      {admins.map((admin) => (
                        <TableRow key={`${admin.player_id ?? admin.eos_id}-${admin.source}`}>
                          <Td>
                            <div className="text-sm text-ink">{admin.name ?? '—'}</div>
                            <div className="font-mono text-xs text-ink-3">
                              {[admin.steam_id64, admin.eos_id].filter(Boolean).join(' · ')}
                            </div>
                          </Td>
                          <Td className="text-xs text-ink-2">{admin.role}</Td>
                          <Td className="text-xs text-ink-3">
                            {admin.permissions.join(', ') || '—'}
                          </Td>
                          <Td className="text-xs text-ink-3">{admin.comment ?? '—'}</Td>
                          <Td className="text-xs text-ink-3">
                            {admin.source === 'clan_priority' ? 'Клан (приоритет)' : 'Роль'}
                          </Td>
                          <Td>
                            {admin.in_list ? (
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
                            )}
                            {admin.skip_reason ? (
                              <div className="mt-1 text-xs text-ink-3">
                                {SKIP_TEXT[admin.skip_reason]}
                              </div>
                            ) : null}
                          </Td>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                )}
              </>
            ) : null}
          </div>
        )}
      </Card>
    </section>
  );
}
