'use client';

import { useId, useMemo, useState } from 'react';
import {
  Button,
  PageContainer,
  PageHeader,
  SegmentedControl,
  Select,
  Toolbar,
} from '@/components/ui';
import { listServerRefs } from '@/lib/data/servers';
import { useHolds } from '@/lib/me-context';
import { usePolledResource } from '@/lib/use-polled-resource';
import { MembersSection } from './MembersSection';
import { RequestsSection, type StateFilter } from './RequestsSection';

type Tab = 'requests' | 'members';

const TABS = [
  { value: 'requests', label: 'Заявки' },
  { value: 'members', label: 'Участники' },
];

const STATE_OPTIONS: ReadonlyArray<{ value: StateFilter; label: string }> = [
  { value: 'pending', label: 'Ждут решения' },
  { value: 'approved', label: 'Одобренные' },
  { value: 'rejected', label: 'Отклонённые' },
  { value: '', label: 'Все заявки' },
];

/**
 * `/settings/whitelist` (`whitelist:manage`) — players' requests (`GET /whitelist`, approve,
 * reject) and the current holders of the whitelist role (`/whitelist/members`). The role itself is
 * `WHITELIST_ROLE` in the backend config, so the page has no role setting; garnison-backend has no
 * import or export.
 */
export default function WhitelistSettingsPage() {
  const canManageHeld = useHolds('whitelist:manage');
  const [rejected, setRejected] = useState(false);
  const canManage = canManageHeld && !rejected;
  const [tab, setTab] = useState<Tab>('requests');
  const [state, setState] = useState<StateFilter>('pending');
  const [serverId, setServerId] = useState('');
  const [addOpen, setAddOpen] = useState(false);
  const stateSelectId = useId();
  const serverSelectId = useId();

  const servers = usePolledResource('whitelist:servers', () => listServerRefs());
  const serverList = servers.data ?? [];
  const serverNames = useMemo(
    () => new Map((servers.data ?? []).map((server) => [server.id, server.name])),
    [servers.data],
  );

  return (
    <PageContainer width="wide">
      <PageHeader
        title="Whitelist"
        subtitle="Заявки игроков и список тех, у кого есть whitelist. Заявку игрок подаёт сам на странице /public/whitelist после входа через Steam."
        actions={
          canManage && tab === 'members' ? (
            <Button variant="primary" onClick={() => setAddOpen(true)}>
              Добавить игрока
            </Button>
          ) : undefined
        }
      />
      <Toolbar
        filters={
          <>
            <SegmentedControl
              items={TABS}
              value={tab}
              onChange={(value) => setTab(value as Tab)}
              ariaLabel="Раздел whitelist"
            />
            {tab === 'requests' ? (
              <>
                <label htmlFor={stateSelectId} className="sr-only">
                  Статус заявки
                </label>
                <Select
                  id={stateSelectId}
                  value={state}
                  onChange={(event) => setState(event.target.value as StateFilter)}
                >
                  {STATE_OPTIONS.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </Select>
              </>
            ) : null}
            <label htmlFor={serverSelectId} className="sr-only">
              Сервер
            </label>
            <Select
              id={serverSelectId}
              value={serverId}
              onChange={(event) => setServerId(event.target.value)}
            >
              <option value="">Все серверы</option>
              {serverList.map((server) => (
                <option key={server.id} value={server.id}>
                  Только {server.name}
                </option>
              ))}
            </Select>
          </>
        }
      />
      {tab === 'requests' ? (
        <RequestsSection
          state={state}
          onStateChange={(next) => {
            setState(next);
            setServerId('');
          }}
          serverId={serverId}
          serverNames={serverNames}
          canManage={canManage}
          onRejected={() => setRejected(true)}
        />
      ) : (
        <MembersSection
          serverId={serverId}
          servers={serverList}
          serverNames={serverNames}
          canManage={canManage}
          addOpen={addOpen}
          onAddClose={() => setAddOpen(false)}
          onRejected={() => setRejected(true)}
        />
      )}
    </PageContainer>
  );
}
