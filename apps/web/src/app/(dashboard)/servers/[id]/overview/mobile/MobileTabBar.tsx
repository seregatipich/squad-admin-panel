'use client';

import { t } from '@/i18n/translate';
import type { OverviewTab } from './overview-tabs';

/** Те же подписи, что у крошки шапки и кнопки «Раздел: Обзор · …» (`nav.server.tab.*`). */
const TABS: ReadonlyArray<{ id: OverviewTab; label: string }> = [
  { id: 'players', label: t('nav.server.tab.players') },
  { id: 'chat', label: t('nav.server.tab.chat') },
  { id: 'map', label: t('nav.server.tab.map') },
  { id: 'logs', label: t('nav.server.tab.logs') },
];

/** Нижняя панель вкладок обзора. «Логи» есть только у своего сервера с правом на журнал. */
export function MobileTabBar({
  tab,
  onChange,
  playerCount,
  unread,
  showChat,
  showLogs,
}: {
  tab: OverviewTab;
  onChange: (tab: OverviewTab) => void;
  playerCount: number | undefined;
  unread: number;
  showChat: boolean;
  showLogs: boolean;
}) {
  const items = TABS.filter(
    (item) => (item.id !== 'logs' || showLogs) && (item.id !== 'chat' || showChat),
  );
  return (
    <nav
      aria-label="Разделы обзора"
      className="fixed inset-x-0 bottom-0 z-30 border-t border-line bg-surface pb-[env(safe-area-inset-bottom)]"
    >
      <ul
        className="grid"
        style={{ gridTemplateColumns: `repeat(${items.length}, minmax(0, 1fr))` }}
      >
        {items.map((item) => {
          const selected = tab === item.id;
          const badge =
            item.id === 'players' && typeof playerCount === 'number'
              ? playerCount
              : item.id === 'chat' && unread > 0
                ? unread
                : null;
          return (
            <li key={item.id}>
              <button
                type="button"
                aria-current={selected ? 'page' : undefined}
                onClick={() => onChange(item.id)}
                className={`flex h-12 w-full flex-col items-center justify-center text-xs ${
                  selected ? 'font-medium text-accent' : 'text-ink-3'
                }`}
              >
                <span>{item.label}</span>
                {badge !== null ? <span className="tabular-nums text-2xs">{badge}</span> : null}
              </button>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
