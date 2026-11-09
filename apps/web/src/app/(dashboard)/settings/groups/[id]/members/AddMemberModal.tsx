'use client';

import type { PlayerSearchHit, PlayerSearchResponse } from '@squad/shared-types';
import { useEffect, useState } from 'react';
import { Button, Modal, TextInput } from '@/components/ui';
import { apiFetch } from '@/lib/api';
import { describeLoadError } from '@/lib/load-error';

/** Bounds of `/api/v1/players/search`'s `q` parameter (server `searchQuery`). */
const PLAYER_SEARCH_MIN_LENGTH = 3;
const PLAYER_SEARCH_MAX_LENGTH = 64;

/**
 * Player search that assigns the role to the picked player.
 *
 * @param onClose Called when the operator dismisses the window.
 * @param onAdd Assigns the role; the buttons stay locked until the returned
 *   promise settles, so a double click cannot send the assignment twice.
 */
export function AddMemberModal({
  onClose,
  onAdd,
}: {
  onClose: () => void;
  onAdd: (p: PlayerSearchHit) => void | Promise<void>;
}) {
  const [q, setQ] = useState('');
  const [results, setResults] = useState<PlayerSearchHit[]>([]);
  const [searchErr, setSearchErr] = useState<string | null>(null);
  const [addingId, setAddingId] = useState<string | null>(null);
  const trimmed = q.trim();
  const queryTooShort = trimmed.length < PLAYER_SEARCH_MIN_LENGTH;

  useEffect(() => {
    setSearchErr(null);
    if (queryTooShort) {
      setResults([]);
      return;
    }
    const controller = new AbortController();
    const handler = setTimeout(async () => {
      const url = `/api/v1/players/search?q=${encodeURIComponent(trimmed.slice(0, PLAYER_SEARCH_MAX_LENGTH))}`;
      try {
        const found = await apiFetch<PlayerSearchResponse>(url, {
          signal: controller.signal,
        });
        setResults(found.items);
      } catch (e) {
        if (controller.signal.aborted) return;
        setResults([]);
        setSearchErr(`Не удалось выполнить поиск: ${describeLoadError(e)}`);
      }
    }, 250);
    return () => {
      clearTimeout(handler);
      controller.abort();
    };
  }, [trimmed, queryTooShort]);

  async function add(player: PlayerSearchHit) {
    setAddingId(player.id);
    try {
      await onAdd(player);
    } finally {
      setAddingId(null);
    }
  }

  return (
    <Modal open onClose={onClose} title="Добавить игрока" closeLabel="Закрыть">
      <div className="space-y-3">
        <TextInput
          type="search"
          placeholder="Ник или SteamID64…"
          aria-label="Поиск игрока"
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
        <ul className="max-h-80 divide-y divide-line overflow-auto">
          {searchErr ? (
            <li className="py-2 text-xs text-crit">{searchErr}</li>
          ) : results.length === 0 ? (
            <li className="py-2 text-xs text-ink-3">
              {queryTooShort
                ? `Введите хотя бы ${PLAYER_SEARCH_MIN_LENGTH} символа для поиска…`
                : 'Игроки не найдены.'}
            </li>
          ) : null}
          {results.map((r) => (
            <li key={r.id} className="flex items-center justify-between gap-3 py-2">
              <div className="flex min-w-0 flex-col">
                <span className="truncate text-[13px]">{r.canonical_name}</span>
                <span className="font-mono text-2xs text-ink-3">{r.steam_id64 ?? '—'}</span>
              </div>
              <Button
                size="sm"
                variant="primary"
                loading={addingId === r.id}
                disabled={addingId !== null}
                onClick={() => void add(r)}
              >
                Назначить
              </Button>
            </li>
          ))}
        </ul>
      </div>
    </Modal>
  );
}
