'use client';

import { useRef, useState } from 'react';
import { WidgetSection } from '@/components/ui';
import { broadcastFieldId, ChatPanel } from '../../ChatPanel';
import { ContainerLogPanel } from '../../ContainerLogPanel';
import { LivePlayers } from '../../live-players';
import { MapWidget, type MapWidgetHandle } from '../../map-widget';
import type { RosterTeamSummary } from '../roster-summary';
import type { ServerOverviewReady } from '../use-server-overview';
import { MatchBar } from './MatchBar';
import { OverviewRail } from './OverviewRail';

/** Пульт матча: состав прокручивается слева, чат занимает оставшуюся высоту справа. */
export function OverviewDesktop({ model }: { model: ServerOverviewReady }) {
  const mapActions = useRef<MapWidgetHandle | null>(null);
  const [teams, setTeams] = useState<readonly RosterTeamSummary[]>([]);
  const { server } = model;

  return (
    <div className="@container">
      <div className="flex flex-col gap-4 @min-[60rem]:h-[calc(100dvh-14rem)]">
        <MatchBar
          currentMap={model.currentMap}
          playerCount={model.rconStatus.player_count}
          maxPlayers={model.settings?.max_players}
          rconState={model.rconStatus.state}
          teams={teams}
          canChangeMap={model.canChangeMap}
          canBroadcast={model.canChat}
          onChangeMap={() => mapActions.current?.openChange()}
          onEndMatch={() => mapActions.current?.openEndMatch()}
          broadcastFieldId={broadcastFieldId(server.id)}
        />
        <div className="min-h-0 flex-1">
          <div className="grid items-start gap-4 @min-[60rem]:h-full @min-[60rem]:items-stretch @min-[60rem]:grid-cols-[minmax(0,1fr)_20rem] @min-[90rem]:grid-cols-[minmax(0,1fr)_24rem]">
            <div className="min-w-0 space-y-4 @min-[60rem]:min-h-0 @min-[60rem]:overflow-y-auto">
              <LivePlayers
                serverId={server.id}
                serverName={server.display_name}
                canChat={model.canChat}
                canSquadActions={model.canSquadActions}
                modPermissions={model.modPermissions}
                selfPlayerId={model.selfPlayerId}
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
            <aside className="flex min-h-0 min-w-0 flex-col @min-[60rem]:h-full">
              <OverviewRail>
                {model.canViewChat ? (
                  <ChatPanel
                    serverId={model.id}
                    serverName={server.display_name}
                    canBan={model.canBan}
                    canChat={model.canChat}
                    className="h-[32rem] @min-[60rem]:h-full"
                  />
                ) : null}
              </OverviewRail>
            </aside>
          </div>
          {model.canChangeMap ? (
            <MapWidget
              serverId={server.id}
              canChangeMap={model.canChangeMap}
              actionsRef={mapActions}
              showChrome={false}
            />
          ) : null}
        </div>
      </div>
    </div>
  );
}
