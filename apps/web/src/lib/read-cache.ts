import { apiFetch } from './api';

/**
 * Короткий кэш GET-чтений на стороне браузера.
 *
 * Карточка игрока при каждом открытии запускает до десятка запросов, часть
 * из них — дубликаты (сама карточка и вкладка «История» тянут один и тот же
 * `/moderation-actions`). Кэш делает две вещи:
 *
 * 1. Дедуплицирует одновременные запросы к одному URL — один `fetch`
 *    обслуживает всех подписчиков.
 * 2. Повторное открытие карточки в течение 30 с (`CACHE_TTL_MS`) отдаёт готовый ответ
 *    мгновенно вместо повторного ожидания сети.
 *
 * Ошибки не кэшируются: упавший запрос удаляется из карты, следующий вызов
 * пошлёт новый. После мутаций (кик, бан, разбан, смена меток) вызывающая
 * сторона обязана сделать {@link invalidateReadCache} — и до запроса, и после
 * него (в `finally`): чтение, стартовавшее посреди мутации, иначе закэшировало
 * бы состояние «до» на весь TTL.
 */
const CACHE_TTL_MS = 30_000;

interface CacheEntry {
  /** Момент, после которого запись считается протухшей. */
  expiresAt: number;
  promise: Promise<unknown>;
}

const cache = new Map<string, CacheEntry>();

/**
 * `apiFetch` с дедупликацией и TTL: параллельные вызовы с тем же `path`
 * разделяют один запрос, повторные — получают ответ из памяти, пока не вышло
 * `ttlMs` (по умолчанию `CACHE_TTL_MS`).
 */
export function cachedApiGet<T>(path: string, ttlMs: number = CACHE_TTL_MS): Promise<T> {
  const now = Date.now();
  const hit = cache.get(path);
  if (hit && hit.expiresAt > now) return hit.promise as Promise<T>;

  const promise = apiFetch<T>(path);
  cache.set(path, { expiresAt: now + ttlMs, promise });
  // Неудачу не держим в кэше — иначе повторные попытки видели бы старый reject.
  promise.catch(() => {
    if (cache.get(path)?.promise === promise) cache.delete(path);
  });
  return promise;
}

/**
 * Забывает все закэшированные чтения. Кэш живёт в памяти модуля и переживает
 * смену пользователя в той же вкладке, поэтому выход из панели обязан вызвать
 * это, иначе следующий вошедший 30 с видел бы ответы, собранные под чужими
 * правами.
 */
export function clearReadCache(): void {
  cache.clear();
}

/**
 * Сбрасывает кэш: без `prefix` — целиком (после модерационного действия, когда
 * задело сразу несколько секций), с `prefix` — только URL, начинающиеся с него
 * (например, все чтения конкретного игрока). Чтение, которое ещё в полёте,
 * тоже сбрасывается: его ответ мог быть собран до действия, и следующий вызов
 * обязан пойти на сервер заново.
 */
export function invalidateReadCache(prefix?: string): void {
  if (!prefix) {
    clearReadCache();
    return;
  }
  for (const key of cache.keys()) {
    if (key.startsWith(prefix)) cache.delete(key);
  }
}
