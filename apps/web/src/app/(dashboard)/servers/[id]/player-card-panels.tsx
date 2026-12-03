'use client';
import { useEffect, useState } from 'react';
import { GameAssetIcon } from '@/components/GameAssetIcon';
import { Button, DateTime, Select, Skeleton, Spinner, Switch } from '@/components/ui';
import { apiFetch } from '@/lib/api';
import { COMBAT_MAX_LIMIT, type CombatTab, combatTabRows } from '@/lib/data/combat';
import type { ChatDto, CombatEventDto } from '@/lib/data/dto';
import { playerNames } from '@/lib/data/players';
import { type PlayerId, parsePlayerId } from '@/lib/ids';
import { describeLoadError } from '@/lib/load-error';
import { useCachedResource } from '@/lib/use-polled-resource';
import { playerChatPath } from './player-card-prefetch';

/**
 * Вкладки карточки игрока: каждая лениво грузит свой узкий список (чат,
 * боевые события, заходы, журнал наказаний) и живёт отдельно — ошибка или
 * отсутствие права на одну вкладку не ломает остальные.
 */

type PanelState<T> = { status: 'loading' } | { status: 'error' } | { status: 'ok'; data: T };

/**
 * Загружает данные вкладки один раз на открытого игрока; `null` — не грузить.
 * Смена `reloadToken` перечитывает вкладку (после действия, поменявшего данные).
 */
function usePanelData<T>(
  playerId: string | null,
  path: string | null,
  pick: (body: unknown) => T,
  reloadToken = 0,
): PanelState<T> {
  const { data, error } = useCachedResource<unknown>(playerId ? path : null, { reloadToken });
  if (error) return { status: 'error' };
  if (data === undefined) return { status: 'loading' };
  return { status: 'ok', data: pick(data) };
}

function PanelBody<T extends readonly unknown[]>({
  state,
  emptyText,
  children,
}: {
  state: PanelState<T>;
  emptyText: string;
  children: (data: T) => React.ReactNode;
}) {
  if (state.status === 'loading') {
    return (
      <div className="space-y-2">
        {/* <output> объявляет статус для скринридера без role="status" —
            биоме требует семантический элемент вместо роли на <p>. */}
        <output className="flex items-center gap-2 text-xs text-ink-3">
          <Spinner />
          Загрузка…
        </output>
        <Skeleton variant="row" count={5} />
      </div>
    );
  }
  if (state.status === 'error') {
    return (
      <p className="py-6 text-center text-xs text-ink-3">
        Раздел не загрузился — нет прав или ошибка API.
      </p>
    );
  }
  if (state.data.length === 0) {
    return <p className="py-6 text-center text-xs text-ink-3">{emptyText}</p>;
  }
  return <>{children(state.data)}</>;
}

const fmt = (iso: string) => <DateTime value={iso} fallback={iso} />;

/* ------------------------------ Чат ------------------------------ */

const SCOPE_LABEL: Record<string, string> = {
  all: 'всем',
  team: 'команде',
  squad: 'отряду',
  admin: 'админам',
};

export function ChatPanel({ playerId }: { playerId: string }) {
  const state = usePanelData(
    playerId,
    playerChatPath(playerId),
    (body) => (body as { items?: ChatDto[] }).items ?? [],
  );
  return (
    <PanelBody state={state} emptyText="Сообщений нет.">
      {(items) => (
        <ul className="max-h-[48vh] space-y-1 overflow-y-auto" aria-label="Сообщения игрока">
          {items.map((m) => (
            <li key={m.event_id} className="rounded-ctl border border-line bg-raised px-2.5 py-1.5">
              <p className="text-[13px] text-ink">{m.message}</p>
              <p className="mt-0.5 text-2xs text-ink-4">
                {fmt(m.at)} · {SCOPE_LABEL[m.channel] ?? m.channel}
              </p>
            </li>
          ))}
        </ul>
      )}
    </PanelBody>
  );
}

/* ---------------------- Фраги / смерти / тимкиллы ---------------------- */

export type CombatKind = CombatTab;

