'use client';

import { type ReactNode, useEffect, useId, useRef, useState } from 'react';
import { banLengthMinutes } from '@/components/BanLengthField';
import { bulkItemError } from '@/components/BulkModerationModal';
import { DirectMessageModal } from '@/components/DirectMessageModal';
import {
  Drawer,
  DrawerClose,
  DrawerContent,
  DrawerFooter,
  DrawerHeader,
  DrawerTitle,
} from '@/components/shadcn/drawer';
import { DetailHeader } from '@/components/templates';
import { Button, IconButton, Menu, type MenuItem, Select, TextInput } from '@/components/ui';
import type { ButtonVariant } from '@/components/ui/Button';
import { ApiError, apiFetch } from '@/lib/api';
import { bulkModerate } from '@/lib/data/moderation';
import { describeLoadError } from '@/lib/load-error';
import { triggerPermach } from '@/lib/permach';
import { invalidateReadCache } from '@/lib/read-cache';
import { useMediaQuery } from '@/lib/use-media-query';
import { describeUnbanError, sendUnban } from '../../servers/[id]/player-card-helpers';
import {
  QuickModerationDialog,
  type QuickRequest,
  quickAbilities,
} from '../../servers/[id]/QuickModerationDialog';
import { SELF_ACTION_HINT } from '../../servers/[id]/quick-abilities';
import { AvatarPlaceholder, DotsGlyph, ExternalGlyph } from './profile-icons';

/** Header numbers; `null` renders as `—` (no data, or no right to see it). */
export interface ProfileHeaderStats {
  firstSeenLabel: string;
  matches: number | null;
  serverHoursLabel: string;
  kd: number | null;
}

type OpenPop = 'nick' | 'kick' | 'ban' | 'unban' | null;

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
 * действия — в `Drawer` снизу.
 */
const COMPACT_HEADER = '(max-width: 999px)';

const OFFLINE_TEXT = 'Игрок сейчас оффлайн — действие через RCON недоступно.';

const FIELD_LABEL = 'mb-1 block text-xs text-ink-3';

