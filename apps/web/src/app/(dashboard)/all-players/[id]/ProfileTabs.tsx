'use client';

import {
  Children,
  isValidElement,
  type ReactElement,
  type ReactNode,
  useEffect,
  useId,
  useRef,
  useState,
} from 'react';
import { handleTablistKeyDown } from '@/components/ui/roving-tabs';

/** Цвет метки вкладки; классы перечислены целиком — Tailwind не видит склеенных имён. */
const TONE_DOT = {
  accent: 'bg-accent',
  good: 'bg-good',
  warn: 'bg-warn',
  crit: 'bg-crit',
  muted: 'bg-ink-3',
} as const;

type ProfileTabTone = keyof typeof TONE_DOT;

const ALL_TAB = 'all';

interface PanelProps {
  /** Стабильный идентификатор вкладки — он же в URL-хеше. */
  slug: string;
  label: string;
  tone?: ProfileTabTone;
  children?: ReactNode;
}

/**
 * Содержимое одной вкладки профиля. Сам по себе ничего не рисует — вкладки
 * собирают его `slug`/`label`, а тело показывают {@link ProfileTabs}.
 */
export function ProfileTabPanel(_props: PanelProps): ReactNode {
  return null;
}

function isPanel(node: ReactNode): node is ReactElement<PanelProps> {
  return isValidElement(node) && node.type === ProfileTabPanel;
}

/** Вкладки, которые надо считать открытыми после выбора `id`: «Все» открывает каждую. */
function visit(
  visited: ReadonlySet<string>,
  id: string,
  slugs: readonly string[],
): ReadonlySet<string> {
  const opened = id === ALL_TAB ? slugs : [id];
  if (opened.every((slug) => visited.has(slug))) return visited;
  return new Set([...visited, ...opened]);
}

/**
 * Вкладки профиля игрока вместо длинной ленты свёрнутых секций: нужную
 * находишь в ленте и переключаешься, либо выбираешь «Все» и видишь профиль
 * целиком. Панель монтируется при первом открытии вкладки (у «Всех» — сразу
 * все) и дальше остаётся смонтированной под атрибутом `hidden`, поэтому
 * повторное переключение мгновенное и формы не теряют ввод, а ни разу не
 * открытые вкладки не делают запросов. Выбор живёт в URL-хеше — на конкретную
 * вкладку можно дать ссылку.
 *
 * @param children {@link ProfileTabPanel}; пустые (`null`) пропускаются.
 */
export function ProfileTabs({ children }: { children: ReactNode }) {
  const panels = Children.toArray(children).filter(isPanel);
  const baseId = useId();
  const first = panels[0]?.props.slug ?? ALL_TAB;
  const [active, setActive] = useState<string>(first);
  const [visited, setVisited] = useState<ReadonlySet<string>>(() => new Set([first]));

  const slugs = useRef<string[]>([]);
  slugs.current = panels.map((panel) => panel.props.slug);
  const known = (id: string) => id === ALL_TAB || slugs.current.includes(id);

  // Хеш читается после монтирования: на сервере его нет, и иной стартовый
  // рендер дал бы расхождение гидратации.
  useEffect(() => {
    const fromHash = window.location.hash.replace(/^#/, '');
    if (fromHash && (fromHash === ALL_TAB || slugs.current.includes(fromHash))) {
      setActive(fromHash);
      setVisited((previous) => visit(previous, fromHash, slugs.current));
    }
  }, []);

  function select(id: string) {
    setActive(id);
    setVisited((previous) => visit(previous, id, slugs.current));
    window.history.replaceState(null, '', `#${id}`);
  }

  if (panels.length === 0) return null;
  const current = known(active) ? active : first;

  const tabs = [
    ...panels.map((panel) => ({
      id: panel.props.slug,
      label: panel.props.label,
      tone: panel.props.tone ?? 'accent',
    })),
    { id: ALL_TAB, label: 'Все', tone: 'muted' as ProfileTabTone },
  ];

  return (
    <div className="space-y-4">
      <div className="sticky top-0 z-20 -mx-4 border-b border-line bg-bg/95 px-4 backdrop-blur sm:mx-0 sm:rounded-card sm:border sm:bg-surface sm:px-1">
        <div
          role="tablist"
          aria-label="Разделы профиля"
          onKeyDown={(event) =>
            handleTablistKeyDown(
              event,
              tabs.map((tab) => tab.id),
              current,
              select,
            )
          }
          className="flex gap-1 overflow-x-auto py-1.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
        >
          {tabs.map((tab) => {
            const selected = tab.id === current;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                id={`${baseId}-tab-${tab.id}`}
                aria-selected={selected}
                aria-controls={`${baseId}-panel-${tab.id}`}
                tabIndex={selected ? 0 : -1}
                onClick={() => select(tab.id)}
                className={`inline-flex h-10 shrink-0 items-center gap-2 whitespace-nowrap rounded-ctl px-3.5 text-sm font-medium transition-colors ${
                  selected
                    ? 'bg-raised text-ink shadow-[inset_0_-2px_0_var(--color-accent)]'
                    : 'text-ink-3 hover:bg-raised/60 hover:text-ink'
                }`}
              >
                <span
                  aria-hidden="true"
                  className={`size-2 rounded-full ${TONE_DOT[tab.tone]} ${selected ? '' : 'opacity-60'}`}
                />
                {tab.label}
              </button>
            );
          })}
        </div>
      </div>

      {panels.map((panel) => {
        const visible = current === ALL_TAB || current === panel.props.slug;
        const mounted = visible || visited.has(panel.props.slug);
        return (
          <div
            key={panel.props.slug}
            role="tabpanel"
            id={`${baseId}-panel-${panel.props.slug}`}
            aria-labelledby={`${baseId}-tab-${panel.props.slug}`}
            hidden={!visible}
            className="space-y-6"
          >
            {mounted ? panel.props.children : null}
          </div>
        );
      })}
    </div>
  );
}