/** One cached read per player (`GET /players/{id}/combat`); the three tabs cut it client-side. */
export const playerCombatPath = (playerId: string) =>
  `/api/v1/players/${encodeURIComponent(playerId)}/combat?limit=${COMBAT_MAX_LIMIT}`;

const COMBAT_EMPTY: Record<CombatKind, string> = {
  frags: 'Убийств не записано.',
  deaths: 'Смертей не записано.',
  teamkills: 'Тимкиллов не записано.',
};

const CAUSE_LABEL: Record<string, string> = {
  bleedout: 'истёк кровью',
  world: 'окружение',
  ai: 'ИИ',
  suicide: 'самоубийство',
};

function useNames(ids: readonly PlayerId[]): ReadonlyMap<PlayerId, string | null> {
  const [names, setNames] = useState<ReadonlyMap<PlayerId, string | null>>(new Map());
  const key = ids.join(',');
  // biome-ignore lint/correctness/useExhaustiveDependencies: `key` is the content of `ids`
  useEffect(() => {
    let cancelled = false;
    void playerNames(ids).then((resolved) => {
      if (!cancelled) setNames(resolved);
    });
    return () => {
      cancelled = true;
    };
  }, [key]);
  return names;
}

export function CombatPanel({ playerId, kind }: { playerId: string; kind: CombatKind }) {
  const me = parsePlayerId(playerId);
  const state = usePanelData(me === null ? null : playerId, playerCombatPath(playerId), (body) =>
    me === null ? [] : combatTabRows((body as { items?: CombatEventDto[] }).items ?? [], me, kind),
  );
  const rows = state.status === 'ok' ? state.data : [];
  const names = useNames(
    rows.flatMap((row) => {
      const other = kind === 'deaths' ? row.attacker_id : row.victim_id;
      return other === null ? [] : [other];
    }),
  );
  return (
    <PanelBody state={state} emptyText={COMBAT_EMPTY[kind]}>
      {(items) => (
        <ul className="max-h-[48vh] space-y-1 overflow-y-auto" aria-label="Боевые события">
          {items.map((row) => {
            const other = kind === 'deaths' ? row.attacker_id : row.victim_id;
            const otherName = other === null ? null : (names.get(other) ?? `#${other}`);
            const weapon = row.resolved_weapon ?? row.weapon;
            return (
              <li
                key={`${row.server_id}:${row.event_id}`}
                className="flex items-baseline justify-between gap-2 rounded-ctl border border-line bg-raised px-2.5 py-1.5"
              >
                <span className="min-w-0 truncate text-[13px] text-ink">
                  {kind === 'deaths'
                    ? otherName
                      ? `убил ${otherName}`
                      : (CAUSE_LABEL[row.cause_kind] ?? 'причина неизвестна')
                    : `жертва ${otherName ?? '—'}`}
                  {weapon ? (
                    <span className="text-ink-3">
                      {' · '}
                      <span className="inline-flex items-center gap-1.5 align-middle">
                        <GameAssetIcon kind="weapon" asset={weapon} />
                        {weapon}
                      </span>
                    </span>
                  ) : null}
                  {row.teamkill && kind !== 'teamkills' ? (
                    <span className="text-crit-ink"> · тимкилл</span>
                  ) : null}
                </span>
                <span className="shrink-0 text-2xs tabular-nums text-ink-4">{fmt(row.at)}</span>
              </li>
            );
          })}
        </ul>
      )}
    </PanelBody>
  );
}

/* ------------------------------ Заходы ------------------------------ */

interface SessionRow {
  id: string;
  server_name: string | null;
  mode: string | null;
  connected_at: string;
  disconnected_at: string | null;
}

function sessionMinutes(s: SessionRow): number | null {
  if (!s.disconnected_at) return null;
  const ms = new Date(s.disconnected_at).getTime() - new Date(s.connected_at).getTime();
  return Number.isFinite(ms) ? Math.max(0, Math.round(ms / 60_000)) : null;
}

