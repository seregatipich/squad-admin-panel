'use client';

import Link from 'next/link';
import { type ReactNode, useEffect, useId, useRef, useState } from 'react';
import { TARGET_ERROR_LABEL } from '@/components/BulkModerationModal';
import { DirectMessageModal } from '@/components/DirectMessageModal';
import { PlayerIdLine } from '@/components/PlayerIdentityCell';
import {
  Drawer,
  DrawerClose,
  DrawerContent,
  DrawerFooter,
  DrawerHeader,
  DrawerTitle,
} from '@/components/shadcn/drawer';
import { ApiError, apiFetch } from '@/lib/api';
import { describeLoadError } from '@/lib/load-error';
import { triggerPermach } from '@/lib/permach';
import { invalidateReadCache } from '@/lib/read-cache';
import { useMediaQuery } from '@/lib/use-media-query';
import { useApiResource } from '@/lib/use-polled-resource';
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
import { AvatarPlaceholder, ChevronIcon, DotsGlyph, ExternalGlyph } from './profile-icons';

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

interface BulkResult {
  results?: Array<{ status: 'applied' | 'failed'; error?: string; detail?: string }>;
}

type OpenPop = 'nick' | 'kick' | 'ban' | 'unban' | 'more' | null;

/** Ban lengths of the popover, as `ban_length` values of the moderation API. */
const BAN_TERMS = [
  { value: '1d', label: '1 день', permanent: false },
  { value: '7d', label: '7 дней', permanent: false },
  { value: '30d', label: '30 дней', permanent: false },
  { value: '0', label: 'Навсегда', permanent: true },
] as const;

/** Sent when the kick popover's optional reason is left empty: the API requires one. */
const KICK_DEFAULT_REASON = 'Кик администратором';

/**
 * Телефон и планшет (§1.4/§2.C Mobile): в ряду только [Сообщение] [Кикнуть] [⋯], остальные
 * действия — в `Drawer` снизу. Граница та же, что у раскладки шапки в `profile.module.css`.
 */
const COMPACT_HEADER = '(max-width: 999px)';

const OFFLINE_TEXT = 'Игрок сейчас оффлайн — действие через RCON недоступно.';

