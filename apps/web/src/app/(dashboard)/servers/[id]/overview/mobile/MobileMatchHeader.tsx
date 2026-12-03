'use client';

import { useState } from 'react';
import { FactionFlag } from '@/components/FactionFlag';
import { StatusDot } from '@/components/ui';
import type { RosterTeamSummary } from '../roster-summary';
import type { RconStatus } from '../use-server-overview';

/** Компактная сводка матча под шапкой оболочки. Имя сервера сюда не дублируется. */
export function MobileMatchHeader({
  currentMap,
  playerCount,
  maxPlayers,
  rconState,
  teams,
}: {
  currentMap: string | null;
  playerCount: number | undefined;
  maxPlayers: number | undefined;
  rconState: RconStatus['state'];
  teams: readonly RosterTeamSummary[];
}) {
  const [open, setOpen] = useState(false);
  const sides = teams.filter((team) => team.teamId != null);
  const live = rconState === 'connected';

  return (
    <section aria-label="Состояние матча" className="rounded-ctl border border-line bg-surface">
      <button
        type="button"
        className="flex w-full items-center gap-2 px-3 py-2 text-left"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        <StatusDot
          state={live ? 'good' : 'idle'}
          label={live ? 'в эфире' : 'нет связи'}
          pulse={live}
          size="sm"
        />
        <span className="min-w-0 flex-1 truncate font-mono text-sm text-ink">
          {currentMap ?? 'Карта неизвестна'}
        </span>
        {typeof playerCount === 'number' ? (
          <span className="shrink-0 text-sm tabular-nums text-ink-2">
            {playerCount}
            {typeof maxPlayers === 'number' ? `/${maxPlayers}` : ''}
          </span>
        ) : null}
      </button>
      {open && sides.length > 0 ? (
        <div className="flex flex-wrap gap-3 border-t border-line px-3 py-2 text-sm">
          {sides.map((team) => (
            <span key={team.teamId} className="inline-flex items-center gap-1.5">
              {team.faction ? <FactionFlag faction={team.faction} className="h-3 w-5" /> : null}
              <span className="text-ink-2">{team.title}</span>
              <span className="tabular-nums text-ink">{team.players}</span>
            </span>
          ))}
        </div>
      ) : null}
    </section>
  );
}