export function JoinsPanel({ playerId }: { playerId: string }) {
  const state = usePanelData(playerId, `/api/v1/players/${playerId}/presence`, (body) =>
    ((body as { sessions?: SessionRow[] }).sessions ?? []).slice().reverse(),
  );
  return (
    <PanelBody state={state} emptyText="Заходов за неделю не записано.">
      {(sessions) => (
        <ul className="max-h-[48vh] space-y-1 overflow-y-auto" aria-label="Сессии игрока">
          {sessions.map((s) => {
            const minutes = sessionMinutes(s);
            return (
              <li
                key={s.id}
                className="flex items-baseline justify-between gap-2 rounded-ctl border border-line bg-raised px-2.5 py-1.5"
              >
                <span className="min-w-0 truncate text-[13px] text-ink">
                  {s.server_name ?? '—'}
                  {s.mode ? <span className="text-ink-3"> · {s.mode}</span> : null}
                </span>
                <span className="shrink-0 text-2xs tabular-nums text-ink-4">
                  {fmt(s.connected_at)}
                  {minutes !== null ? ` · ${minutes} мин` : ' · онлайн'}
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </PanelBody>
  );
}

/* ------------------------------ История ------------------------------ */

interface HistoryEntry {
  id: string;
  action_type: string;
  reason: string | null;
  created_at: string;
  reverted_at: string | null;
  /** Для банов: действует ли ещё (не отменён и не истёк); `null` у остальных действий. */
  in_force?: boolean | null;
  server: { id: string; name: string } | null;
  author:
    | { kind: 'player'; id: string; name: string | null }
    | { kind: 'system'; label: string | null };
  evidence_count?: number;
}

const ACTION_LABEL: Record<string, string> = {
  warn: 'предупреждение',
  kick: 'кик',
  ban: 'бан',
  name_ban: 'бан ника',
  ip_ban: 'бан IP',
  name_kick: 'кик за ник',
  ip_kick: 'кик по IP',
  unban: 'разбан',
};

const ACTION_TONE: Record<string, string> = {
  warn: 'text-warn-ink',
  kick: 'text-warn-ink',
  ban: 'text-crit-ink',
  name_ban: 'text-crit-ink',
  ip_ban: 'text-crit-ink',
  name_kick: 'text-warn-ink',
  ip_kick: 'text-warn-ink',
  unban: 'text-good-ink',
};

const HISTORY_FILTERS = [
  { value: '', label: 'Все действия' },
  { value: 'warn', label: 'Предупреждения' },
  { value: 'kick', label: 'Кики' },
  { value: 'ban', label: 'Баны' },
  { value: 'name_ban', label: 'Баны ника' },
  { value: 'ip_ban', label: 'Баны IP' },
  { value: 'unban', label: 'Разбаны' },
];

function authorLabel(entry: HistoryEntry): string {
  if (entry.author.kind === 'player') return entry.author.name ?? 'админ';
  return entry.author.label ?? 'система';
}

/** Строк в странице журнала; полная страница значит, что старее могут быть ещё записи. */
const HISTORY_PAGE_SIZE = 50;

/**
 * Вкладка «История»: журнал наказаний игрока с фильтром по типу, скрытием
 * отменённых и подгрузкой более старых записей по курсору (id последней строки).
 *
 * @param playerId Игрок открытой карточки.
 * @param reloadToken Любая смена значения перечитывает журнал с первой страницы —
 *   карточка меняет его после разбана.
 */
export function HistoryPanel({
  playerId,
  reloadToken = 0,
}: {
  playerId: string;
  reloadToken?: number;
}) {
  const [typeFilter, setTypeFilter] = useState('');
  // «Считать только действующие»: наказания с реверсом не должны решать судьбу
  // игрока — переключатель прячет их, пока оператор не попросит полный журнал.
  const [hideReverted, setHideReverted] = useState(true);
  const [older, setOlder] = useState<{
    scope: string;
    entries: HistoryEntry[];
    hasMore: boolean;
  } | null>(null);
  const [olderBusy, setOlderBusy] = useState(false);
  const [olderError, setOlderError] = useState<string | null>(null);

  const path = `/api/v1/players/${playerId}/moderation-actions?limit=${HISTORY_PAGE_SIZE}${
    typeFilter ? `&action_type=${typeFilter}` : ''
  }`;
  const state = usePanelData(
    playerId,
    path,
    (body) => (body as { actions?: HistoryEntry[] }).actions ?? [],
    reloadToken,
  );

  // Подгруженные страницы относятся к одной выдаче; смена фильтра, игрока или
  // перезагрузка делает их неактуальными без отдельного эффекта сброса.
  const scope = `${path}#${reloadToken}`;
  const loadedOlder = older?.scope === scope ? older : null;
  const firstPage = state.status === 'ok' ? state.data : [];
  const loaded = [...firstPage, ...(loadedOlder?.entries ?? [])];
  const hasMore = loadedOlder ? loadedOlder.hasMore : firstPage.length >= HISTORY_PAGE_SIZE;
  const combined: PanelState<HistoryEntry[]> =
    state.status === 'ok' ? { status: 'ok', data: loaded } : state;

  async function loadOlder() {
    const last = loaded[loaded.length - 1];
    if (!last || olderBusy) return;
    setOlderBusy(true);
    setOlderError(null);
    try {
      const body = await apiFetch<{ actions?: HistoryEntry[] }>(`${path}&cursor=${last.id}`);
      const page = body.actions ?? [];
      setOlder((current) => ({
        scope,
        entries: [...(current?.scope === scope ? current.entries : []), ...page],
        hasMore: page.length >= HISTORY_PAGE_SIZE,
      }));
    } catch (error) {
      setOlderError(describeLoadError(error));
    } finally {
      setOlderBusy(false);
    }
  }

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-3">
        <Select
          aria-label="Фильтр по типу действия"
          value={typeFilter}
          onChange={(e) => setTypeFilter(e.target.value)}
          size="sm"
          className="w-44"
        >
          {HISTORY_FILTERS.map((f) => (
            <option key={f.value} value={f.value}>
              {f.label}
            </option>
          ))}
        </Select>
        <Switch checked={hideReverted} onChange={setHideReverted} label="Скрыть отменённые" />
      </div>
      {/* Пустой список после фильтра — не то же, что пустая история: PanelBody
          видит сырой массив, поэтому «всё отменено» подписываем сами. */}
      {combined.status === 'ok' &&
      hideReverted &&
      combined.data.length > 0 &&
      combined.data.every((a) => a.reverted_at) ? (
        <p className="py-6 text-center text-xs text-ink-3">
          Все загруженные записи отменены — выключите фильтр
          {hasMore ? ' или покажите более ранние' : ''}.
        </p>
      ) : (
        <PanelBody state={combined} emptyText="История пуста.">
          {(actions) => (
            <ul className="max-h-[48vh] space-y-1 overflow-y-auto" aria-label="История наказаний">
              {(hideReverted ? actions.filter((a) => !a.reverted_at) : actions).map((entry) => (
                <li
                  key={entry.id}
                  className={`rounded-ctl border border-line bg-raised px-2.5 py-1.5 text-xs ${
                    entry.reverted_at ? 'opacity-55' : ''
                  }`}
                >
                  <span className={`font-medium ${ACTION_TONE[entry.action_type] ?? ''}`}>
                    {ACTION_LABEL[entry.action_type] ?? entry.action_type}
                  </span>
                  {entry.reason ? <span className="text-ink-2"> — {entry.reason}</span> : null}
                  {(entry.evidence_count ?? 0) > 0 ? (
                    <span className="text-ink-3"> · {entry.evidence_count} док.</span>
                  ) : null}
                  <span className="block text-2xs text-ink-4">
                    {fmt(entry.created_at)} · {authorLabel(entry)}
                    {entry.server?.name ? ` · ${entry.server.name}` : ''}
                    {entry.reverted_at ? ' · отменено' : ''}
                    {!entry.reverted_at && entry.in_force === false ? ' · истёк' : ''}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </PanelBody>
      )}
      {olderError ? (
        <p role="alert" className="text-2xs text-crit">
          {olderError}
        </p>
      ) : null}
      {combined.status === 'ok' && hasMore ? (
        <Button size="sm" onClick={() => void loadOlder()} loading={olderBusy}>
          Показать более ранние
        </Button>
      ) : null}
    </div>
  );
}