/** Confirmation popover of the mockup: a title, fields, «Отмена» and the confirm button. */
function ConfirmPopover({
  title,
  children,
  error,
  busy,
  confirmLabel,
  confirmClass,
  onCancel,
  onConfirm,
}: {
  title: string;
  children?: ReactNode;
  error: string | null;
  busy: boolean;
  confirmLabel: string;
  confirmClass: string;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const titleId = useId();
  return (
    <div className={s.pop} role="dialog" aria-labelledby={titleId}>
      <h2 id={titleId}>{title}</h2>
      {children}
      {error ? <span className={s.err}>{error}</span> : null}
      <div className={s.acts}>
        <button className={s.b} type="button" onClick={onCancel}>
          Отмена
        </button>
        <button
          className={`${s.b} ${confirmClass}`}
          type="button"
          disabled={busy}
          onClick={onConfirm}
        >
          {confirmLabel}
        </button>
      </div>
    </div>
  );
}

/**
 * Header of the player profile: avatar, the name as a link to the Steam profile, one line of
 * stats, the red ban line while a ban binds, and the moderation buttons. «Забанить ник»,
 * «Кикнуть» and «Забанить» open the mockup's confirmation popovers: the nick ban adds an exact
 * `banned_name_rules` row, kick and ban go over RCON (`POST /api/v1/moderation-actions/bulk`
 * with one target) to the server of the player's open session. «Предупредить» opens
 * {@link QuickModerationDialog}, whose message the player reads. «Разбанить» replaces
 * «Забанить» while a ban binds and reverts it through `POST /api/v1/moderation-actions/:id/revert`.
 */
export function ProfileHeader({
  playerId,
  name,
  steamId64,
  hasEosId,
  avatarUrl,
  stats,
  banLine,
  permissions,
  canBanNick,
  canUnban,
  canMessage = false,
  onModerationChanged,
  badges,
  back,
}: {
  playerId: string;
  name: string;
  steamId64: string | null;
  /** The ban goes to the EOS ID when the player has one, otherwise to the SteamID64. */
  hasEosId: boolean;
  avatarUrl: string | null;
  stats: ProfileHeaderStats;
  /** Active ban summary, or `null` when no ban binds. */
  banLine: { text: string; actionId: string } | null;
  /** Panel keys from `GET /api/v1/me` (`mod:warn`, `mod:kick`, `mod:ban_*`). */
  permissions: readonly string[];
  canBanNick: boolean;
  canUnban: boolean;
  /**
   * «Сообщение» (§2.C): то же адресное `AdminWarn`, что и в живом составе (`DirectMessageModal`);
   * сервер выбирается в самой модалке. Нужны `server:message` и игровое право `chat`.
   */
  canMessage?: boolean;
  /** Called after any moderation change so the page reloads the journal. */
  onModerationChanged: () => void;
  /** Бейджи рядом с ником: роль игрока и «в игре» (§2.C, review-pkg4 W5). */
  badges?: ReactNode;
  /** «←» к списку, как у деталей матча, клана и архива (§1.2: «← на вложенных страницах»). */
  back?: { href: string; label: string };
}) {
  const abilities = quickAbilities(permissions);
  const banTerms = BAN_TERMS.filter((term) =>
    permissions.includes(term.permanent ? 'mod:ban_perm' : 'mod:ban_temp'),
  );
  const [openPop, setOpenPop] = useState<OpenPop>(null);
  const [warnDialog, setWarnDialog] = useState<{
    serverId: string;
    serverName: string | null;
  } | null>(null);
  const [note, setNote] = useState<{ text: string; bad: boolean } | null>(null);
  const [linkCopied, setLinkCopied] = useState(false);
  const [dmOpen, setDmOpen] = useState(false);
  const compact = useMediaQuery(COMPACT_HEADER, false);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [banTerm, setBanTerm] = useState<string>(banTerms[0]?.value ?? '0');
  const [popError, setPopError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [ackNeeded, setAckNeeded] = useState(false);
  const [acknowledged, setAcknowledged] = useState(false);
  const actionsRef = useRef<HTMLDivElement>(null);
  const reasonId = useId();
  const termId = useId();
  const summary = useApiResource<{ kick?: { total: number } }>(
    abilities.kick ? `/api/v1/players/${playerId}/moderation-summary` : null,
  );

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

  function togglePop(pop: Exclude<OpenPop, null>) {
    setReason('');
    setPopError(null);
    setAckNeeded(false);
    setAcknowledged(false);
    setOpenPop(openPop === pop ? null : pop);
  }

  /** The server of the player's open session, or an error text for the popover. */
  async function sessionServer(): Promise<
    { serverId: string; serverName: string | null } | { error: string }
  > {
    try {
      const presence = await apiFetch<PresenceSessions>(`/api/v1/players/${playerId}/presence`);
      const session = presence.sessions?.find((row) => row.disconnected_at === null);
      if (!session?.server_id) return { error: OFFLINE_TEXT };
      return { serverId: session.server_id, serverName: session.server_name };
    } catch (err) {
      return { error: `Не удалось определить, на сервере ли игрок. ${describeLoadError(err)}` };
    }
  }

  /** Kick or ban over RCON; returns the error text, or `null` once the API applied it. */
  async function applyOnServer(
    action: 'kick' | 'ban',
    text: string,
    banLength: string,
  ): Promise<string | null> {
    const server = await sessionServer();
    if ('error' in server) return server.error;
    invalidateReadCache();
    try {
      const body = await apiFetch<BulkResult>('/api/v1/moderation-actions/bulk', {
        method: 'POST',
        json: {
          server_id: server.serverId,
          action_type: action,
          player_ids: [playerId],
          reason: text,
          ban_length: action === 'ban' ? banLength : '0',
          ban_subject: action === 'ban' ? (hasEosId ? 'eos' : 'steam') : 'account',
          confirm_bulk: true,
        },
      });
      const failure = body?.results?.find((row) => row.status === 'failed');
      if (failure) {
        const label =
          TARGET_ERROR_LABEL[failure.error ?? ''] ?? failure.error ?? 'Не удалось применить';
        return failure.detail ? `${label} (${failure.detail})` : label;
      }
      if (!body?.results?.some((row) => row.status === 'applied')) {
        return 'Некорректный ответ сервера';
      }
      return null;
    } catch (err) {
      if (err instanceof ApiError && err.status === 403)
        return 'Недостаточно прав для этого действия';
      return describeLoadError(err);
    }
  }

  /**
   * Runs a popover action: an error string keeps the popover open with it; otherwise the popover
   * closes, the note shows `done` (or the text the task returned) and the journal reloads.
   */
  async function run(task: () => Promise<string | { done: string } | null>, done: string) {
    if (busy) return;
    setBusy(true);
    setPopError(null);
    try {
      const outcome = await task();
      if (typeof outcome === 'string') {
        setPopError(outcome);
        return;
      }
      setOpenPop(null);
      setNote({ text: outcome?.done ?? done, bad: false });
      invalidateReadCache(`/api/v1/players/${playerId}`);
      onModerationChanged();
    } finally {
      setBusy(false);
    }
  }

  function confirmKick() {
    void run(async () => {
      const error = await applyOnServer('kick', reason.trim() || KICK_DEFAULT_REASON, '0');
      if (!error) void summary.refresh();
      return error;
    }, 'Кик выдан');
  }

  function confirmBan() {
    const text = reason.trim();
    if (!text) {
      setPopError('Укажите причину');
      return;
    }
    void run(async () => {
      const error = await applyOnServer('ban', text, banTerm);
      if (!error && banTerm === '0') triggerPermach();
      return error;
    }, 'Игрок забанен');
  }

  function confirmNickBan() {
    void run(async () => {
      try {
        await apiFetch('/api/v1/banned-names', {
          method: 'POST',
          json: {
            pattern: name,
            match_type: 'exact',
            action: 'kick',
            reason: reason.trim() || null,
            is_active: true,
          },
        });
        return null;
      } catch (err) {
        return describeLoadError(err);
      }
    }, 'Ник забанен');
  }

  async function openWarn() {
    setOpenPop(null);
    setNote(null);
    const server = await sessionServer();
    if ('error' in server) {
      setNote({ text: server.error, bad: server.error !== OFFLINE_TEXT });
      return;
    }
    setWarnDialog(server);
  }

  function confirmUnban() {
    if (!banLine) return;
    const text = reason.trim();
    if (!text) {
      setPopError('Укажите причину');
      return;
    }
    if (ackNeeded && !acknowledged) {
      setPopError('Отметьте подтверждение');
      return;
    }
    void run(async () => {
      try {
        const notice = await sendUnban(banLine.actionId, text, ackNeeded);
        return notice ? { done: notice.title } : null;
      } catch (err) {
        setAckNeeded(isLedgerOnlyUnbanRefusal(err));
        setAcknowledged(false);
        return describeUnbanError(err);
      }
    }, 'Бан снят');
  }

  async function copyLink() {
    try {
      await navigator.clipboard.writeText(window.location.href);
      setLinkCopied(true);
      setTimeout(() => {
        setLinkCopied(false);
        setOpenPop(null);
        setSheetOpen(false);
      }, 900);
    } catch {
      setOpenPop(null);
    }
  }

  const reasonField = (label: string, optional: boolean) => (
    <div className={s.fld}>
      <label htmlFor={reasonId}>
        {label}
        {optional ? <span className={s.nil}> (необязательно)</span> : null}
      </label>
      <input
        id={reasonId}
        className={s.in}
        type="text"
        value={reason}
        aria-invalid={popError && !optional ? true : undefined}
        onChange={(event) => setReason(event.target.value)}
        // biome-ignore lint/a11y/noAutofocus: the popover opens on an explicit click and its first field takes focus, as in the mockup
        autoFocus
      />
    </div>
  );

  const steamHref = steamId64 ? `https://steamcommunity.com/profiles/${steamId64}` : null;
  /** Пункты мобильного «⋯»: те же действия и права, что у кнопок desktop; карающие — в конце. */
  const fromSheet = (pop: Exclude<OpenPop, null>) => () => {
    setSheetOpen(false);
    togglePop(pop);
  };
  const sheetActions: { label: string; danger: boolean; run: () => void; href?: string }[] = [];
  if (abilities.warn)
    sheetActions.push({
      label: 'Предупредить',
      danger: false,
      run: () => {
        setSheetOpen(false);
        void openWarn();
      },
    });
  if (banLine && canUnban)
    sheetActions.push({ label: 'Разбанить…', danger: false, run: fromSheet('unban') });
  if (steamHref)
    sheetActions.push({
      label: 'Открыть в Steam',
      danger: false,
      href: steamHref,
      run: () => setSheetOpen(false),
    });
  sheetActions.push({
    label: linkCopied ? 'Ссылка скопирована' : 'Копировать ссылку на профиль',
    danger: false,
    run: () => void copyLink(),
  });
  if (!banLine && abilities.ban && banTerms.length > 0)
    sheetActions.push({ label: 'Забанить…', danger: true, run: fromSheet('ban') });
  if (canBanNick)
    sheetActions.push({ label: 'Забанить ник…', danger: true, run: fromSheet('nick') });
  const firstDanger = sheetActions.findIndex((action) => action.danger);

  const dash = (value: string | null) => value ?? '—';

  return (
    <header className={s.top}>
      {back ? (
        <Link
          href={back.href}
          aria-label={back.label}
          className="grid h-7 w-7 shrink-0 place-items-center self-start rounded-ctl text-ink-2 no-underline transition-colors hover:bg-raised hover:text-ink pointer-coarse:size-10"
        >
          <span aria-hidden>←</span>
        </Link>
      ) : null}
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
          <h1 className={s.name} title={name}>
            {/* Ник — текст, не ссылка (макет, review-pkg4 RB1): путь в Steam — в «⋯» и в «Идентификаторах». */}
            {name}
          </h1>
          {badges}
        </div>
        {steamId64 ? (
          // SteamID64 второй строкой под ником: ⧉ по наведению, тап на таче, тост (§2.C, §4b.7).
          <PlayerIdLine value={steamId64} />
        ) : null}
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
        {canMessage ? (
          <button className={s.b} type="button" onClick={() => setDmOpen(true)}>
            Сообщение
          </button>
        ) : null}
        {abilities.warn && !compact ? (
          <button className={s.b} type="button" onClick={() => void openWarn()}>
            Предупредить
          </button>
        ) : null}
        {abilities.kick ? (
          <div className={s.pw}>
            <button
              className={s.b}
              type="button"
              aria-haspopup="dialog"
              aria-expanded={openPop === 'kick'}
              onClick={() => togglePop('kick')}
            >
              Кикнуть
            </button>
            {openPop === 'kick' ? (
              <ConfirmPopover
                title={`Кикнуть ${name}?`}
                error={popError}
                busy={busy}
                confirmLabel="Кикнуть"
                confirmClass={s.bPri ?? ''}
                onCancel={() => setOpenPop(null)}
                onConfirm={confirmKick}
              >
                <p className={s.nil} style={{ margin: '-4px 0 0' }}>
                  Уже выдано киков: {summary.data?.kick?.total ?? '—'}
                </p>
                {reasonField('Причина', true)}
              </ConfirmPopover>
            ) : null}
          </div>
        ) : null}
        {banLine ? (
          canUnban ? (
            <div className={s.pw}>
              {compact ? null : (
                <button
                  className={s.b}
                  type="button"
                  aria-haspopup="dialog"
                  aria-expanded={openPop === 'unban'}
                  onClick={() => togglePop('unban')}
                >
                  Разбанить
                </button>
              )}
              {openPop === 'unban' ? (
                <ConfirmPopover
                  title={`Разбанить ${name}?`}
                  error={popError}
                  busy={busy}
                  confirmLabel="Разбанить"
                  confirmClass={s.bPri ?? ''}
                  onCancel={() => setOpenPop(null)}
                  onConfirm={confirmUnban}
                >
                  {reasonField('Причина', false)}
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
                </ConfirmPopover>
              ) : null}
            </div>
          ) : null
        ) : abilities.ban && banTerms.length > 0 ? (
          <div className={s.pw}>
            {compact ? null : (
              <button
                className={`${s.b} ${s.bDangerOutline}`}
                type="button"
                aria-haspopup="dialog"
                aria-expanded={openPop === 'ban'}
                onClick={() => togglePop('ban')}
              >
                Забанить
              </button>
            )}
            {openPop === 'ban' ? (
              <ConfirmPopover
                title={`Забанить ${name}`}
                error={popError}
                busy={busy}
                confirmLabel="Забанить"
                confirmClass={s.bDanger ?? ''}
                onCancel={() => setOpenPop(null)}
                onConfirm={confirmBan}
              >
                <div className={s.fld}>
                  <label htmlFor={termId}>Срок</label>
                  <span className={s.sel} style={{ width: '100%' }}>
                    <select
                      id={termId}
                      className={s.in}
                      value={banTerm}
                      onChange={(event) => setBanTerm(event.target.value)}
                    >
                      {banTerms.map((term) => (
                        <option key={term.value} value={term.value}>
                          {term.label}
                        </option>
                      ))}
                    </select>
                    <ChevronIcon />
                  </span>
                </div>
                {reasonField('Причина', false)}
              </ConfirmPopover>
            ) : null}
          </div>
        ) : null}
        <div className={s.pw}>
          <button
            className={`${s.b} ${s.bIcon}`}
            type="button"
            aria-haspopup={compact ? 'dialog' : 'menu'}
            aria-expanded={compact ? sheetOpen : openPop === 'more' || openPop === 'nick'}
            aria-label="Ещё действия"
            onClick={() => {
              if (!compact) {
                togglePop('more');
                return;
              }
              setOpenPop(null);
              setSheetOpen(true);
            }}
          >
            <DotsGlyph />
          </button>
          {openPop === 'more' ? (
            <div className={`${s.pop} ${s.popMenu}`} role="menu" aria-label="Ещё действия">
              {steamHref ? (
                <a
                  className={s.mi}
                  role="menuitem"
                  href={steamHref}
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={() => setOpenPop(null)}
                >
                  Открыть в Steam
                  <ExternalGlyph />
                  <span className={s.sr}> — откроется в новой вкладке</span>
                </a>
              ) : null}
              <button
                className={s.mi}
                type="button"
                role="menuitem"
                onClick={() => void copyLink()}
              >
                {linkCopied ? 'Ссылка скопирована' : 'Копировать ссылку на профиль'}
              </button>
              {/* Карающее — последним (§1.2), как в мобильном Drawer. */}
              {canBanNick ? <hr className={s.miSep} /> : null}
              {canBanNick ? (
                <button
                  className={`${s.mi} ${s.miDanger}`}
                  type="button"
                  role="menuitem"
                  onClick={() => togglePop('nick')}
                >
                  Забанить ник…
                </button>
              ) : null}
            </div>
          ) : null}
          {compact ? (
            <Drawer open={sheetOpen} onOpenChange={setSheetOpen}>
              <DrawerContent>
                <DrawerHeader>
                  <DrawerTitle>{name}</DrawerTitle>
                </DrawerHeader>
                <div className="flex flex-col px-2">
                  {sheetActions.map((action, index) => {
                    const itemClass = `flex h-11 items-center gap-2 rounded-ctl px-3 text-left text-sm no-underline hover:bg-raised ${
                      action.danger ? 'text-crit-ink' : 'text-ink'
                    } ${action.danger && index === firstDanger && index > 0 ? 'mt-1 border-t border-line pt-1' : ''}`;
                    return action.href ? (
                      <a
                        key={action.label}
                        className={itemClass}
                        href={action.href}
                        target="_blank"
                        rel="noopener noreferrer"
                        onClick={action.run}
                      >
                        {action.label}
                        <ExternalGlyph />
                        <span className={s.sr}> — откроется в новой вкладке</span>
                      </a>
                    ) : (
                      <button
                        key={action.label}
                        type="button"
                        className={itemClass}
                        onClick={action.run}
                      >
                        {action.label}
                      </button>
                    );
                  })}
                </div>
                <DrawerFooter>
                  <DrawerClose className="h-10 rounded-ctl border border-line-2 text-sm text-ink">
                    Отмена
                  </DrawerClose>
                </DrawerFooter>
              </DrawerContent>
            </Drawer>
          ) : null}
          {openPop === 'nick' ? (
            <ConfirmPopover
              title={`Забанить ник «${name}»?`}
              error={popError}
              busy={busy}
              confirmLabel="Забанить ник"
              confirmClass={s.bDanger ?? ''}
              onCancel={() => setOpenPop(null)}
              onConfirm={confirmNickBan}
            >
              {reasonField('Причина', true)}
            </ConfirmPopover>
          ) : null}
        </div>
        {note ? (
          <output className={`${s.actionNote}${note.bad ? ` ${s.bad}` : ''}`}>{note.text}</output>
        ) : null}
      </div>
      {warnDialog ? (
        <QuickModerationDialog
          serverId={warnDialog.serverId}
          {...(warnDialog.serverName ? { serverName: warnDialog.serverName } : {})}
          request={{ action: 'warn', target: { playerId, name } } satisfies QuickRequest}
          permissions={permissions}
          onClose={() => setWarnDialog(null)}
          onApplied={() => {
            invalidateReadCache(`/api/v1/players/${playerId}`);
            setWarnDialog(null);
            onModerationChanged();
          }}
        />
      ) : null}
      {canMessage ? (
        <DirectMessageModal
          target={dmOpen ? { serverId: null, playerId, playerName: name } : null}
          onOpenChange={setDmOpen}
        />
      ) : null}
    </header>
  );
}
