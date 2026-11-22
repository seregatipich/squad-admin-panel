'use client';
import type { PlayerSearchHit, PlayerSearchResponse } from '@squad/shared-types';
import { useEffect, useId, useMemo, useState } from 'react';
import { RoleBadge } from '@/components/RoleBadge';
import { RoleColorDot } from '@/components/RoleColorDot';
import { RoleExpiryDateField } from '@/components/RoleExpiryDateField';
import { EntitySheet } from '@/components/templates';
import { InlineBanner, SegmentedControl, Textarea, TextInput } from '@/components/ui';
import { CloseIcon, LockIcon } from '@/components/ui/icons';
import { ApiError, apiFetch, apiResult } from '@/lib/api';
import { describeHttpStatus, describeLoadError } from '@/lib/load-error';
import { buildRoleAssignPayload, formatRoleExpiryLabel } from '@/lib/role-expiry';
import { type QuickDuration, quickExpiryDate, type RoleInfo } from './player-roles';

export const ROLE_ERROR_MESSAGES: Record<string, string> = {
  forbidden: 'Недостаточно прав для изменения ролей.',
  role_not_found: 'Такой роли больше нет.',
  player_not_found: 'Игрок не найден.',
  owner_assignment_forbidden: 'Роль Owner нельзя выдать через панель.',
  cannot_change_own_role: 'Нельзя менять собственную роль.',
  role_exceeds_actor_permissions: 'Эта роль шире ваших прав — выдать её нельзя.',
  target_outranks_actor: 'У игрока права выше ваших — менять его роль нельзя.',
  role_expiry_must_be_future: 'Срок действия роли должен быть в будущем.',
};

export function describeRoleError(code: string | undefined, status: number): string {
  return (code && ROLE_ERROR_MESSAGES[code]) || describeHttpStatus(status);
}

/** Longest `q` the users and players endpoints accept. */
export const SEARCH_QUERY_MAX = 64;

/**
 * Trims a search text and cuts it to what the API accepts, so a long paste
 * does not turn every request into a 400. A cut never leaves half of a
 * surrogate pair behind.
 */
export function capSearchQuery(text: string): string {
  return text
    .trim()
    .slice(0, SEARCH_QUERY_MAX)
    .replace(/[\uD800-\uDBFF]$/, '');
}

/** Игрок, которому выдают роль: из поиска или из строки списка («Назначить другую роль…»). */
export interface AssignTarget {
  id: string;
  canonical_name: string;
  steam_id64: string | null;
}

const DURATIONS: { value: QuickDuration; label: string }[] = [
  { value: 'forever', label: 'Бессрочно' },
  { value: '7', label: '7 дн.' },
  { value: '30', label: '30 дн.' },
  { value: 'date', label: 'Дата…' },
];

/** 2.6.4 — Owner через панель не выдаётся: только первый вход или правка в базе. */
function isOwner(role: RoleInfo): boolean {
  return role.is_system_role && role.name === 'Owner';
}

/**
 * «Назначить роль» (спека редизайна §2.F): `Sheet` справа на desktop, `Drawer` на телефоне.
 * Игрок — поиск с подсказками; роль — сетка карточек с точкой цвета, Owner виден, но
 * недоступен; срок — «Бессрочно / 7 дн. / 30 дн. / Дата…» поверх того же календаря (это только
 * способ ввести дату, запрос прежний); комментарий — как раньше.
 */
