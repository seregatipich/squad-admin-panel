'use client';

import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { UnsavedChangesBar } from '@/components/templates';

/**
 * Одна система сохранения на странице настроек сервера (§1.5, ревью пакета 2 B1): каждая форма
 * сообщает, есть ли у неё несохранённые изменения, и отдаёт свои «сохранить» и «сбросить». Одна
 * липкая полоса внизу перечисляет изменённые разделы и сохраняет их по очереди теми же запросами,
 * что раньше отправляла кнопка каждой формы.
 */
export interface UnsavedEntry {
  /** Раздел в тексте полосы: «Подключение», «Игра». */
  label: string;
  dirty: boolean;
  busy: boolean;
  save: () => Promise<void> | void;
  reset: () => void;
}

interface Registry {
  register: (key: string, entry: UnsavedEntry | null) => void;
}

const RegistryContext = createContext<Registry | null>(null);

/**
 * Подключает форму к общей полосе. Возвращает `true`, если страница её показывает: тогда
 * собственная кнопка «Сохранить» формы не нужна. Вне страницы (отдельный рендер в тесте) форма
 * остаётся самостоятельной.
 */
export function useUnsavedSection(key: string, entry: UnsavedEntry | null): boolean {
  const registry = useContext(RegistryContext);
  useLayoutEffect(() => {
    registry?.register(key, entry);
  });
  useLayoutEffect(() => {
    if (!registry) return;
    return () => registry.register(key, null);
  }, [registry, key]);
  return registry !== null;
}

/** Подключает к полосе форму, которая сама рендерит провайдер (страница настроек). */
export function RegisterUnsaved({ entryKey, entry }: { entryKey: string; entry: UnsavedEntry }) {
  useUnsavedSection(entryKey, entry);
  return null;
}

export function UnsavedRegistry({
  readOnly,
  barClassName,
  children,
}: {
  readOnly: boolean;
  /** Ширина и отступ полосы: она идёт после всего ряда страницы, под колонкой контента. */
  barClassName?: string;
  children: ReactNode;
}) {
  const entries = useRef(new Map<string, UnsavedEntry>());
  // Снимок того, что видно в полосе: перерисовка — только когда он меняется.
  const [snapshot, setSnapshot] = useState<{ labels: string[]; busy: boolean }>({
    labels: [],
    busy: false,
  });
  const [saving, setSaving] = useState(false);

  const register = useCallback((key: string, entry: UnsavedEntry | null) => {
    if (entry) entries.current.set(key, entry);
    else entries.current.delete(key);
    const all = [...entries.current.values()];
    const labels = all.filter((item) => item.dirty).map((item) => item.label);
    const busy = all.some((item) => item.busy);
    setSnapshot((prev) =>
      prev.busy === busy && prev.labels.join('|') === labels.join('|') ? prev : { labels, busy },
    );
  }, []);
  const registry = useMemo(() => ({ register }), [register]);

  const dirtyEntries = () => [...entries.current.values()].filter((item) => item.dirty);

  return (
    <RegistryContext.Provider value={registry}>
      {children}
      <UnsavedChangesBar
        dirty={snapshot.labels.length > 0 && !readOnly}
        message={`Несохранённые изменения · ${snapshot.labels.join(', ')}`}
        className={barClassName}
        cancelLabel="Отменить"
        saveLabel="Сохранить"
        saving={saving || snapshot.busy}
        onCancel={() => {
          for (const item of dirtyEntries()) item.reset();
        }}
        onSave={() => {
          void (async () => {
            setSaving(true);
            try {
              // По очереди: каждая форма сама показывает свою ошибку и оставляет черновик.
              for (const item of dirtyEntries()) await item.save();
            } finally {
              setSaving(false);
            }
          })();
        }}
      />
    </RegistryContext.Provider>
  );
}
