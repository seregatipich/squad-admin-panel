'use client';

import Link from 'next/link';
import { useEffect, useId, useState } from 'react';
import { apiFetch } from '@/lib/api';
import { describeLoadError } from '@/lib/load-error';
import { parseNotesPage } from '@/lib/player-notes';
import { useApiResource, useCachedResource } from '@/lib/use-polled-resource';
import { type CoplayPartner, coplayUrl, parseCoplayPartners } from './coplay';
import { PLAYER_ROLE_TTL_MS, playerRolePath, type SingleRole } from './player-detail';
import s from './profile.module.css';
import { fmtShortDate, fmtShortDateTime } from './profile-format';
import { StarGlyph } from './profile-icons';

/** How many partners the «Часто играет с» card shows as chips. */
const COPLAY_CHIPS = 5;

/** The grey line under a role: its comment and `выдал <name>`, joined by a dot. */
function roleSubline(role: SingleRole): string {
  return [role.role_comment, role.assigned_by_name ? `выдал ${role.assigned_by_name}` : null]
    .filter(Boolean)
    .join(' · ');
}

/**
 * «Роли и VIP»: the player's current panel role (only what is in force); the full history is
 * behind «Лог →» (the audit journal).
 */
export function RolesCard({ playerId }: { playerId: string }) {
  const read = useCachedResource<{ role: SingleRole | null }>(playerRolePath(playerId), {
    ttlMs: PLAYER_ROLE_TTL_MS,
  });
  const role = read.data?.role ?? null;

  return (
    <section aria-label="Роли и VIP" className={`${s.card} ${s.rolecard}`}>
      <div className={s.chd}>
        <h2 className={s.ttl}>Роли и VIP</h2>
        <Link className={s.lk} href="/audit">
          Лог →
        </Link>
      </div>
      <div className={s.rolebody}>
        {read.errorMessage ? (
          <div className={s.errText}>{read.errorMessage}</div>
        ) : !read.data ? (
          <div className={s.empty}>Загрузка…</div>
        ) : role ? (
          <ul className={s.list} aria-label="Действующие роли и VIP">
            <li className={s.rVip}>
              <div className={s.ln}>
                <StarGlyph className={s.star} />
                <span>
                  <b>
                    {role.name}{' '}
                    {role.role_expires_at ? `до ${fmtShortDate(role.role_expires_at)}` : 'навсегда'}
                  </b>
                  {roleSubline(role) ? <span className={s.nil}>{roleSubline(role)}</span> : null}
                </span>
              </div>
              {role.assigned_at ? (
                <span className={`${s.mono} ${s.nil}`}>{fmtShortDate(role.assigned_at)}</span>
              ) : null}
            </li>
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

  return (
    <section aria-label="Часто играет с" className={s.card}>
      <div className={s.chd}>
        <h2 className={s.ttl}>Часто играет с</h2>
        <Link className={s.lk} href={`/all-players/${playerId}/compare`}>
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
                href={`/all-players/${playerId}/compare?other=${encodeURIComponent(partner.player_id)}`}
              >
                {partner.player_name ?? 'Без имени'}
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
  const notesPath = `/api/v1/players/${encodeURIComponent(playerId)}/notes`;
  const read = useApiResource(notesPath, { parse: parseNotesPage });
  const total = read.data?.total;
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
      await apiFetch(notesPath, { method: 'POST', json: { body } });
      setDraft('');
      await read.refresh();
    } catch (err) {
      setError(`Не удалось добавить заметку. ${describeLoadError(err)}`);
    } finally {
      setBusy(false);
    }
  }

  const notes = read.data?.items ?? [];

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
          {notes.map((note) => (
            <li key={note.id} className={s.note}>
              <div className={s.nil}>
                <b>{note.author.name}</b> ·{' '}
                <span className={s.mono}>{fmtShortDateTime(note.created_at)}</span>
              </div>
              <div className={s.noteBody}>{note.body}</div>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}
