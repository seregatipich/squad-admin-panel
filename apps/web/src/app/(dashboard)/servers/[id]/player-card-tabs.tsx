'use client';
import type { ReactNode } from 'react';
import { useId } from 'react';
import {
  BookIcon,
  CalendarIcon,
  ChatIcon,
  CrosshairIcon,
  FlagIcon,
  SkullIcon,
  SwordsIcon,
} from '@/components/ui';
import { handleTablistKeyDown } from '@/components/ui/roving-tabs';
import type { PlayerMark } from '@/lib/marks';
import { MarksPanel } from './player-card-marks';
import { ChatPanel, CombatPanel, HistoryPanel, JoinsPanel } from './player-card-panels';

export type CardTab = 'marks' | 'chat' | 'frags' | 'deaths' | 'teamkills' | 'joins' | 'history';

const TABS: ReadonlyArray<{ id: CardTab; label: string; icon: typeof ChatIcon }> = [
  { id: 'marks', label: 'Метки', icon: FlagIcon },
  { id: 'chat', label: 'Чат', icon: ChatIcon },
  { id: 'frags', label: 'Фраги', icon: SwordsIcon },
  { id: 'deaths', label: 'Смерти', icon: SkullIcon },
  { id: 'teamkills', label: 'Тимкиллы', icon: CrosshairIcon },
  { id: 'joins', label: 'Заходы', icon: CalendarIcon },
  { id: 'history', label: 'История', icon: BookIcon },
];

/** Вкладки, которые API отдаёт только с флагом роли `combat_view`. */
const COMBAT_TABS: ReadonlySet<CardTab> = new Set<CardTab>(['frags', 'deaths', 'teamkills']);

/** Горизонтальная лента вкладок под общим блоком. */
export function PlayerTabs({
  playerId,
  tab,
  onTabChange,
  canViewEvents,
  canViewCombat,
  canFlags,
  marks,
  marksFailed,
  activeMarkCount,
  onMarksChanged,
  historyVersion,
}: {
  playerId: string;
  tab: CardTab;
  onTabChange: (tab: CardTab) => void;
  canViewEvents: boolean;
  canViewCombat: boolean;
  canFlags: boolean;
  marks: PlayerMark[];
  marksFailed: boolean;
  activeMarkCount: number;
  onMarksChanged: () => void;
  historyVersion: number;
}) {
  const tabsId = useId();
  const visibleTabs = TABS.filter((t) => {
    if (t.id === 'chat') return canViewEvents;
    if (COMBAT_TABS.has(t.id)) return canViewCombat;
    return true;
  });

  function renderPanel(id: CardTab): ReactNode {
    switch (id) {
      case 'marks':
        return (
          <MarksPanel
            playerId={playerId}
            marks={marks}
            failed={marksFailed}
            canEdit={canFlags}
            onChanged={onMarksChanged}
          />
        );
      case 'chat':
        return <ChatPanel playerId={playerId} />;
      case 'joins':
        return <JoinsPanel playerId={playerId} />;
      case 'history':
        return <HistoryPanel playerId={playerId} reloadToken={historyVersion} />;
      case 'frags':
      case 'deaths':
      case 'teamkills':
        return <CombatPanel playerId={playerId} kind={id} />;
    }
  }

  return (
    <div>
      <div
        role="tablist"
        aria-label="Разделы карточки игрока"
        onKeyDown={(event) =>
          handleTablistKeyDown(
            event,
            visibleTabs.map((t) => t.id),
            tab,
            onTabChange,
          )
        }
        className="-mx-1 flex gap-1 overflow-x-auto border-b border-line px-1"
      >
        {visibleTabs.map(({ id, label, icon: TabIcon }) => {
          const selected = tab === id;
          return (
            <button
              key={id}
              type="button"
              role="tab"
              id={`${tabsId}-tab-${id}`}
              aria-selected={selected}
              aria-controls={`${tabsId}-panel-${id}`}
              tabIndex={selected ? 0 : -1}
              onClick={() => onTabChange(id)}
              className={`-mb-px inline-flex shrink-0 items-center gap-1.5 border-b-2 px-3 py-2 text-xs font-medium transition ${
                selected
                  ? 'border-accent text-ink'
                  : 'border-transparent text-ink-3 hover:text-ink-2'
              }`}
            >
              <TabIcon className="size-3.5" />
              {label}
              {id === 'marks' && activeMarkCount > 0 ? (
                <span className="rounded-sm bg-warn/15 px-1 text-2xs text-warn-ink">
                  {activeMarkCount}
                </span>
              ) : null}
            </button>
          );
        })}
      </div>

      {/* Неактивные вкладки остаются смонтированными (hidden): переключение
          между «фрагами» и «тимкиллами» не должно перезапрашивать API. */}
      <div className="pt-3">
        {visibleTabs.map(({ id }) => (
          <div
            key={id}
            role="tabpanel"
            id={`${tabsId}-panel-${id}`}
            aria-labelledby={`${tabsId}-tab-${id}`}
            hidden={tab !== id}
          >
            {renderPanel(id)}
          </div>
        ))}
      </div>
    </div>
  );
}
