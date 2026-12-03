'use client';

import { useState } from 'react';
import { ContainerLogPanel } from '../../ContainerLogPanel';
import { LivePlayers } from '../../live-players';
import type { RosterTeamSummary } from '../roster-summary';
import type { ServerOverviewReady } from '../use-server-overview';
import { MobileChatTab } from './MobileChatTab';
import { MobileMapTab } from './MobileMapTab';
import { MobileMatchHeader } from './MobileMatchHeader';
import { MobileTabBar } from './MobileTabBar';
import { useOverviewTab } from './overview-tabs';

/** Телефонный обзор: шапка матча и нижние вкладки. Монтируется только одно дерево страницы. */
export function OverviewMobile({ model }: { model: ServerOverviewReady }) {
  const showLogs = !model.external && model.canDownloadLogs;
  const [tab, setTab] = useOverviewTab(
    { chat: model.canViewChat, logs: showLogs },
    { logs: model.external },
  );
  const [teams, setTeams] = useState<readonly RosterTeamSummary[]>([]);
  const [unread, setUnread] = useState(0);
  const { server } = model;

  function openTab(next: typeof tab) {
    if (next === 'chat') setUnread(0);
    setTab(next);
  }

  return (
    // Низ страницы = высота нижней панели вкладок (h-12 + 1px рамки) + safe area: форма объявления
    // и счётчик «0/300» не уходят под панель.
    <div className="space-y-3 pb-[calc(3rem+1px+env(safe-area-inset-bottom))]">
      <MobileMatchHeader
        currentMap={model.currentMap}
        playerCount={model.rconStatus.player_count}
        maxPlayers={model.settings?.max_players}
        rconState={model.rconStatus.state}
        teams={teams}
      />
      {tab === 'players' ? (
        <LivePlayers
          serverId={server.id}
          serverName={server.display_name}
          canChat={model.canChat}
          canSquadActions={model.canSquadActions}
          modPermissions={model.modPermissions}
          selfPlayerId={model.selfPlayerId}
          panelPermissions={model.panelPermissions}
          canViewCombat={model.canViewCombat}
          layout="lines"
          onTeamSummary={setTeams}
        />
      ) : null}
      {model.canViewChat ? (
        <div hidden={tab !== 'chat'}>
          <MobileChatTab
            serverId={model.id}
            serverName={server.display_name}
            canBan={model.canBan}
            canChat={model.canChat}
            onLiveMessage={() => {
              if (tab !== 'chat') setUnread((count) => count + 1);
            }}
          />
        </div>
      ) : null}
      {tab === 'map' ? (
        <MobileMapTab serverId={server.id} canChangeMap={model.canChangeMap} />
      ) : null}
      {tab === 'logs' && showLogs ? (
        <ContainerLogPanel
          serverId={model.id}
          logsEnabled={model.logsEnabled}
          containerLogsExist={model.containerLogsExist}
          canDownloadLogs={model.canDownloadLogs}
          serverStatus={server.status}
          statusLabel={model.statusView.label}
        />
      ) : null}
      <MobileTabBar
        tab={tab}
        onChange={openTab}
        playerCount={model.rconStatus.player_count}
        unread={unread}
        showChat={model.canViewChat}
        showLogs={showLogs}
      />
    </div>
  );
}
