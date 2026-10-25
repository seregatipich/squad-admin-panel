'use client';

import { useEffect, useId, useRef, useState } from 'react';
import { BannedNameRuleModal } from '@/components/BannedNameRuleModal';
import { apiFetch } from '@/lib/api';
import { describeLoadError } from '@/lib/load-error';
import { invalidateReadCache } from '@/lib/read-cache';
import {
  describeUnbanError,
  isLedgerOnlyUnbanRefusal,
  sendUnban,
  UNBAN_ACKNOWLEDGE_LABEL,
} from '../../servers/[id]/player-card-helpers';
import {
  QuickModerationDialog,
  type QuickRequest,
  quickAbilities,
} from '../../servers/[id]/QuickModerationDialog';
import s from './profile.module.css';
import { AvatarPlaceholder, DotsGlyph, ExternalGlyph } from './profile-icons';

/** Header numbers; `null` renders as `—` (no data, or no right to see it). */
export interface ProfileHeaderStats {
  firstSeenLabel: string;
  matches: number | null;
  serverHoursLabel: string;
  kd: number | null;
  winratePercent: number | null;
}

interface PresenceSessions {
  sessions?: Array<{
    server_id: string | null;
    server_name: string | null;
    disconnected_at: string | null;
  }>;
}

type OpenPop = 'more' | 'unban' | null;

/**
 * Header of the player profile: avatar, the name as a link to the Steam profile, one line of
 * stats, the red ban line while a ban binds, and the moderation buttons. Warn, kick and ban go
 * over RCON to the server of the player's open session through {@link QuickModerationDialog};
 * «Забанить ник» opens the name-ban rule editor; «Разбанить» replaces «Забанить» while a ban
 * binds and reverts it through `POST /api/v1/moderation-actions/:id/revert`.
 */
