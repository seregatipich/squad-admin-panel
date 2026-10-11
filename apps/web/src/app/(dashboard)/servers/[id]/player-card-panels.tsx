'use client';
import { useEffect, useRef, useState } from 'react';
import { Button, formatAbsolute, Select, Skeleton, Spinner, Switch } from '@/components/ui';
import { apiFetch } from '@/lib/api';
import { describeLoadError } from '@/lib/load-error';
import { cachedApiGet } from '@/lib/read-cache';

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
) {
  const [state, setState] = useState<PanelState<T>>({ status: 'loading' });
  // pick пересоздаётся на каждый рендер — держать его в deps эффекта значило бы
  // перезапрашивать вкладку бесконечно. Свежий вызов идёт через ref.
  const pickRef = useRef(pick);
  pickRef.current = pick;
  useEffect(() => {
    if (!playerId || !path) return;
    // Токен нужен только как повод перезапустить эффект.
    void reloadToken;
    let cancelled = false;
    setState({ status: 'loading' });
    cachedApiGet<unknown>(path)
      .then((body) => {
        if (!cancelled) setState({ status: 'ok', data: pickRef.current(body) });
      })
      .catch(() => {
        if (!cancelled) setState({ status: 'error' });
      });
    return () => {
      cancelled = true;
    };
  }, [playerId, path, reloadToken]);
  return state;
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

const fmt = (iso: string) => formatAbsolute(iso, 'ru-RU') ?? iso;

/* ------------------------------ Чат ------------------------------ */

interface ChatItem {
  id: number;
  scope: string;
  message: string;
  source: string;
  sentAt: string;
}

const SCOPE_LABEL: Record<string, string> = {
  all: 'всем',
  team: 'команде',
  squad: 'отряду',
  admin: 'админам',
};

export function ChatPanel({ playerId }: { playerId: string }) {
  const state = usePanelData(
    playerId,
    `/api/v1/chat/messages?playerId=${playerId}&limit=50`,
    (body) => (body as { items?: ChatItem[] }).items ?? [],
  );
  return (
    <PanelBody state={state} emptyText="Сообщений нет.">
      {(items) => (
        <ul className="max-h-[48vh] space-y-1 overflow-y-auto" aria-label="Сообщения игрока">
          {items.map((m) => (
            <li key={m.id} className="rounded-ctl border border-line bg-raised px-2.5 py-1.5">
              <p className="text-[13px] text-ink">{m.message}</p>
              <p className="mt-0.5 text-2xs text-ink-4">
                {fmt(m.sentAt)} · {SCOPE_LABEL[m.scope] ?? m.scope}
                {m.source === 'panel' ? ' · из панели' : ''}
              </p>
            </li>
          ))}
        </ul>
      )}
    </PanelBody>
  );
}

/* ---------------------- Фраги / смерти / тимкиллы ---------------------- */

interface CombatRow {
  id: number;
  eventType: string;
  weapon: string | null;
  isTeamkill: boolean;
  occurredAt: string;
  attacker: { player_id: string; current_name: string } | null;
  victim: { player_id: string; current_name: string } | null;
}

export type CombatKind = 'frags' | 'deaths' | 'teamkills';

const COMBAT_PATH: Record<CombatKind, (id: string) => string> = {
  // «Фраги» — свои убийства без тимкиллов; у тимкиллов своя вкладка.
  frags: (id) =>
    `/api/v1/combat-events?attackerPlayerId=${id}&type=death&excludeTeamkills=true&limit=50`,
  deaths: (id) => `/api/v1/combat-events?victimPlayerId=${id}&type=death&limit=50`,
  teamkills: (id) =>
    `/api/v1/combat-events?attackerPlayerId=${id}&type=death&teamkillsOnly=true&limit=50`,
};

const COMBAT_EMPTY: Record<CombatKind, string> = {
  frags: 'Убийств не записано.',
  deaths: 'Смертей не записано.',
  teamkills: 'Тимкиллов не записано.',
};

export function CombatPanel({ playerId, kind }: { playerId: string; kind: CombatKind }) {
  const state = usePanelData(
    playerId,
    COMBAT_PATH[kind](playerId),
    (body) => (body as { rows?: CombatRow[] }).rows ?? [],
  );
  return (
    <PanelBody state={state} emptyText={COMBAT_EMPTY[kind]}>
      {(rows) => (
        <ul className="max-h-[48vh] space-y-1 overflow-y-auto" aria-label="Боевые события">
          {rows.map((row) => (
            <li
              key={row.id}
              className="flex items-baseline justify-between gap-2 rounded-ctl border border-line bg-raised px-2.5 py-1.5"
            >
              <span className="min-w-0 truncate text-[13px] text-ink">
                {kind === 'deaths'
                  ? `убил ${row.attacker?.current_name ?? '—'}`
                  : `жертва ${row.victim?.current_name ?? '—'}`}
                {row.weapon ? <span className="text-ink-3"> · {row.weapon}</span> : null}
                {row.isTeamkill && kind !== 'teamkills' ? (
                  <span className="text-crit-ink"> · тимкилл</span>
                ) : null}
              </span>
              <span className="shrink-0 text-2xs tabular-nums text-ink-4">
                {fmt(row.occurredAt)}
              </span>
            </li>
          ))}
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
