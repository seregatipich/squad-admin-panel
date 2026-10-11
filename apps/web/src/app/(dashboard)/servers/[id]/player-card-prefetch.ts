import { cachedApiGet } from '@/lib/read-cache';

/*
 * Прогрев чтений карточки игрока. Живёт отдельно от `PlayerActionCard`: ростер
 * вызывает прогрев по наведению сразу, а сама карточка (самый тяжёлый модуль
 * страницы сервера) подгружается лениво.
 */

export const PRESENCE_DEFAULT_RANGE = '30';
export const presenceDailyPath = (playerId: string, range: string) =>
  `/api/v1/players/${playerId}/presence/daily?range=${range}`;
/** Один путь для карточки и префетча — иначе прогретый ответ не попадёт в кэш. */
export const activeBansPath = (playerId: string) =>
  `/api/v1/players/${playerId}/moderation-actions?active_bans=true&limit=50`;

/** Пауза после последнего наведения, чтобы пролёт курсора по ростеру не стрелял запросами. */
const PREFETCH_DEBOUNCE_MS = 150;
/** Сколько не повторять префетч пути, который уже упал (нет права, сбой API). */
const PREFETCH_RETRY_AFTER_MS = 60_000;

const prefetchFailedAt = new Map<string, number>();
let prefetchTimer: ReturnType<typeof setTimeout> | null = null;

function prefetchSections(playerId: string, permissions: readonly string[]): void {
  const paths: string[] = [];
  if (permissions.includes('player:view')) {
    paths.push(
      `/api/v1/players/${playerId}/dossier`,
      `/api/v1/players/${playerId}`,
      `/api/v1/players/${playerId}/discord`,
      `/api/v1/players/${playerId}/primetime`,
      activeBansPath(playerId),
      `/api/v1/players/${playerId}/moderation-actions?limit=50`,
      `/api/v1/players/${playerId}/marks?include_cleared=true`,
      presenceDailyPath(playerId, PRESENCE_DEFAULT_RANGE),
      `/api/v1/players/${playerId}/presence`,
    );
  }
  if (permissions.includes('events:view')) {
    paths.push(`/api/v1/chat/messages?playerId=${playerId}&limit=50`);
  }
  // Боевые вкладки не прогреваем: это три запроса на каждое наведение, а
  // открываются они реже остальных; карточка грузит их сама при открытии.
  const now = Date.now();
  for (const path of paths) {
    const failedAt = prefetchFailedAt.get(path);
    if (failedAt !== undefined && now - failedAt < PREFETCH_RETRY_AFTER_MS) continue;
    // Префетч не ждёт ответа: ошибку покажет сама секция при открытии, а здесь
    // её лишь запоминаем, чтобы не бить в тот же путь на каждом наведении.
    cachedApiGet(path).catch(() => prefetchFailedAt.set(path, Date.now()));
  }
}

/**
 * Прогревает чтения карточки через общий кэш: ростер вызывает это по наведению
 * на имя игрока, и к моменту клика ответы уже лежат в `cachedApiGet` — карточка
 * открывается мгновенно вместо «пары секунд на спиннере».
 *
 * Запрашиваются только разделы, на которые у пользователя есть право
 * (`player:view` — досье, журнал, метки, активность; `events:view` — чат), иначе
 * каждое наведение давало бы десяток заведомых 403. Вызовы схлопываются
 * (debounce {@link PREFETCH_DEBOUNCE_MS} мс: прогревается игрок, на котором
 * курсор задержался), а упавший путь не повторяется
 * {@link PREFETCH_RETRY_AFTER_MS} мс.
 *
 * @param playerId Игрок, над именем которого навели курсор.
 * @param permissions Панельные права из `GET /api/v1/me`.
 */
export function prefetchPlayerCard(playerId: string, permissions: readonly string[]): void {
  if (prefetchTimer !== null) clearTimeout(prefetchTimer);
  prefetchTimer = setTimeout(() => {
    prefetchTimer = null;
    prefetchSections(playerId, permissions);
  }, PREFETCH_DEBOUNCE_MS);
}
