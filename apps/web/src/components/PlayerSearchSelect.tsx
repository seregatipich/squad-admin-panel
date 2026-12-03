'use client';

import { type KeyboardEvent, useEffect, useId, useRef, useState } from 'react';
import { Skeleton, TextInput } from '@/components/ui';
import { listPlayers, playerLabel } from '@/lib/data/players';

const SUGGESTION_LIMIT = 8;

export interface PickedPlayer {
  /** `players.id` as a string. */
  id: string;
  canonical_name: string;
}

/**
 * Поиск игрока с подсказками: поле ввода плюс список найденных.
 *
 * Собран по образцу командной палитры (`combobox` + `listbox`, `aria-activedescendant`): фокус
 * остаётся в поле. Запрос уходит после паузы в наборе и только с двух символов.
 *
 * @param placeholder Подсказка внутри поля; она же — доступное имя поля.
 * @param disabled Поле недоступно, пока идёт вызывающая его операция.
 * @param onSelect Вызывается с выбранным игроком; поле после этого очищается.
 */
export function PlayerSearchSelect({
  placeholder,
  disabled,
  onSelect,
}: {
  placeholder: string;
  disabled?: boolean;
  onSelect: (player: PickedPlayer) => void;
}) {
  const listId = useId();
  const optionIdPrefix = useId();
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<PickedPlayer[]>([]);
  const [activeIndex, setActiveIndex] = useState(0);
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const needle = query.trim();
    if (needle.length < 2) {
      setResults([]);
      setLoading(false);
      setOpen(false);
      return;
    }
    let cancelled = false;
    const controller = new AbortController();
    setLoading(true);
    const timer = setTimeout(async () => {
      try {
        // `GET /players?q=` (nickname, SteamID64 or EOS ID), one short page of suggestions.
        const page = await listPlayers(
          { q: needle, limit: SUGGESTION_LIMIT },
          { signal: controller.signal },
        );
        if (!cancelled) {
          setResults(
            page.items.map((item) => ({ id: String(item.id), canonical_name: playerLabel(item) })),
          );
          setActiveIndex(0);
          setOpen(true);
        }
      } catch {
        if (!cancelled) setResults([]);
      } finally {
        if (!cancelled) setLoading(false);
      }
    }, 250);
    return () => {
      cancelled = true;
      controller.abort();
      clearTimeout(timer);
    };
  }, [query]);

  useEffect(() => {
    function onClickOutside(event: MouseEvent) {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    }
    document.addEventListener('mousedown', onClickOutside);
    return () => document.removeEventListener('mousedown', onClickOutside);
  }, []);

  function pick(player: PickedPlayer) {
    onSelect(player);
    setQuery('');
    setResults([]);
    setActiveIndex(0);
    setOpen(false);
  }

  const listVisible = open && (loading || results.length > 0);
  const activeOptionId = results.length > 0 ? `${optionIdPrefix}-${activeIndex}` : undefined;

  function handleKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (!listVisible || results.length === 0) {
      // Escape в непустом поле означает «убрать запрос», а не «закрыть экран»:
      // событие дальше не идёт, иначе диалог со списком закрылся бы вместе с ним.
      if (event.key === 'Escape' && query !== '') {
        event.preventDefault();
        event.stopPropagation();
        setQuery('');
      }
      return;
    }
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setActiveIndex((prev) => Math.min(prev + 1, results.length - 1));
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setActiveIndex((prev) => Math.max(prev - 1, 0));
    } else if (event.key === 'Enter') {
      // preventDefault только когда есть что выбрать: иначе Enter в поле внутри
      // формы перестал бы её отправлять.
      const player = results[activeIndex];
      if (player) {
        event.preventDefault();
        pick(player);
      }
    } else if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
    }
  }

  return (
    <div ref={containerRef} className="relative">
      <TextInput
        type="search"
        value={query}
        disabled={disabled}
        onChange={(e) => setQuery(e.target.value)}
        onFocus={() => results.length > 0 && setOpen(true)}
        onKeyDown={handleKeyDown}
        placeholder={placeholder}
        aria-label={placeholder}
        role="combobox"
        aria-expanded={listVisible}
        aria-controls={listVisible ? listId : undefined}
        aria-activedescendant={listVisible ? activeOptionId : undefined}
        aria-autocomplete="list"
        autoComplete="off"
      />
      {listVisible ? (
        <div className="absolute z-10 mt-1 max-h-52 w-full overflow-auto rounded-card border border-line-2 bg-surface p-1">
          {loading ? (
            <div className="px-1.5 py-1">
              <Skeleton variant="text" count={2} label="Поиск игроков" />
            </div>
          ) : null}
          {/* Список держит только подсказки: заглушка загрузки живёт снаружи,
              иначе в `listbox` попал бы элемент, не являющийся `option`. */}
          <div id={listId} role="listbox" aria-label={placeholder}>
            {results.map((player, index) => (
              <button
                key={player.id}
                id={`${optionIdPrefix}-${index}`}
                type="button"
                role="option"
                aria-selected={index === activeIndex}
                onClick={() => pick(player)}
                onMouseEnter={() => setActiveIndex(index)}
                className={`block w-full rounded-ctl px-2 py-1.5 text-left text-xs transition-colors duration-150 ${
                  index === activeIndex ? 'bg-accent-dim text-ink' : 'text-ink-2 hover:bg-raised'
                }`}
              >
                {player.canonical_name}
              </button>
            ))}
          </div>
        </div>
      ) : null}
    </div>
  );
}
