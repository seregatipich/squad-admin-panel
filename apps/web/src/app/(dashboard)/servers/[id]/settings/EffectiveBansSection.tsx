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

type BanState = 'enforced' | 'ledger_only' | 'unmanaged';

/** Один бан из `GET /api/v1/servers/:id/bans/effective`. */
export interface EffectiveBanRow {
  state: BanState;
  provenance: 'panel' | 'unmanaged';
  enforced_via: 'bans_cfg' | 'remote_list' | null;
  moderation_action_id: string | null;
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

interface EffectiveBansResponse {
  server_id: string;
  generated_at: string;
  observation_days: number;
  log_observation: 'container' | 'ssh' | 'none';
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
  unmanaged: {
    label: 'Не из панели',
    tone: 'neutral',
    hint: 'Бан увиден в логе игры, но в журнале панели его нет: админ в игре или другой инструмент.',
  },
};

const VIA_LABEL = { bans_cfg: 'Bans.cfg', remote_list: 'Список панели' } as const;

function parseResponse(body: unknown): EffectiveBansResponse | null {
  if (typeof body !== 'object' || body === null) return null;
  const value = body as Partial<EffectiveBansResponse>;
  return Array.isArray(value.bans) ? (value as EffectiveBansResponse) : null;
}

/**
 * Секция настроек сервера «Действующие баны» (issue #196, фаза 3): только чтение.
 *
 * Собирается из журнала банов панели и строк лога игры (`ban.observed`, `ban.join_refused`);
 * файл Bans.cfg не читается. Поэтому бан, выданный в игре без источника логов, не виден, а
 * строку, удалённую из файла вручную, лог не покажет. Доступна пользователям с `player:view`.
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
            {data?.log_observation === 'none' ? (
              <InlineBanner
                tone="warn"
                title="У сервера нет источника логов"
                description="Баны, выданные в игре админами или другими инструментами, здесь не видны: панель узнаёт о них только из лога игры. Настройте источник логов в разделе выше."
              />
            ) : null}
            {resource.errorMessage ? (
              <RequestErrorBanner
                message={resource.errorMessage}
                onRetry={() => void resource.refresh()}
              />
            ) : null}
            {me === null || resource.loading ? (
              <SkeletonTable rows={3} cols={6} label="Загрузка действующих банов" />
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
                  </tr>
                </TableHead>
                <TableBody>
                  {bans.map((ban) => (
                    <TableRow key={ban.moderation_action_id ?? `${ban.eos_id}-${ban.issued_at}`}>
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
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            ) : null}
          </div>
        )}
      </Card>
    </section>
  );
}