/** Confirmation popover under its button: a title, fields, «Отмена» and the confirm button. */
function ConfirmPopover({
  title,
  children,
  error,
  busy,
  confirmLabel,
  confirmVariant,
  onCancel,
  onConfirm,
}: {
  title: string;
  children?: ReactNode;
  error: string | null;
  busy: boolean;
  confirmLabel: string;
  confirmVariant: ButtonVariant;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const titleId = useId();
  return (
    <div
      role="dialog"
      aria-labelledby={titleId}
      className="absolute right-0 top-full z-30 mt-1 w-72 max-w-[calc(100vw-2rem)] space-y-3 rounded-card border border-line-2 bg-surface p-3 shadow-lg"
    >
      <h2 id={titleId} className="text-[13px] font-medium text-ink">
        {title}
      </h2>
      {children}
      {error ? <span className="block text-xs text-crit-ink">{error}</span> : null}
      <div className="flex justify-end gap-2">
        <Button onClick={onCancel}>Отмена</Button>
        <Button variant={confirmVariant} disabled={busy} onClick={onConfirm}>
          {confirmLabel}
        </Button>
      </div>
    </div>
  );
}

/**
 * Header of the player profile (the design system's detail header): back arrow, avatar, the name
 * with role and «в игре» badges, one mono line of facts, the red ban line while a ban binds, and
 * the moderation buttons. «Забанить ник», «Кикнуть» and «Забанить» open confirmation popovers: the
 * nick ban adds an exact `banned_name_rules` row, kick and ban go over RCON
 * (`POST /api/v1/moderation/bulk` with one target) to the server of the player's open session.
 * «Предупредить» opens {@link QuickModerationDialog}, whose message the player reads. «Разбанить»
 * replaces «Забанить» while a ban binds and reverts it through the shared unban flow.
 */
export function ProfileHeader({
  playerId,
  name,
  steamId64,
  onlineServerId,
  avatarUrl,
  stats,
  banLine,
  permissions,
  canBanNick,
  canUnban,
  canMessage = false,
  selfPlayerId = null,
  onModerationChanged,
  badges,
  back,
}: {
  playerId: string;
  name: string;
  steamId64: string | null;
  /** Server the player is online on now (`PlayerProfile.online_servers[0]`); `null` offline. */
  onlineServerId: string | null;
  avatarUrl: string | null;
  stats: ProfileHeaderStats;
  /** Active ban summary, or `null` when no ban binds. */
  banLine: { text: string; banId: number } | null;
  /** Panel keys from `GET /api/v1/me` (`mod:warn`, `mod:kick`, `mod:ban_*`). */
  permissions: readonly string[];
  canBanNick: boolean;
  canUnban: boolean;
  /**
   * «Сообщение» (§2.C): то же адресное `AdminWarn`, что и в живом составе (`DirectMessageModal`);
   * сервер выбирается в самой модалке. Нужны `server:message` и игровое право `chat`.
   */
  canMessage?: boolean;
  /** `GET /api/v1/me` `player_id`: warn, kick, ban and nick ban are disabled on the operator's own profile. */
  selfPlayerId?: string | null;
  /** Called after any moderation change so the page reloads the journal. */
  onModerationChanged: () => void;
  /** Бейджи рядом с ником: роль игрока и «в игре» (§2.C, review-pkg4 W5). */
  badges?: ReactNode;
  /** «←» к списку, как у деталей матча, клана и архива (§1.2: «← на вложенных страницах»). */
  back?: { href: string; label: string };
}) {
  const abilities = quickAbilities(permissions);
  const isSelf = selfPlayerId !== null && selfPlayerId === playerId;
  const selfProps = isSelf ? ({ disabled: true, title: SELF_ACTION_HINT } as const) : {};
  const banTerms = BAN_TERMS.filter((term) =>
    permissions.includes(term.permanent ? 'mod:ban_perm' : 'mod:ban_temp'),
  );
  const [openPop, setOpenPop] = useState<OpenPop>(null);
  const [menuOpen, setMenuOpen] = useState(false);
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
  const actionsRef = useRef<HTMLDivElement>(null);
  const reasonId = useId();
  const termId = useId();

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
    setMenuOpen(false);
    setOpenPop(openPop === pop ? null : pop);
  }

  /** The server of the player's open session, or an error text for the popover. */
  function sessionServer(): { serverId: string; serverName: string | null } | { error: string } {
    return onlineServerId
      ? { serverId: onlineServerId, serverName: null }
      : { error: OFFLINE_TEXT };
  }

  /**
   * Kick or ban over RCON (`POST /moderation/bulk`, one target by `players.id` on the server the
   * player is on); returns the error text, or `null` once the API applied it.
   */
  async function applyOnServer(
    action: 'kick' | 'ban',
    text: string,
    banLength: string,
  ): Promise<string | null> {
    const server = sessionServer();
    if ('error' in server) return server.error;
    invalidateReadCache();
    try {
      const body = await bulkModerate({
        action,
        text,
        targets: [{ serverId: server.serverId, player: playerId }],
        durationMinutes: action === 'ban' ? banLengthMinutes(banLength) : null,
      });
      const item = body.items[0];
      if (!item) return 'Некорректный ответ сервера';
      return item.ok ? null : bulkItemError(item);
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
      return applyOnServer('kick', reason.trim() || KICK_DEFAULT_REASON, '0');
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
        // `CreateNameRule` (moderation/types.rs:391) denies unknown fields.
        await apiFetch('/api/v1/banned-names', {
          method: 'POST',
          json: {
            mode: 'exact',
            pattern: name,
            action: 'kick',
            kick_message: reason.trim() || null,
            enabled: true,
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
    const server = sessionServer();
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
    void run(async () => {
      try {
        await sendUnban(banLine.banId, text);
        invalidateReadCache('/api/v1/bans?');
        return null;
      } catch (err) {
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
    <div>
      <label htmlFor={reasonId} className={FIELD_LABEL}>
        {label}
        {optional ? <span className="text-ink-4"> (необязательно)</span> : null}
      </label>
      <TextInput
        id={reasonId}
        value={reason}
        invalid={Boolean(popError) && !optional}
        onChange={(event) => setReason(event.target.value)}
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
  const sheetActions: {
    label: string;
    danger: boolean;
    run: () => void;
    href?: string;
    disabled?: boolean;
  }[] = [];
  if (abilities.warn)
    sheetActions.push({
      label: 'Предупредить',
      danger: false,
      disabled: isSelf,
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
    sheetActions.push({
      label: 'Забанить…',
      danger: true,
      disabled: isSelf,
      run: fromSheet('ban'),
    });
  if (canBanNick)
    sheetActions.push({
      label: 'Забанить ник…',
      danger: true,
      disabled: isSelf,
      run: fromSheet('nick'),
    });
  const firstDanger = sheetActions.findIndex((action) => action.danger);

  /** «⋯» on desktop: the same items as the Drawer, the punitive one last (§1.2). */
  const menuItems: MenuItem[] = [];
  if (steamHref) {
    menuItems.push({
      kind: 'action',
      label: 'Открыть в Steam',
      onSelect: () => {
        window.open(steamHref, '_blank', 'noopener,noreferrer');
      },
    });
  }
  menuItems.push({
    kind: 'action',
    label: linkCopied ? 'Ссылка скопирована' : 'Копировать ссылку на профиль',
    onSelect: () => void copyLink(),
  });
  if (canBanNick) {
    menuItems.push({ kind: 'separator' });
    menuItems.push({
      kind: 'action',
      label: 'Забанить ник…',
      tone: 'destructive',
      disabled: isSelf,
      onSelect: () => togglePop('nick'),
    });
  }

  const dash = (value: string | null) => value ?? '—';
  const fact = (label: string, value: string) => (
    <span key={label}>
      <span className="font-sans">{label}</span> <b className="font-normal text-ink-2">{value}</b>
    </span>
  );

  const avatar = avatarUrl ? (
    // biome-ignore lint/performance/noImgElement: avatar_url is a stored external Steam URL, not optimizable by next/image
    <img
      data-testid="player-avatar"
      className="size-10 rounded-card border border-line bg-raised object-cover"
      src={avatarUrl}
      alt="Аватар игрока"
    />
  ) : (
    <span
      data-testid="player-avatar"
      aria-hidden="true"
      className="grid size-10 place-items-center rounded-card border border-line bg-raised text-ink-3"
    >
      <AvatarPlaceholder />
    </span>
  );

  return (
    <>
      <DetailHeader
        title={<span title={name}>{name}</span>}
        {...(back ? { backHref: back.href, backLabel: back.label } : {})}
        avatar={avatar}
        badges={badges}
        meta={
          <>
            {steamId64 ? <span className="text-ink-2">{steamId64}</span> : null}
            {fact('Первый визит', stats.firstSeenLabel)}
            {fact('Матчей всего', dash(stats.matches === null ? null : String(stats.matches)))}
            {fact('На сервере', stats.serverHoursLabel)}
            {fact('К/Д', dash(stats.kd === null ? null : stats.kd.toFixed(2)))}
            {banLine ? (
              <output className="flex basis-full items-center gap-2 font-sans text-[13px] font-medium text-crit-ink">
                <i aria-hidden="true" className="size-1.5 rounded-full bg-crit" />
                <span>{banLine.text}</span>
              </output>
            ) : null}
          </>
        }
        actions={
          <div ref={actionsRef} className="flex flex-wrap items-center gap-2">
            {canMessage ? <Button onClick={() => setDmOpen(true)}>Сообщение</Button> : null}
            {abilities.warn && !compact ? (
              <Button {...selfProps} onClick={() => void openWarn()}>
                Предупредить
              </Button>
            ) : null}
            {abilities.kick ? (
              <div className="relative">
                <Button
                  aria-haspopup="dialog"
                  aria-expanded={openPop === 'kick'}
                  {...selfProps}
                  onClick={() => togglePop('kick')}
                >
                  Кикнуть
                </Button>
                {openPop === 'kick' ? (
                  <ConfirmPopover
                    title={`Кикнуть ${name}?`}
                    error={popError}
                    busy={busy}
                    confirmLabel="Кикнуть"
                    confirmVariant="primary"
                    onCancel={() => setOpenPop(null)}
                    onConfirm={confirmKick}
                  >
                    {reasonField('Причина', true)}
                  </ConfirmPopover>
                ) : null}
              </div>
            ) : null}
            {banLine ? (
              canUnban ? (
                <div className="relative">
                  {compact ? null : (
                    <Button
                      aria-haspopup="dialog"
                      aria-expanded={openPop === 'unban'}
                      onClick={() => togglePop('unban')}
                    >
                      Разбанить
                    </Button>
                  )}
                  {openPop === 'unban' ? (
                    <ConfirmPopover
                      title={`Разбанить ${name}?`}
                      error={popError}
                      busy={busy}
                      confirmLabel="Разбанить"
                      confirmVariant="primary"
                      onCancel={() => setOpenPop(null)}
                      onConfirm={confirmUnban}
                    >
                      {reasonField('Причина', false)}
                    </ConfirmPopover>
                  ) : null}
                </div>
              ) : null
            ) : abilities.ban && banTerms.length > 0 ? (
              <div className="relative">
                {compact ? null : (
                  <Button
                    aria-haspopup="dialog"
                    aria-expanded={openPop === 'ban'}
                    {...selfProps}
                    onClick={() => togglePop('ban')}
                  >
                    Забанить
                  </Button>
                )}
                {openPop === 'ban' ? (
                  <ConfirmPopover
                    title={`Забанить ${name}`}
                    error={popError}
                    busy={busy}
                    confirmLabel="Забанить"
                    confirmVariant="destructive"
                    onCancel={() => setOpenPop(null)}
                    onConfirm={confirmBan}
                  >
                    <div>
                      <label htmlFor={termId} className={FIELD_LABEL}>
                        Срок
                      </label>
                      <Select
                        id={termId}
                        value={banTerm}
                        onChange={(event) => setBanTerm(event.target.value)}
                      >
                        {banTerms.map((term) => (
                          <option key={term.value} value={term.value}>
                            {term.label}
                          </option>
                        ))}
                      </Select>
                    </div>
                    {reasonField('Причина', false)}
                  </ConfirmPopover>
                ) : null}
              </div>
            ) : null}
            <div className="relative">
              {compact ? (
                <IconButton
                  icon={<DotsGlyph />}
                  label="Ещё действия"
                  aria-haspopup="dialog"
                  aria-expanded={sheetOpen}
                  className="border border-line-2"
                  onClick={() => {
                    setOpenPop(null);
                    setSheetOpen(true);
                  }}
                />
              ) : (
                <Menu
                  trigger={{
                    label: <DotsGlyph />,
                    ariaLabel: 'Ещё действия',
                    title: 'Ещё действия',
                    className:
                      'grid size-8 place-items-center rounded-ctl border border-line-2 text-ink-2 transition-colors hover:bg-raised hover:text-ink',
                  }}
                  items={menuItems}
                  open={menuOpen}
                  onOpenChange={(next) => {
                    if (next) setOpenPop(null);
                    setMenuOpen(next);
                  }}
                  align="end"
                />
              )}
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
                            <span className="sr-only"> — откроется в новой вкладке</span>
                          </a>
                        ) : (
                          <button
                            key={action.label}
                            type="button"
                            className={itemClass}
                            disabled={action.disabled === true}
                            title={action.disabled ? SELF_ACTION_HINT : undefined}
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
                  confirmVariant="destructive"
                  onCancel={() => setOpenPop(null)}
                  onConfirm={confirmNickBan}
                >
                  {reasonField('Причина', true)}
                </ConfirmPopover>
              ) : null}
            </div>
            {note ? (
              <output
                className={`w-full text-right text-xs md:order-last ${note.bad ? 'text-crit-ink' : 'text-ink-3'}`}
              >
                {note.text}
              </output>
            ) : null}
          </div>
        }
      />
      {warnDialog ? (
        <QuickModerationDialog
          serverId={warnDialog.serverId}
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
    </>
  );
}