export function AssignRoleSheet({
  initialPlayer,
  knownRoles,
  onClose,
  onAssigned,
}: {
  initialPlayer: AssignTarget | null;
  /** Текущая роль игроков из уже загруженного списка — бейджем в подсказках поиска (§2.F). */
  knownRoles?: ReadonlyMap<string, { name: string; color: string }>;
  onClose: () => void;
  onAssigned: () => void;
}) {
  const uid = useId();
  const playerInputId = `${uid}-player`;
  const roleLabelId = `${uid}-role`;
  const durationLabelId = `${uid}-duration`;
  const expiresInputId = `${uid}-expires`;
  const commentInputId = `${uid}-comment`;
  const [q, setQ] = useState('');
  const [hits, setHits] = useState<PlayerSearchHit[]>([]);
  const [picked, setPicked] = useState<AssignTarget | null>(initialPlayer);
  const [roles, setRoles] = useState<RoleInfo[] | null>(null);
  const [roleId, setRoleId] = useState('');
  const [duration, setDuration] = useState<QuickDuration>('forever');
  const [pickedDate, setPickedDate] = useState('');
  const [comment, setComment] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [searchError, setSearchError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    apiFetch<unknown>('/api/v1/roles')
      .then((body) => {
        if (cancelled) return;
        if (!Array.isArray(body)) throw new Error('unexpected response');
        setRoles(body as RoleInfo[]);
      })
      .catch((e) => {
        if (cancelled) return;
        setErr(
          e instanceof ApiError && e.status === 403
            ? 'Не удалось загрузить список ролей: нет права просмотра ролей.'
            : `Не удалось загрузить список ролей: ${describeLoadError(e)}`,
        );
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    const needle = capSearchQuery(q);
    setSearchError(null);
    if (!needle) {
      setHits([]);
      return;
    }
    const controller = new AbortController();
    const t = setTimeout(async () => {
      try {
        const body = await apiFetch<PlayerSearchResponse>(
          `/api/v1/players?q=${encodeURIComponent(needle)}`,
          { signal: controller.signal },
        );
        setHits(body.items.slice(0, 20));
      } catch (e) {
        // Aborted by a newer query: the newer request reports its own outcome.
        if (controller.signal.aborted) return;
        setHits([]);
        setSearchError(
          e instanceof ApiError && e.status === 403
            ? 'Нет права просмотра игроков: поиск недоступен.'
            : `Не удалось найти игроков. ${describeLoadError(e)}`,
        );
      }
    }, 250);
    return () => {
      clearTimeout(t);
      controller.abort();
    };
  }, [q]);

  const roleList = useMemo(() => roles ?? [], [roles]);
  const role = roleList.find((r) => r.id === roleId && !isOwner(r)) ?? null;

  /** Дата окончания `YYYY-MM-DD` или '' — бессрочно; дальше путь тот же, что у календаря. */
  const expiryDate =
    duration === 'forever'
      ? ''
      : duration === 'date'
        ? pickedDate
        : quickExpiryDate(Number(duration));
  let expirySummary = 'Без срока: роль останется, пока её не снимут.';
  let expiryTitle: string | undefined;
  if (expiryDate) {
    try {
      // Дата — через точки, как везде в панели (§1.2); что роль действует до конца дня по UTC —
      // в подсказке (W3 ревью пакета 2). Сам срок считается как раньше.
      expiryTitle = formatRoleExpiryLabel(buildRoleAssignPayload('x', expiryDate, '').expires_at);
      const [year, month, day] = expiryDate.split('-');
      expirySummary = `До ${day}.${month}.${year} включительно`;
    } catch {
      expirySummary = 'Некорректная дата';
    }
  } else if (duration === 'date') {
    expirySummary = 'Выберите дату окончания.';
  }

  async function assign() {
    if (!picked || !role) return;
    setBusy(true);
    setErr(null);
    try {
      const r = await apiResult<void>(`/api/v1/players/${picked.id}/role`, {
        method: 'PUT',
        json: buildRoleAssignPayload(role.id, expiryDate, comment),
        discardBody: true,
      });
      if (!r.ok) {
        const e = r.error.jsonBody<{ error?: string }>() ?? {};
        setErr(describeRoleError(e.error, r.error.status));
        return;
      }
      onAssigned();
    } catch {
      setErr(describeLoadError(null));
    } finally {
      setBusy(false);
    }
  }

  return (
    <EntitySheet
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
      // Внутри набранный поиск, выбранная роль и комментарий: случайный Escape или щелчок мимо
      // стёр бы работу без единого вопроса. Закрывают «Отмена» и ✕.
      dismissible={false}
      title="Назначить роль"
      description="Роль заменит текущую роль игрока."
      submitLabel={role ? `Назначить ${role.name}` : 'Назначить'}
      cancelLabel="Отмена"
      onSubmit={() => void assign()}
      submitting={busy}
      submitDisabled={!picked || !role || (duration === 'date' && !pickedDate)}
    >
      {err ? (
        <InlineBanner tone="crit" title="Не удалось назначить роль" description={err} />
      ) : null}

      <div className="space-y-1.5">
        <label htmlFor={playerInputId} className="block text-xs font-medium text-ink-2">
          Игрок
        </label>
        {picked ? (
          <div className="flex h-9 items-center gap-2 rounded-ctl border border-line-2 bg-surface px-2.5 pointer-coarse:h-10">
            <span className="min-w-0 truncate text-[13px] font-medium text-ink">
              {picked.canonical_name}
            </span>
            {picked.steam_id64 ? (
              <span className="truncate font-mono text-[11px] text-ink-3">{picked.steam_id64}</span>
            ) : null}
            <button
              type="button"
              aria-label="Выбрать другого игрока"
              title="Выбрать другого игрока"
              onClick={() => {
                setPicked(null);
                setQ('');
              }}
              className="ml-auto grid size-6 shrink-0 place-items-center rounded-ctl text-ink-3 hover:bg-raised hover:text-ink pointer-coarse:-my-2 pointer-coarse:size-10"
            >
              <CloseIcon aria-hidden className="size-3.5" />
            </button>
          </div>
        ) : (
          <TextInput
            id={playerInputId}
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="ник или SteamID64"
            autoComplete="off"
          />
        )}
        {searchError ? <p className="text-xs text-crit">{searchError}</p> : null}
        {hits.length > 0 && !picked ? (
          <ul className="max-h-48 divide-y divide-line overflow-auto rounded-ctl border border-line">
            {hits.map((h) => (
              <li key={h.id}>
                <button
                  type="button"
                  onClick={() => {
                    setPicked({
                      id: h.id,
                      canonical_name: h.canonical_name,
                      steam_id64: h.steam_id64,
                    });
                    setHits([]);
                    setQ(h.canonical_name);
                  }}
                  className="flex min-h-9 w-full items-center gap-2 px-2.5 py-1 text-left text-xs transition-colors duration-150 hover:bg-raised pointer-coarse:min-h-10"
                >
                  {/* Ник, под ним ID mono ink-3; справа — текущая роль, если она известна (§2.F, W2). */}
                  <span className="grid min-w-0 flex-1">
                    <span className="truncate font-medium text-ink">{h.canonical_name}</span>
                    {h.steam_id64 ? (
                      <span className="truncate font-mono text-2xs text-ink-3">{h.steam_id64}</span>
                    ) : null}
                  </span>
                  {knownRoles?.get(h.id) ? (
                    <RoleBadge
                      name={knownRoles.get(h.id)?.name ?? ''}
                      color={knownRoles.get(h.id)?.color ?? 'neutral'}
                    />
                  ) : null}
                </button>
              </li>
            ))}
          </ul>
        ) : null}
      </div>

      <div className="space-y-1.5">
        <p id={roleLabelId} className="text-xs font-medium text-ink-2">
          Роль
        </p>
        <fieldset aria-labelledby={roleLabelId} className="grid grid-cols-2 gap-2">
          {roleList.map((r) => {
            const owner = isOwner(r);
            const checked = r.id === roleId && !owner;
            return (
              <label
                key={r.id}
                title={owner ? 'Owner через панель не выдаётся' : undefined}
                className={`flex h-9 min-w-0 items-center gap-2 rounded-ctl border px-2.5 text-[13px] transition-colors duration-150 has-focus-visible:ring-2 has-focus-visible:ring-accent pointer-coarse:h-10 ${
                  owner
                    ? 'cursor-not-allowed border-line text-ink-4'
                    : checked
                      ? 'cursor-pointer border-accent bg-accent/10 text-ink'
                      : 'cursor-pointer border-line-2 text-ink-2 hover:bg-raised hover:text-ink'
                }`}
              >
                <input
                  type="radio"
                  name={`${uid}-role-choice`}
                  value={r.id}
                  checked={checked}
                  disabled={owner}
                  onChange={() => setRoleId(r.id)}
                  className="sr-only"
                />
                <RoleColorDot color={r.color} size="sm" />
                <span className="min-w-0 flex-1 truncate">{r.name}</span>
                {owner ? <LockIcon className="size-3.5 shrink-0" /> : null}
              </label>
            );
          })}
        </fieldset>
        {roleList.some(isOwner) ? (
          <p className="text-xs text-ink-3">Owner через панель не выдаётся.</p>
        ) : null}
      </div>

      <div className="space-y-1.5">
        <p id={durationLabelId} className="text-xs font-medium text-ink-2">
          Срок действия
        </p>
        <SegmentedControl
          ariaLabel="Срок действия"
          fill
          items={DURATIONS}
          value={duration}
          onChange={(value) => setDuration(value as QuickDuration)}
        />
        {duration === 'date' ? (
          <RoleExpiryDateField id={expiresInputId} value={pickedDate} onChange={setPickedDate} />
        ) : null}
        <p className="text-xs text-ink-3" aria-live="polite" title={expiryTitle}>
          {expirySummary}
        </p>
      </div>

      <div className="space-y-1.5">
        <label htmlFor={commentInputId} className="block text-xs font-medium text-ink-2">
          Комментарий <span className="font-normal text-ink-4">· необязательно</span>
        </label>
        <Textarea
          id={commentInputId}
          value={comment}
          onChange={(e) => setComment(e.target.value)}
          maxLength={512}
          rows={3}
          placeholder="Например: VIP по заявке"
          aria-describedby={`${commentInputId}-hint`}
        />
        <p id={`${commentInputId}-hint`} className="text-xs text-ink-3">
          Причина выдачи видна другим администраторам в карточке игрока и списках.
        </p>
      </div>
    </EntitySheet>
  );
}
