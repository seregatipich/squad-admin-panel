'use client';

import { useEffect, useId, useState } from 'react';
import {
  Button,
  FieldRow,
  InlineBanner,
  Modal,
  Select,
  Textarea,
  TextInput,
} from '@/components/ui';
import type { PlayerSummary, ServerRef } from '@/lib/data/dto';
import { listPlayers } from '@/lib/data/players';
import { type AssignmentView, assignRole, COMMENT_MAX, type RoleView } from '@/lib/data/roles';
import { describeLoadError } from '@/lib/load-error';
import { describeMutationError } from '@/lib/mutation-error';
import { expiryFromInput, ROLE_ERROR_MESSAGES, roleLabel } from './staff-model';

/** Characters before the player search asks `GET /players?q=`. */
export const PLAYER_QUERY_MIN = 2;
/** Pause after the last keystroke before searching. */
const SEARCH_DEBOUNCE_MS = 300;
/** Matches shown under the search field. */
const PLAYER_HITS_LIMIT = 8;

function playerName(player: PlayerSummary): string {
  return player.last_name ?? player.steam_id ?? player.eos_id ?? `Игрок #${player.id}`;
}

interface AssignRoleModalProps {
  roles: readonly RoleView[];
  servers: readonly ServerRef[];
  onClose: () => void;
  onAssigned: (row: AssignmentView) => void;
  /** The API answered 401/403: the page drops its controls. */
  onRejected: () => void;
}

/**
 * «Выдать роль»: a player found by `GET /players?q=`, a role, its scope (one server or all) and an
 * optional end date and comment, sent as `POST /players/{id}/roles` (`AssignRoleRequest`).
 */
export function AssignRoleModal({
  roles,
  servers,
  onClose,
  onAssigned,
  onRejected,
}: AssignRoleModalProps) {
  const formId = useId();
  const [query, setQuery] = useState('');
  const [hits, setHits] = useState<PlayerSummary[] | null>(null);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [player, setPlayer] = useState<PlayerSummary | null>(null);
  const [roleId, setRoleId] = useState(roles[0] ? String(roles[0].id) : '');
  const [serverId, setServerId] = useState('');
  const [expires, setExpires] = useState('');
  const [comment, setComment] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    const q = query.trim();
    if (player || q.length < PLAYER_QUERY_MIN) {
      setHits(null);
      setSearchError(null);
      return;
    }
    let ignore = false;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      listPlayers({ q, limit: PLAYER_HITS_LIMIT }, { signal: controller.signal })
        .then((page) => {
          if (ignore) return;
          setHits([...page.items]);
          setSearchError(null);
        })
        .catch((thrown: unknown) => {
          if (!ignore) setSearchError(describeLoadError(thrown));
        });
    }, SEARCH_DEBOUNCE_MS);
    return () => {
      ignore = true;
      clearTimeout(timer);
      controller.abort();
    };
  }, [query, player]);

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!player) {
      setError('Выберите игрока.');
      return;
    }
    if (!roleId) {
      setError('Выберите роль.');
      return;
    }
    const expiresAt = expiryFromInput(expires);
    if (expiresAt === undefined) {
      setError('Не удалось прочитать дату окончания.');
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const row = await assignRole(player.id, {
        role_id: Number(roleId),
        server_id: serverId || null,
        expires_at: expiresAt,
        comment: comment.trim() || null,
      });
      onAssigned(row);
    } catch (failure) {
      const described = describeMutationError(failure, ROLE_ERROR_MESSAGES);
      if (described.rejected) onRejected();
      else setError(described.message);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Modal
      open
      onClose={() => {
        if (!submitting) onClose();
      }}
      title="Выдать роль"
      size="md"
      mobileFullscreen
      closeLabel="Закрыть окно"
      footer={
        <>
          <Button onClick={onClose} disabled={submitting}>
            Отмена
          </Button>
          <Button type="submit" form={formId} variant="primary" loading={submitting}>
            Выдать
          </Button>
        </>
      }
    >
      <form id={formId} onSubmit={submit} className="space-y-4">
        {error ? <InlineBanner tone="crit" title={error} /> : null}
        <FieldRow
          label="Игрок"
          hint={player ? undefined : `Ник, SteamID64 или EOS ID — от ${PLAYER_QUERY_MIN} символов.`}
        >
          {player ? (
            <div className="flex items-center justify-between gap-2 rounded-ctl border border-line px-2.5 py-1.5">
              <span className="font-medium">{playerName(player)}</span>
              <Button size="sm" variant="ghost" onClick={() => setPlayer(null)}>
                Другой игрок
              </Button>
            </div>
          ) : (
            <TextInput
              value={query}
              autoComplete="off"
              maxLength={64}
              onChange={(event) => setQuery(event.target.value)}
            />
          )}
        </FieldRow>
        {!player && searchError ? <InlineBanner tone="crit" title={searchError} /> : null}
        {!player && hits ? (
          hits.length === 0 ? (
            <p className="text-sm text-ink-3">Игроков с таким ником или ID не найдено.</p>
          ) : (
            <ul
              aria-label="Найденные игроки"
              className="divide-y divide-line rounded-ctl border border-line"
            >
              {hits.map((hit) => (
                <li key={hit.id}>
                  <button
                    type="button"
                    className="flex w-full items-center justify-between px-2.5 py-1.5 text-left text-sm hover:bg-surface-2"
                    onClick={() => setPlayer(hit)}
                  >
                    <span>{playerName(hit)}</span>
                    <span className="text-xs text-ink-3 tabular-nums">
                      {hit.steam_id ?? hit.eos_id}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )
        ) : null}
        <div className="grid gap-4 sm:grid-cols-2">
          <FieldRow label="Роль">
            <Select value={roleId} onChange={(event) => setRoleId(event.target.value)}>
              {roles.map((role) => (
                <option key={role.id} value={String(role.id)}>
                  {roleLabel(role)}
                </option>
              ))}
            </Select>
          </FieldRow>
          <FieldRow label="Где действует">
            <Select value={serverId} onChange={(event) => setServerId(event.target.value)}>
              <option value="">Все серверы</option>
              {servers.map((server) => (
                <option key={server.id} value={server.id}>
                  {server.name}
                </option>
              ))}
            </Select>
          </FieldRow>
        </div>
        <FieldRow label="Действует до" hint="Пусто — бессрочно.">
          <TextInput
            type="datetime-local"
            value={expires}
            onChange={(event) => setExpires(event.target.value)}
          />
        </FieldRow>
        <FieldRow label="Комментарий" hint="Необязательно. Виден в списке ролей.">
          <Textarea
            value={comment}
            maxLength={COMMENT_MAX}
            rows={2}
            onChange={(event) => setComment(event.target.value)}
          />
        </FieldRow>
      </form>
    </Modal>
  );
}
