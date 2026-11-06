/** До этого числа по умолчанию показываем плитки. */
export const TILE_LAYOUT_MAX = 4;

export type ServerCardsLayout = 'tiles' | 'list';

const STORAGE_KEY = 'sq-dashboard:server-cards-layout';
export const SERVER_CARDS_LAYOUT_CHANGE = 'sq-dashboard:server-cards-layout:change';

export function defaultServerCardsLayout(serverCount: number): ServerCardsLayout {
  return serverCount <= TILE_LAYOUT_MAX ? 'tiles' : 'list';
}

export function resolveServerCardsLayout(
  serverCount: number,
  preference: ServerCardsLayout | null,
): ServerCardsLayout {
  return preference ?? defaultServerCardsLayout(serverCount);
}

export function readServerCardsLayoutPreference(): ServerCardsLayout | null {
  try {
    const value = localStorage.getItem(STORAGE_KEY);
    if (value === 'tiles' || value === 'list') return value;
    return null;
  } catch {
    return null;
  }
}

export function writeServerCardsLayoutPreference(layout: ServerCardsLayout): void {
  try {
    localStorage.setItem(STORAGE_KEY, layout);
  } catch {
    return;
  }
  window.dispatchEvent(new Event(SERVER_CARDS_LAYOUT_CHANGE));
}

export function subscribeServerCardsLayoutPreference(onChange: () => void): () => void {
  window.addEventListener('storage', onChange);
  window.addEventListener(SERVER_CARDS_LAYOUT_CHANGE, onChange);
  return () => {
    window.removeEventListener('storage', onChange);
    window.removeEventListener(SERVER_CARDS_LAYOUT_CHANGE, onChange);
  };
}
