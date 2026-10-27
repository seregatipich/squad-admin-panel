'use client';

import type { LogSourceSummary } from '@squad/shared-types';
import { useId, useMemo, useState } from 'react';
import {
  Button,
  Card,
  CardBody,
  CardHeader,
  InlineBanner,
  SegmentedControl,
  Select,
  SkeletonTable,
} from '@/components/ui';
import { describeHttpError } from '@/lib/api';
import { useCachedResource } from '@/lib/use-polled-resource';
import { useSectionResource } from '@/lib/use-section-resource';
import { DossierKitsTab } from './DossierKitsTab';
import { DossierSkillTab } from './DossierSkillTab';
import { DossierVehiclesTab } from './DossierVehiclesTab';
import { DossierWeaponsTab } from './DossierWeaponsTab';
import {
  buildDossierQuery,
  type DossierResponse,
  type DossierTab,
  fillTrendMonths,
  LIFETIME_ONLY_NOTE,
} from './dossier';
import { scopeLogSources, toLogSourceServers } from './LogSourceNotice';

interface ServerOption {
  id: string;
  display_name: string;
  log_source?: LogSourceSummary | null;
}

const TABS: readonly { key: DossierTab; label: string }[] = [
  { key: 'skill', label: 'Скилл' },
  { key: 'weapons', label: 'Оружие' },
  { key: 'vehicles', label: 'Техника' },
  { key: 'kits', label: 'Киты' },
];

/**
 * «Досье» block, shared by the player card and the operator's own «Аккаунт» page.
 *
 * Issues one `GET /api/v1/players/:playerId/dossier` per (server, period) selection and renders all four tabs from that payload, so
 * switching tabs never refetches. Somebody else's dossier is gated on `combat:view`, which `GET /api/v1/me` does not report, so the
 * block self-hides on 401/403. The server selector drives the request, appears only on tabs whose aggregates have a server dimension,
 * and only where the consumer asks for it (`serverFilter`).
 *
 * @param playerId UUID of the player whose numbers to show.
 * @param title Заголовок карточки; на своей странице это не «досье».
 * @param serverFilter Показывать ли выбор сервера. Своя игровая статистика
 *   считается по всем серверам сразу, и выбор там — лишний орган управления.
 */
export function DossierSection({
  playerId,
  title = 'Досье',
  serverFilter = true,
}: {
  playerId: string;
  title?: string;
  serverFilter?: boolean;
}) {
  const [serverId, setServerId] = useState<string>('all');
  const [monthsBack, setMonthsBack] = useState<number | null>(null);
  const [tab, setTab] = useState<DossierTab>('skill');
  const serverSelectId = useId();

  // One request per (server, period) selection; «Повторить» refetches it.
  const query = buildDossierQuery({ serverId, monthsBack, now: new Date() });
  const { data, hidden, error, refresh } = useSectionResource<DossierResponse>(
    `/api/v1/players/${playerId}/dossier${query}`,
  );
  const servers = useCachedResource<{ items?: ServerOption[] }>(
    serverFilter ? '/api/v1/servers' : null,
  ).data?.items;
  const logSourceServers = useMemo(
    () => scopeLogSources(toLogSourceServers(servers), serverId === 'all' ? [] : [serverId]),
    [servers, serverId],
  );

  if (hidden) return null;

  const lifetimeOnly = tab === 'weapons' || tab === 'vehicles';

  return (
    <Card as="section" padding="none">
      <CardHeader
        title={title}
        actions={
          !serverFilter ? null : lifetimeOnly ? (
            <span className="text-xs text-ink-3">{LIFETIME_ONLY_NOTE}</span>
          ) : servers && servers.length > 0 ? (
            <span className="flex items-center gap-2">
              <label className="text-xs text-ink-3" htmlFor={serverSelectId}>
                Сервер
              </label>
              <Select
                id={serverSelectId}
                size="sm"
                value={serverId}
                onChange={(e) => setServerId(e.target.value)}
              >
                <option value="all">Все серверы</option>
                {servers.map((server) => (
                  <option key={server.id} value={server.id}>
                    {server.display_name}
                  </option>
                ))}
              </Select>
            </span>
          ) : null
        }
      />

      <CardBody className="space-y-4">
        <SegmentedControl
          ariaLabel="Раздел досье"
          value={tab}
          onChange={(next) => setTab(next as DossierTab)}
          items={TABS.map((entry) => ({ value: entry.key, label: entry.label }))}
        />

        {error ? (
          <InlineBanner
            tone="crit"
            title="Не удалось загрузить досье"
            description={describeHttpError(error)}
            action={
              <Button size="sm" onClick={() => void refresh()}>
                Повторить
              </Button>
            }
          />
        ) : !data ? (
          <SkeletonTable rows={5} cols={4} label="Загрузка досье" />
        ) : tab === 'skill' ? (
          <DossierSkillTab
            skill={data.skill}
            trend={fillTrendMonths(data.kd_trend, monthsBack, new Date())}
            monthsBack={monthsBack}
            onMonthsBackChange={setMonthsBack}
          />
        ) : tab === 'weapons' ? (
          <DossierWeaponsTab
            weapons={data.weapons}
            weaponsTotal={data.weapons_total}
            logSourceServers={logSourceServers}
            logSourceShared={serverId === 'all'}
          />
        ) : tab === 'vehicles' ? (
          <DossierVehiclesTab
            vehicles={data.vehicles}
            vehicleKills={data.vehicle_kills}
            logSourceServers={logSourceServers}
            logSourceShared={serverId === 'all'}
          />
        ) : (
          <DossierKitsTab kits={data.kits} logSourceServers={logSourceServers} />
        )}
      </CardBody>
    </Card>
  );
}
