'use client';

import type { RefObject } from 'react';
import { FactionFlag } from '@/components/FactionFlag';
import { Button, StatusDot, type StatusState } from '@/components/ui';
import type { RosterTeamSummary } from '../roster-summary';
import type { RconStatus } from '../use-server-overview';

const RCON_VIEW: Record<RconStatus['state'], { state: StatusState; label: string }> = {
  connected: { state: 'good', label: 'в эфире' },
  connecting: { state: 'warn', label: 'подключение' },
  paused: { state: 'warn', label: 'пауза' },
  disconnected: { state: 'idle', label: 'нет связи' },
  not_polled: { state: 'idle', label: 'нет связи' },
};

/**
 * Полоса матча над составом: карта, заполненность, баланс команд и вход
 * в смену карты и объявление. Имя сервера здесь не повторяется — оно в `<h1>`.
 */
export function MatchBar({
  currentMap,
  playerCount,
  maxPlayers,
  rconState,
  teams,
  canChangeMap,
  canBroadcast,
  onChangeMap,
  onEndMatch,
  broadcastFieldId,
}: {
  currentMap: string | null;
  playerCount: number | undefined;
  maxPlayers: number | undefined;
  rconState: RconStatus['state'];
  teams: readonly RosterTeamSummary[];
  canChangeMap: boolean;
  canBroadcast: boolean;
  onChangeMap: () => void;
  /** «Завершить матч…» — то же действие и то же право `changemap`, что на телефоне (ревью П6 W6). */
  onEndMatch?: () => void;
  broadcastFieldId: string;
}) {
  const rcon = RCON_VIEW[rconState];
  const sides = teams.filter((team) => team.teamId != null);
  const fill =
    typeof playerCount === 'number' && typeof maxPlayers === 'number' && maxPlayers > 0
      ? Math.min(100, Math.round((playerCount / maxPlayers) * 100))
      : null;

  return (
    <section
      aria-label="Состояние матча"
      className="rounded-card border border-line bg-surface px-4 py-3"
    >
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <StatusDot state={rcon.state} label={rcon.label} pulse={rconState === 'connected'} />
        {currentMap ? (
          <span className="truncate font-mono text-sm text-ink">{currentMap}</span>
        ) : null}
        {typeof playerCount === 'number' ? (
          <span className="text-sm tabular-nums text-ink-2">
            {playerCount}
            {typeof maxPlayers === 'number' ? `/${maxPlayers}` : ''} игроков
          </span>
        ) : null}
        {fill !== null ? (
          <span
            className="h-1.5 w-24 overflow-hidden rounded-full bg-raised"
            title={`Заполненность ${fill}%`}
          >
            <span className="block h-full bg-accent" style={{ width: `${fill}%` }} />
          </span>
        ) : null}
        {sides.length > 0 ? (
          <span className="flex items-center gap-2 text-sm tabular-nums text-ink">
            {sides.map((team, index) => (
              <span key={team.teamId} className="inline-flex items-center gap-1.5">
                {index > 0 ? <span className="text-ink-3">:</span> : null}
                {team.faction ? (
                  <FactionFlag faction={team.faction} className="h-3 w-5 shrink-0" />
                ) : null}
                <span>{team.players}</span>
              </span>
            ))}
          </span>
        ) : null}
        <div className="ml-auto flex flex-wrap gap-2">
          {canChangeMap ? (
            <Button size="sm" onClick={onChangeMap}>
              Сменить карту
            </Button>
          ) : null}
          {canChangeMap && onEndMatch ? (
            // Разрушительное: красный текст в outline, заливка — только в подтверждении (§2.B, 4a.3).
            <Button size="sm" variant="destructive" onClick={onEndMatch}>
              Завершить матч…
            </Button>
          ) : null}
          {canBroadcast ? (
            <Button size="sm" onClick={() => document.getElementById(broadcastFieldId)?.focus()}>
              Объявление
            </Button>
          ) : null}
        </div>
      </div>
    </section>
  );
}

export type MapActionsHandle = { openChange: () => void };

export function bindMapActions(
  ref: RefObject<MapActionsHandle | null>,
  openChange: () => void,
): void {
  ref.current = { openChange };
}
