'use client';

import { useRef, useState } from 'react';
import { BroadcastComposer } from '@/components/BroadcastComposer';
import { WidgetSection } from '@/components/ui';
import { ChatPanel } from '../../ChatPanel';
import { ContainerLogPanel } from '../../ContainerLogPanel';
import { LivePlayers } from '../../live-players';
import { MapWidget, type MapWidgetHandle } from '../../map-widget';
import type { RosterTeamSummary } from '../roster-summary';
import type { ServerOverviewReady } from '../use-server-overview';
import { MatchBar } from './MatchBar';
import { OverviewRail } from './OverviewRail';

/** Пульт матча: состав слева, карта и чат в закреплённой колонке справа. */
export function OverviewDesktop({ model }: { model: ServerOverviewReady }) {
  const mapActions = useRef<MapWidgetHandle | null>(null);
  const [teams, setTeams] = useState<readonly RosterTeamSummary[]>([]);
  const broadcastFieldId = `server-broadcast-${model.id}`;
  const { server } = model;

  return (
    <div className="space-y-4">
      <MatchBar
        currentMap={model.currentMap}
        playerCount={model.rconStatus.player_count}
        maxPlayers={model.settings?.max_players}
        rconState={model.rconStatus.state}
        teams={teams}
        canChangeMap={model.canChangeMap}
        canBroadcast={model.canChat}
        onChangeMap={() => mapActions.current?.openChange()}
        broadcastFieldId={broadcastFieldId}
      />
      <div className="@container">
        <div className="grid items-start gap-4 @min-[60rem]:grid-cols-[minmax(0,1fr)_22rem]">
          <div className="min-w-0 space-y-4">
            <LivePlayers
              serverId={server.id}
              serverName={server.display_name}
              canChat={model.canChat}
              canSquadActions={model.canSquadActions}
              modPermissions={model.modPermissions}
              panelPermissions={model.panelPermissions}
              canViewCombat={model.canViewCombat}
              onTeamSummary={setTeams}
            />
            {model.external ? null : (
              <WidgetSection
                panelId={`server-${server.id}-logs`}
                title="Логи контейнера"
                defaultCollapsed
              >
                <ContainerLogPanel
                  serverId={model.id}
                  logsEnabled={model.logsEnabled}
                  containerLogsExist={model.containerLogsExist}
                  canDownloadLogs={model.canDownloadLogs}
                  serverStatus={server.status}
                  statusLabel={model.statusView.label}
                />
              </WidgetSection>
            )}
          </div>
          <aside className="min-w-0 @min-[60rem]:sticky @min-[60rem]:top-3 @min-[60rem]:max-h-[calc(100dvh-5rem)] @min-[60rem]:overflow-y-auto">
            <OverviewRail
              map={
                <MapWidget
                  serverId={server.id}
                  canChangeMap={model.canChangeMap}
                  actionsRef={mapActions}
                />
              }
              chat={
                model.canViewChat ? (
                  <ChatPanel
                    serverId={model.id}
                    canBan={model.canBan}
                    listClassName="max-h-[calc(100dvh-22rem)]"
                  />
                ) : null
              }
              broadcast={
                <BroadcastComposer
                  serverId={server.id}
                  serverName={server.display_name}
                  canChat={model.canChat}
                  fieldId={broadcastFieldId}
                />
              }
            />
          </aside>
        </div>
      </div>
    </div>
  );
}
