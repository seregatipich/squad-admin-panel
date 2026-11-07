'use client';

import { type ReactNode, useCallback, useId, useSyncExternalStore } from 'react';
import { ChevronDownIcon, ChevronRightIcon } from './icons';

/** Prefix of the localStorage key: the open/closed state belongs to the operator's browser, not to the server. */
const STORAGE_PREFIX = 'sq-widget:';
const CHANGE_EVENT = 'sq-widget:change';

function storageKey(id: string): string {
  return `${STORAGE_PREFIX}${id}`;
}

function readCollapsed(id: string, fallback: boolean): boolean {
  try {
    const raw = localStorage.getItem(storageKey(id));
    if (raw === null) return fallback;
    return raw === '1';
  } catch {
    return false;
  }
}

function subscribe(onChange: () => void): () => void {
  window.addEventListener('storage', onChange);
  window.addEventListener(CHANGE_EVENT, onChange);
  return () => {
    window.removeEventListener('storage', onChange);
    window.removeEventListener(CHANGE_EVENT, onChange);
  };
}

/**
 * A section of a screen that folds into a one-line bar, for panels that are not needed all the
 * time (logs, connection details, chat). The state is kept in localStorage under `panelId`, so each
 * screen remembers its own set of open panels across reloads and tabs.
 *
 * The server snapshot is always «open»: the first render never hides content, and the stored
 * state is applied right after hydration through `useSyncExternalStore`, which React reconciles
 * without a hydration mismatch. Where localStorage is unavailable (private mode) the panel stays
 * open: folding needs somewhere to keep the state.
 *
 * @param panelId - Unique key of the panel on the page; the localStorage key is derived from it.
 * @param title - Label of the bar; a folded panel must stay identifiable.
 */
export function WidgetSection({
  panelId,
  title,
  children,
  defaultCollapsed = false,
}: {
  panelId: string;
  title: string;
  children: ReactNode;
  /** Когда у панели ещё нет сохранённого состояния. Серверный снимок всё равно «открыт». */
  defaultCollapsed?: boolean;
}) {
  const headingId = useId();
  const collapsed = useSyncExternalStore(
    subscribe,
    () => readCollapsed(panelId, defaultCollapsed),
    () => false,
  );
  const open = !collapsed;

  const toggle = useCallback(() => {
    try {
      localStorage.setItem(storageKey(panelId), open ? '1' : '0');
    } catch {
      return;
    }
    window.dispatchEvent(new Event(CHANGE_EVENT));
  }, [panelId, open]);

  return (
    <section aria-labelledby={headingId}>
      <button
        type="button"
        id={headingId}
        aria-expanded={open}
        onClick={toggle}
        className="flex w-full items-center gap-1.5 rounded-ctl px-2 py-1 text-xs font-medium text-ink-3 transition-colors hover:bg-raised/60 hover:text-ink-2"
      >
        {open ? <ChevronDownIcon className="size-3" /> : <ChevronRightIcon className="size-3" />}
        {title}
        <span className="sr-only">{open ? '. Свернуть' : '. Развернуть'}</span>
      </button>
      {open ? <div className="mt-1 min-w-0">{children}</div> : null}
    </section>
  );
}
