'use client';

import type { ServerListResponse } from '@squad/shared-types';
import { useRouter } from 'next/navigation';
import {
  type KeyboardEvent,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { Modal, TextInput } from '@/components/ui';
import {
  filterPageResults,
  filterServerResults,
  isPaletteHotkey,
  PALETTE_OPEN_EVENT,
  type PaletteResult,
  type PlayerSearchResult,
  resultHref,
  resultLabel,
  type ServerResult,
  shouldSearchPlayers,
} from '@/lib/commandPalette';
import type { PlayerSummary } from '@/lib/data/dto';
import { listPlayers, playerLabel } from '@/lib/data/players';
import { NAV_ALL } from '@/lib/nav';
import { useApiResource } from '@/lib/use-polled-resource';

const NO_SERVERS: ServerResult[] = [];

const PLAYER_SEARCH_DEBOUNCE_MS = 250;

const PLAYER_SEARCH_LIMIT = 8;

function toSearchResult(player: PlayerSummary): PlayerSearchResult {
  return {
    id: String(player.id),
    steam_id64: player.steam_id,
    canonical_name: playerLabel(player),
    eos_id: player.eos_id,
    clan_name: null,
  };
}

interface Section {
  title: string;
  results: PaletteResult[];
}

/**
 * Global Ctrl+K / Cmd+K command palette: jump to a page (from {@link NAV_ALL}, with its hint as a second line, gated by `permissions`), a player (debounced search
 * from `PLAYER_SEARCH_MIN_LENGTH` characters) or a server (fetched once, filtered client-side).
 * The window is a {@link Modal} (native `<dialog>`): Tab stays inside, Escape/backdrop closes, focus returns to the opener.
 */
export function CommandPalette({ permissions }: { permissions: string[] }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [players, setPlayers] = useState<PlayerSearchResult[]>([]);
  const servers =
    useApiResource<ServerListResponse>(open ? '/api/v1/servers' : null).data?.items ?? NO_SERVERS;
  const inputRef = useRef<HTMLInputElement>(null);
  const listId = useId();

  // A layout effect runs before the dialog's own passive effect moves focus
  // into it, so `document.activeElement` is still the opener at this point.
  useLayoutEffect(() => {
    if (!open) return;
    const opener = document.activeElement;
    return () => {
      if (opener instanceof HTMLElement) opener.focus();
    };
  }, [open]);

  // Global hotkey: Ctrl/Cmd+K toggles the palette from anywhere in the app.
  useEffect(() => {
    function handleKeyDown(event: globalThis.KeyboardEvent) {
      if (isPaletteHotkey(event)) {
        event.preventDefault();
        setOpen((prev) => !prev);
      }
    }
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);

  // The top bar's search field opens the same palette. It always opens rather
  // than toggles: a click on a field that is already open reads as "focus it".
  useEffect(() => {
    function handleOpenRequest() {
      setOpen(true);
    }
    window.addEventListener(PALETTE_OPEN_EVENT, handleOpenRequest);
    return () => window.removeEventListener(PALETTE_OPEN_EVENT, handleOpenRequest);
  }, []);

  useEffect(() => {
    if (!open) return;
    setQuery('');
    setSelectedIndex(0);
    setPlayers([]);
    inputRef.current?.focus();
  }, [open]);

  useEffect(() => {
    if (!open || !shouldSearchPlayers(query)) {
      setPlayers([]);
      return;
    }
    let cancelled = false;
    const timer = setTimeout(() => {
      // `GET /players?q=` (players/types.rs:17): there is no `/players/search` in garnison-backend.
      listPlayers({ q: query.trim(), limit: PLAYER_SEARCH_LIMIT })
        .then((page) => {
          if (!cancelled) setPlayers(page.items.map(toSearchResult));
        })
        .catch(() => {
          if (!cancelled) setPlayers([]);
        });
    }, PLAYER_SEARCH_DEBOUNCE_MS);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [open, query]);

  const sections: Section[] = useMemo(() => {
    const pageResults: PaletteResult[] = filterPageResults(NAV_ALL, permissions, query).map(
      (item) => ({ kind: 'page', ...item }),
    );
    const playerResults: PaletteResult[] = players.map((player) => ({
      kind: 'player',
      ...player,
    }));
    const serverResults: PaletteResult[] = filterServerResults(servers, query).map((server) => ({
      kind: 'server',
      ...server,
    }));
    return [
      { title: 'Страницы', results: pageResults },
      { title: 'Игроки', results: playerResults },
      { title: 'Серверы', results: serverResults },
    ].filter((section) => section.results.length > 0);
  }, [permissions, query, players, servers]);

  const flatResults = useMemo(() => sections.flatMap((section) => section.results), [sections]);

  function close() {
    setOpen(false);
  }

  function select(result: PaletteResult) {
    router.push(resultHref(result));
    close();
  }

  function handleInputKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setSelectedIndex((prev) => Math.min(prev + 1, flatResults.length - 1));
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setSelectedIndex((prev) => Math.max(prev - 1, 0));
    } else if (event.key === 'Enter') {
      event.preventDefault();
      const result = flatResults[selectedIndex];
      if (result) select(result);
    }
  }

  if (!open) return null;

  let rowIndex = -1;
  const activeId = `${listId}-option-${selectedIndex}`;

  return (
    <Modal
      open
      onClose={close}
      title="Командная панель"
      closeLabel="Закрыть"
      size="md"
      mobileFullscreen="fill"
    >
      <div className="space-y-3 max-sm:flex max-sm:min-h-0 max-sm:flex-1 max-sm:flex-col">
        <TextInput
          ref={inputRef}
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setSelectedIndex(0);
          }}
          onKeyDown={handleInputKeyDown}
          placeholder="Поиск страниц, игроков, серверов…"
          aria-label="Командная панель: поиск"
          role="combobox"
          aria-expanded
          aria-controls={listId}
          aria-activedescendant={sections.length > 0 ? activeId : undefined}
          aria-autocomplete="list"
          autoComplete="off"
        />
        <div
          id={listId}
          role="listbox"
          aria-label="Результаты"
          className="max-h-96 overflow-auto py-2 max-sm:min-h-0 max-sm:max-h-none max-sm:flex-1"
        >
          {sections.length === 0 ? (
            <p className="px-4 py-3 text-xs text-ink-3">Ничего не найдено.</p>
          ) : (
            sections.map((section) => (
              <div key={section.title} className="mb-1.5 last:mb-0">
                <p className="px-4 pb-1 pt-2 text-2xs font-semibold uppercase tracking-[0.06em] text-ink-3">
                  {section.title}
                </p>
                {section.results.map((result) => {
                  rowIndex += 1;
                  // Snapshot the running counter: the hover closure must see
                  // this row's index, not the counter's final value.
                  const index = rowIndex;
                  const active = index === selectedIndex;
                  // Section hints left the sidebar for the palette (spec 4a): a second line that
                  // describes the row without becoming part of its name.
                  const hint = result.kind === 'page' ? result.hint : undefined;
                  const hintId = hint ? `${listId}-hint-${index}` : undefined;
                  return (
                    <button
                      key={`${result.kind}-${result.kind === 'page' ? result.href : result.id}`}
                      id={`${listId}-option-${index}`}
                      type="button"
                      role="option"
                      aria-selected={active}
                      aria-describedby={hintId}
                      onClick={() => select(result)}
                      onMouseEnter={() => setSelectedIndex(index)}
                      className={`block w-full px-4 py-2 text-left text-[13px] transition-colors ${
                        active ? 'bg-accent-dim text-ink' : 'text-ink-2 hover:bg-raised'
                      }`}
                    >
                      <span className="block">{resultLabel(result)}</span>
                      {hint ? (
                        <span id={hintId} className="block text-xs text-ink-3">
                          {hint}
                        </span>
                      ) : null}
                    </button>
                  );
                })}
              </div>
            ))
          )}
        </div>
      </div>
    </Modal>
  );
}