export function ProfileHeader({
  playerId,
  name,
  steamId64,
  avatarUrl,
  stats,
  banLine,
  permissions,
  canBanNick,
  canUnban,
  onModerationChanged,
}: {
  playerId: string;
  name: string;
  steamId64: string | null;
  avatarUrl: string | null;
  stats: ProfileHeaderStats;
  /** Active ban summary, or `null` when no ban binds. */
  banLine: { text: string; actionId: string } | null;
  /** Panel keys from `GET /api/v1/me` (`mod:warn`, `mod:kick`, `mod:ban_*`). */
  permissions: readonly string[];
  canBanNick: boolean;
  canUnban: boolean;
  /** Called after any moderation change so the page reloads the journal. */
  onModerationChanged: () => void;
}) {
  const abilities = quickAbilities(permissions);
  const [openPop, setOpenPop] = useState<OpenPop>(null);
  const [dialog, setDialog] = useState<{
    request: QuickRequest;
    serverId: string;
    serverName: string | null;
  } | null>(null);
  const [nickModalOpen, setNickModalOpen] = useState(false);
  const [note, setNote] = useState<{ text: string; bad: boolean } | null>(null);
  const [linkCopied, setLinkCopied] = useState(false);
  const [unbanReason, setUnbanReason] = useState('');
  const [unbanError, setUnbanError] = useState<string | null>(null);
  const [unbanBusy, setUnbanBusy] = useState(false);
  const [ackNeeded, setAckNeeded] = useState(false);
  const [acknowledged, setAcknowledged] = useState(false);
  const actionsRef = useRef<HTMLDivElement>(null);
  const unbanTitleId = useId();
  const unbanReasonId = useId();

  useEffect(() => {
    if (!openPop) return;
    function onPointer(event: MouseEvent) {
      if (actionsRef.current && !actionsRef.current.contains(event.target as Node))
        setOpenPop(null);
    }
    function onKey(event: KeyboardEvent) {
      if (event.key === 'Escape') setOpenPop(null);
    }
    document.addEventListener('mousedown', onPointer);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onPointer);
      document.removeEventListener('keydown', onKey);
    };
  }, [openPop]);

  useEffect(() => {
    if (!note) return;
    const timer = setTimeout(() => setNote(null), 6000);
    return () => clearTimeout(timer);
  }, [note]);

  /** RCON actions need the server of the open session; offline players get a note instead. */
  async function openAction(action: QuickRequest['action']) {
    setOpenPop(null);
    setNote(null);
    let presence: PresenceSessions;
    try {
      presence = await apiFetch<PresenceSessions>(`/api/v1/players/${playerId}/presence`);
    } catch (err) {
      setNote({
        text: `Не удалось определить, на сервере ли игрок. ${describeLoadError(err)}`,
        bad: true,
      });
      return;
    }
    const session = presence.sessions?.find((row) => row.disconnected_at === null);
    if (!session?.server_id) {
      setNote({ text: 'Игрок сейчас оффлайн — действие через RCON недоступно.', bad: false });
      return;
    }
    setDialog({
      request: { action, target: { playerId, name } },
      serverId: session.server_id,
      serverName: session.server_name,
    });
  }

  async function submitUnban() {
    if (!banLine || unbanBusy) return;
    const reason = unbanReason.trim();
    if (!reason) {
      setUnbanError('Укажите причину');
      return;
    }
    if (ackNeeded && !acknowledged) {
      setUnbanError('Отметьте подтверждение');
      return;
    }
    setUnbanBusy(true);
    setUnbanError(null);
    try {
      const notice = await sendUnban(banLine.actionId, reason, ackNeeded);
      invalidateReadCache(`/api/v1/players/${playerId}`);
      setOpenPop(null);
      setUnbanReason('');
      setAckNeeded(false);
      setNote({ text: notice ? notice.title : 'Бан снят', bad: false });
      onModerationChanged();
    } catch (err) {
      setAckNeeded(isLedgerOnlyUnbanRefusal(err));
      setAcknowledged(false);
      setUnbanError(describeUnbanError(err));
    } finally {
      setUnbanBusy(false);
    }
  }

  async function copyLink() {
    try {
      await navigator.clipboard.writeText(window.location.href);
      setLinkCopied(true);
      setTimeout(() => {
        setLinkCopied(false);
        setOpenPop(null);
      }, 900);
    } catch {
      setOpenPop(null);
    }
  }

  const steamHref = steamId64 ? `https://steamcommunity.com/profiles/${steamId64}` : null;
  const dash = (value: string | null) => value ?? '—';

  return (
    <header className={s.top}>
      {avatarUrl ? (
        // biome-ignore lint/performance/noImgElement: avatar_url is a stored external Steam URL, not optimizable by next/image
        <img data-testid="player-avatar" className={s.avatar} src={avatarUrl} alt="Аватар игрока" />
      ) : (
        <span data-testid="player-avatar" aria-hidden="true" className={s.avatar}>
          <AvatarPlaceholder />
        </span>
      )}
      <div className={s.who}>
        <div className={s.whor}>
          <h1 className={s.name}>
            {steamHref ? (
              <a
                className={s.steamlk}
                href={steamHref}
                target="_blank"
                rel="noopener noreferrer"
                title="Профиль в Steam"
              >
                {name}
                <ExternalGlyph />
                <span className={s.sr}> — профиль в Steam, откроется в новой вкладке</span>
              </a>
            ) : (
              name
            )}
          </h1>
        </div>
        <div className={s.meta}>
          <span>
            Первый визит <b>{stats.firstSeenLabel}</b>
          </span>
          <span>
            Матчей всего <b>{dash(stats.matches === null ? null : String(stats.matches))}</b>
          </span>
          <span>
            На сервере <b>{stats.serverHoursLabel}</b>
          </span>
          <span>
            К/Д <b>{dash(stats.kd === null ? null : stats.kd.toFixed(2))}</b>
          </span>
          <span>
            Винрейт <b>{dash(stats.winratePercent === null ? null : `${stats.winratePercent}%`)}</b>
          </span>
        </div>
        {banLine ? (
          <output className={s.banline}>
            <i aria-hidden="true" />
            <span>{banLine.text}</span>
          </output>
        ) : null}
      </div>
      <div className={s.spacer} />
      <div className={s.actions} ref={actionsRef}>
        {canBanNick ? (
          <button className={s.b} type="button" onClick={() => setNickModalOpen(true)}>
            Забанить ник
          </button>
        ) : null}
        {abilities.warn ? (
          <button className={s.b} type="button" onClick={() => void openAction('warn')}>
            Предупредить
          </button>
        ) : null}
        {abilities.kick ? (
          <button className={s.b} type="button" onClick={() => void openAction('kick')}>
            Кикнуть
          </button>
        ) : null}
        {banLine ? (
          canUnban ? (
            <div className={s.pw}>
              <button
                className={s.b}
                type="button"
                aria-haspopup="dialog"
                aria-expanded={openPop === 'unban'}
                onClick={() => setOpenPop(openPop === 'unban' ? null : 'unban')}
              >
                Разбанить
              </button>
              {openPop === 'unban' ? (
                <div className={s.pop} role="dialog" aria-labelledby={unbanTitleId}>
                  <h2 id={unbanTitleId}>Разбанить {name}?</h2>
                  <div className={s.fld}>
                    <label htmlFor={unbanReasonId}>Причина</label>
                    <input
                      id={unbanReasonId}
                      className={s.in}
                      type="text"
                      value={unbanReason}
                      aria-invalid={unbanError ? true : undefined}
                      onChange={(event) => setUnbanReason(event.target.value)}
                      // biome-ignore lint/a11y/noAutofocus: the popover opens on an explicit click and its only field takes focus, as in the mockup
                      autoFocus
                    />
                    {unbanError ? <span className={s.err}>{unbanError}</span> : null}
                  </div>
                  {ackNeeded ? (
                    <label className={s.nil}>
                      <input
                        type="checkbox"
                        checked={acknowledged}
                        onChange={(event) => setAcknowledged(event.target.checked)}
                      />{' '}
                      {UNBAN_ACKNOWLEDGE_LABEL}
                    </label>
                  ) : null}
                  <div className={s.acts}>
                    <button className={s.b} type="button" onClick={() => setOpenPop(null)}>
                      Отмена
                    </button>
                    <button
                      className={`${s.b} ${s.bPri}`}
                      type="button"
                      disabled={unbanBusy}
                      onClick={() => void submitUnban()}
                    >
                      Разбанить
                    </button>
                  </div>
                </div>
              ) : null}
            </div>
          ) : null
        ) : abilities.ban ? (
          <button
            className={`${s.b} ${s.bDanger}`}
            type="button"
            onClick={() => void openAction('ban')}
          >
            Забанить
          </button>
        ) : null}
        <div className={s.pw}>
          <button
            className={s.b}
            type="button"
            aria-haspopup="menu"
            aria-expanded={openPop === 'more'}
            aria-label="Ещё действия"
            style={{ minWidth: 34, padding: 0 }}
            onClick={() => setOpenPop(openPop === 'more' ? null : 'more')}
          >
            <DotsGlyph />
          </button>
          {openPop === 'more' ? (
            <div className={`${s.pop} ${s.popMenu}`} role="menu" aria-label="Ещё действия">
              <button
                className={s.mi}
                type="button"
                role="menuitem"
                onClick={() => void copyLink()}
              >
                {linkCopied ? 'Ссылка скопирована' : 'Копировать ссылку на профиль'}
              </button>
            </div>
          ) : null}
        </div>
        {note ? (
          <output className={`${s.actionNote}${note.bad ? ` ${s.bad}` : ''}`}>{note.text}</output>
        ) : null}
      </div>
      {dialog ? (
        <QuickModerationDialog
          serverId={dialog.serverId}
          {...(dialog.serverName ? { serverName: dialog.serverName } : {})}
          request={dialog.request}
          permissions={permissions}
          onClose={() => setDialog(null)}
          onApplied={() => {
            invalidateReadCache(`/api/v1/players/${playerId}`);
            setDialog(null);
            onModerationChanged();
          }}
        />
      ) : null}
      <BannedNameRuleModal
        open={nickModalOpen}
        initial={{ pattern: name, match_type: 'exact' }}
        onClose={() => setNickModalOpen(false)}
        onSaved={() => {
          setNickModalOpen(false);
          setNote({ text: 'Ник забанен', bad: false });
        }}
      />
    </header>
  );
}
