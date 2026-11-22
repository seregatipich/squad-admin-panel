/**
 * Короткие подтверждения действия («Скопировано») — без библиотеки уведомлений.
 *
 * Модульное хранилище: показать сообщение можно из любого компонента вызовом {@link flashToast},
 * а выводит их один {@link FlashToasts} внутри общей области уведомлений. Каждое сообщение
 * исчезает само; одинаковое подряд не размножается, а продлевается.
 */
export type FlashToast = { id: number; message: string };

const LIFETIME_MS = 2000;

let toasts: readonly FlashToast[] = [];
let nextId = 1;
const listeners = new Set<() => void>();
const timers = new Map<number, ReturnType<typeof setTimeout>>();

function emit(next: readonly FlashToast[]) {
  toasts = next;
  for (const listener of listeners) listener();
}

function dismiss(id: number) {
  timers.delete(id);
  emit(toasts.filter((toast) => toast.id !== id));
}

/** Показывает короткое подтверждение на ~2 секунды. */
export function flashToast(message: string): void {
  const same = toasts.find((toast) => toast.message === message);
  if (same) {
    clearTimeout(timers.get(same.id));
    timers.set(
      same.id,
      setTimeout(() => dismiss(same.id), LIFETIME_MS),
    );
    return;
  }
  const id = nextId++;
  emit([...toasts, { id, message }].slice(-3));
  timers.set(
    id,
    setTimeout(() => dismiss(id), LIFETIME_MS),
  );
}

export function subscribeFlashToasts(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getFlashToasts(): readonly FlashToast[] {
  return toasts;
}

const EMPTY: readonly FlashToast[] = [];
export function getServerFlashToasts(): readonly FlashToast[] {
  return EMPTY;
}
