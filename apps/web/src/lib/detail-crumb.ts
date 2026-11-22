'use client';

import { useEffect, useSyncExternalStore } from 'react';

/**
 * Имя открытой записи для крошки в шапке (клан, игрок…): маршрут знает только
 * «Сообщество / Кланы», а имя приходит со страницы после загрузки. Страница
 * ставит имя `useDetailCrumb`, шапка читает его `useDetailCrumbLabel`; при
 * уходе со страницы имя снимается.
 */
let current: { path: string; label: string } | null = null;
const listeners = new Set<() => void>();

function emit() {
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/**
 * Ставит имя записи для крошки `path` (адрес страницы, на которой она открыта).
 * `null` — имя ещё не загружено, крошки нет.
 */
export function useDetailCrumb(path: string, label: string | null | undefined): void {
  useEffect(() => {
    if (!label) return;
    const entry = { path, label };
    current = entry;
    emit();
    return () => {
      if (current === entry) {
        current = null;
        emit();
      }
    };
  }, [path, label]);
}

/** Имя записи для открытого `pathname` или `null`. */
export function useDetailCrumbLabel(pathname: string): string | null {
  const entry = useSyncExternalStore(
    subscribe,
    () => current,
    () => null,
  );
  return entry && entry.path === pathname ? entry.label : null;
}
