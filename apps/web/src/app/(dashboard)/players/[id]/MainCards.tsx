'use client';

import Link from 'next/link';
import { useEffect, useId, useState } from 'react';
import { apiFetch } from '@/lib/api';
import type { ActiveRole } from '@/lib/data/dto';
import { describeLoadError } from '@/lib/load-error';
import { actionAuthor, actionAuthorText } from '@/lib/moderation-actions';
import { usePlayerNames } from '@/lib/use-player-names';
import { useApiResource } from '@/lib/use-polled-resource';
import { type CoplayPartner, coplayUrl, parseCoplayPartners } from './coplay';
import { notesListPath, notesPostPath, parseNotes } from './notes';
import s from './profile.module.css';
import { fmtShortDateTime } from './profile-format';
import { StarGlyph } from './profile-icons';

/** How many partners the «Часто играет с» card shows as chips. */
const COPLAY_CHIPS = 5;

/**
 * «Роли»: the names of the player's active role assignments from the dossier (`ActiveRole`);
 * `null` when the caller may not read roles. Server and term are not shown (TeamLead decision). The history is behind
 * «Лог →» (the audit journal).
 */
export function RolesCard({ roles }: { roles: ActiveRole[] | null | undefined }) {
  return (
    <section aria-label="Роли" className={`${s.card} ${s.rolecard}`}>
      <div className={s.chd}>
        <h2 className={s.ttl}>Роли</h2>
        <Link className={s.lk} href="/audit">
          Лог →
        </Link>
      </div>
      <div className={s.rolebody}>
        {roles === undefined ? (
          <div className={s.empty}>Загрузка…</div>
        ) : roles === null ? (
          <div className={s.empty}>Нет права смотреть роли</div>
        ) : roles.length > 0 ? (
          <ul className={s.list} aria-label="Действующие роли">
            {roles.map((role) => (
              <li key={role.assignment_id} className={s.rVip}>
                <div className={s.ln}>
                  <StarGlyph className={s.star} />
                  <b>{role.role}</b>
                </div>
              </li>
            ))}
          </ul>
        ) : (
          <div className={s.empty}>Нет действующих ролей</div>
        )}
      </div>
    </section>
  );
}

/** «Часто играет с»: name chips without numbers; each opens the online comparison. */
export function CoplayCard({ playerId }: { playerId: string }) {
  const read = useApiResource<CoplayPartner[]>(coplayUrl(playerId), { parse: parseCoplayPartners });
  const partners = read.data ?? [];
  // `last_name` is `null` until the player has a recorded connection: resolve only those ids
  // (≤ COPLAY_CHIPS lookups, cached per page load by `usePlayerNames`).
  const unnamedIds = partners
    .slice(0, COPLAY_CHIPS)
    .filter((partner) => partner.last_name === null)
    .map((partner) => partner.player_id);
  const partnerNames = usePlayerNames(unnamedIds);

  return (
    <section aria-label="Часто играет с" className={s.card}>
      <div className={s.chd}>
        <h2 className={s.ttl}>Часто играет с</h2>
        <Link className={s.lk} href={`/players/${playerId}/compare`}>
          {partners.length > 0 ? `Все ${partners.length} →` : 'Все →'}
        </Link>
      </div>
      {read.errorMessage ? (
        <div className={s.errText}>{read.errorMessage}</div>
      ) : !read.data ? (
        <div className={s.empty}>Загрузка…</div>
      ) : partners.length === 0 ? (
        <div className={s.empty}>Пока не с кем сравнить</div>
      ) : (
        <ul className={s.chips}>
          {partners.slice(0, COPLAY_CHIPS).map((partner) => (
            <li key={partner.player_id}>
              <Link
                className={s.nk}
                href={`/players/${playerId}/compare?other=${partner.player_id}`}
              >
                {partner.last_name ??
                  partnerNames.get(partner.player_id) ??
                  `игрок #${partner.player_id}`}
                <span className={s.sr}> — сравнить онлайн</span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** «Заметки»: one input line to add a note, then the notes as `автор · дата` and the text. */
export function NotesCard({
  playerId,
  onTotal,
}: {
  playerId: string;
  /** Сообщает число заметок для счётчика вкладки профиля. */
  onTotal?: (total: number) => void;
}) {
  const read = useApiResource(notesListPath(playerId), { parse: parseNotes });
  // The backend sends no total: the counter shows the notes loaded (up to the card's limit).
  const total = read.data?.items.length;
  useEffect(() => {
    if (total !== undefined) onTotal?.(total);
  }, [total, onTotal]);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inputId = useId();

  async function add() {
    const body = draft.trim();
    if (!body || busy) return;
    setBusy(true);
    setError(null);
    try {
      await apiFetch(notesPostPath(playerId), { method: 'POST', json: { body } });
      setDraft('');
      await read.refresh();
    } catch (err) {
      setError(`Не удалось добавить заметку. ${describeLoadError(err)}`);
    } finally {
      setBusy(false);
    }
  }

  const notes = read.data?.items ?? [];
  const names = usePlayerNames(
    notes.flatMap((note) =>
      note.created_by_player_id === null ? [] : [note.created_by_player_id],
    ),
  );

  return (
    <section aria-label="Заметки" className={s.card}>
      <div className={s.chd} style={{ minHeight: 52 }}>
        <h2 className={s.ttl} style={{ whiteSpace: 'nowrap' }}>
          Заметки
        </h2>
        <form
          style={{ display: 'flex', gap: 8, flex: '1 1 280px', minWidth: 0 }}
          onSubmit={(event) => {
            event.preventDefault();
            void add();
          }}
        >
          <label htmlFor={inputId} className={s.sr}>
            Новая заметка
          </label>
          <input
            id={inputId}
            className={s.in}
            type="text"
            placeholder="Новая заметка…"
            style={{ flex: '1 1 auto', minWidth: 0 }}
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
          />
          <button className={s.b} type="submit" disabled={busy}>
            Добавить
          </button>
        </form>
      </div>
      {error ? <div className={s.errText}>{error}</div> : null}
      {read.errorMessage ? (
        <div className={s.errText}>{read.errorMessage}</div>
      ) : notes.length > 0 ? (
        <ul className={s.list} aria-label="Заметки модераторов">
          {notes.map((note) => {
            const author = actionAuthor(note);
            const authorText = actionAuthorText(
              author,
              author.kind === 'player' ? names.get(author.id) : null,
            );
            return (
              <li key={note.id} className={s.note}>
                <div className={s.nil}>
                  <b>
                    {author.kind === 'player' ? (
                      <Link href={`/players/${author.id}`}>{authorText}</Link>
                    ) : (
                      authorText
                    )}
                  </b>{' '}
                  · <span className={s.mono}>{fmtShortDateTime(note.created_at)}</span>
                </div>
                <div className={s.noteBody}>{note.body}</div>
              </li>
            );
          })}
        </ul>
      ) : null}
    </section>
  );
}
