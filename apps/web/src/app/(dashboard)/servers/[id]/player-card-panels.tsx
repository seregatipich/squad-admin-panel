'use client';
import { useEffect, useRef, useState } from 'react';
import { formatAbsolute, Select, Skeleton, Spinner, Switch } from '@/components/ui';
import { cachedApiGet } from '@/lib/read-cache';
import { weaponIconSrc } from '@/lib/squad-assets';

/**
 * Вкладки карточки игрока: каждая лениво грузит свой узкий список (чат,
 * боевые события, заходы, журнал наказаний) и живёт отдельно — ошибка или
 * отсутствие права на одну вкладку не ломает остальные.
 */

type PanelState<T> = { status: 'loading' } | { status: 'error' } | { status: 'ok'; data: T };

/** Загружает данные вкладки один раз на открытого игрока; `null` — не грузить. */
function usePanelData<T>(playerId: string | null, path: string | null, pick: (body: unknown) => T) {
  const [state, setState] = useState<PanelState<T>>({ status: 'loading' });
  // pick пересоздаётся на каждый рендер — держать его в deps эффекта значило бы
  // перезапрашивать вкладку бесконечно. Свежий вызов идёт через ref.
  const pickRef = useRef(pick);
  pickRef.current = pick;
  useEffect(() => {
    if (!playerId || !path) return;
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
  }, [playerId, path]);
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

/* -------------------- Кастомные сводки вкладок -------------------- */

/**
 * Частотный разбор по произвольному полю строк — «кастом логика» вкладок:
 * список событий один, а вопросы к нему разные (чем убивает, кто убивает,
 * в каком канале пишет). Агрегация считается на клиенте из уже загруженных
 * строк, лишних запросов вкладка не делает.
 */
function topCounts<T>(
  rows: readonly T[],
  pick: (row: T) => string | null,
): Array<[string, number]> {
  const counts = new Map<string, number>();
  for (const row of rows) {
    const key = pick(row) ?? '—';
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1]);
}

/** Бар-чарт топ-значений: подпись слева, полоска и счётчик справа. */
function TopBreakdown({ title, entries }: { title: string; entries: Array<[string, number]> }) {
  if (entries.length === 0) return null;
  // biome-ignore lint/style/noNonNullAssertion: entries.length guard above
  const max = entries[0]![1];
  return (
    <div className="min-w-0 flex-1 rounded-ctl border border-line bg-raised/50 p-2.5">
      <p className="mb-1.5 text-2xs font-medium uppercase tracking-[0.08em] text-ink-3">{title}</p>
      <ul className="space-y-1">
        {entries.slice(0, 5).map(([label, count]) => (
          <li key={label} className="flex items-center gap-2 text-xs">
            <span className="min-w-0 flex-1 truncate text-ink-2" title={label}>
              {label}
            </span>
            <span
              className="h-1.5 shrink-0 rounded-sm bg-accent/70"
              style={{ width: `${Math.max(8, Math.round((count / max) * 72))}px` }}
            />
            <span className="shrink-0 tabular-nums text-ink-3">{count}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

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

/** Чипы фильтра чата: '' — все сообщения, иначе конкретный канал. */
const CHAT_SCOPE_FILTERS = [
  { value: '', label: 'Все' },
  { value: 'all', label: 'Общий' },
  { value: 'team', label: 'Командный' },
  { value: 'squad', label: 'Отрядный' },
  { value: 'admin', label: 'Админский' },
] as const;

export function ChatPanel({ playerId }: { playerId: string }) {
  const [scope, setScope] = useState('');
  const state = usePanelData(
    playerId,
    `/api/v1/chat/messages?playerId=${playerId}&limit=50`,
    (body) => (body as { items?: ChatItem[] }).items ?? [],
  );
  return (
    <div className="space-y-2">
      <fieldset className="flex flex-wrap gap-1">
        <legend className="sr-only">Фильтр каналов чата</legend>
        {CHAT_SCOPE_FILTERS.map((filter) => {
          const active = scope === filter.value;
          return (
            <button
              key={filter.value}
              type="button"
              aria-pressed={active}
              onClick={() => setScope(active ? '' : filter.value)}
              className={`rounded-sm border px-2 py-0.5 text-2xs font-medium transition-colors ${
                active
                  ? 'border-accent bg-accent-dim text-accent-ink'
                  : 'border-line bg-raised text-ink-3 hover:border-line-2 hover:text-ink-2'
              }`}
            >
              {filter.label}
            </button>
          );
        })}
      </fieldset>
      <PanelBody state={state} emptyText="Сообщений нет.">
        {(items) => {
          const filtered = scope === '' ? items : items.filter((m) => m.scope === scope);
          if (filtered.length === 0) {
            return (
              <p className="py-6 text-center text-xs text-ink-3">В этом канале сообщений нет.</p>
            );
          }
          return (
            <ul className="max-h-[48vh] space-y-1 overflow-y-auto" aria-label="Сообщения игрока">
              {filtered.map((m) => (
                <li key={m.id} className="rounded-ctl border border-line bg-raised px-2.5 py-1.5">
                  <p className="text-sm text-ink">{m.message}</p>
                  <p className="mt-0.5 text-2xs text-ink-4">
                    {fmt(m.sentAt)} · {SCOPE_LABEL[m.scope] ?? m.scope}
                    {m.source === 'panel' ? ' · из панели' : ''}
                  </p>
                </li>
              ))}
            </ul>
          );
        }}
      </PanelBody>
    </div>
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
        <div className="space-y-2">
          {/* Сводка по уже загруженным строкам: фраги — чем убивает, смерти
              — кто чаще убивает и из чего, тимкиллы — по жертвам. */}
          <div className="flex flex-wrap gap-2">
            <TopBreakdown
              title={kind === 'deaths' ? 'Из чего убивают' : 'Оружие'}
              entries={topCounts(rows, (row) => row.weapon)}
            />
            {kind === 'deaths' ? (
              <TopBreakdown
                title="Кто убивает"
                entries={topCounts(rows, (row) => row.attacker?.current_name ?? null)}
              />
            ) : null}
            {kind === 'teamkills' ? (
              <TopBreakdown
                title="Жертвы"
                entries={topCounts(rows, (row) => row.victim?.current_name ?? null)}
              />
            ) : null}
          </div>
          <ul className="max-h-[48vh] space-y-1 overflow-y-auto" aria-label="Боевые события">
            {rows.map((row) => {
              const icon = weaponIconSrc(row.weapon);
              return (
                <li
                  key={row.id}
                  className="flex items-center justify-between gap-2 rounded-ctl border border-line bg-raised px-2.5 py-1.5"
                >
                  <span className="flex min-w-0 items-center gap-2 text-sm text-ink">
                    {icon ? (
                      // biome-ignore lint/performance/noImgElement: static icon from public/
                      <img
                        src={icon}
                        alt={row.weapon ?? ''}
                        title={row.weapon ?? ''}
                        width={32}
                        height={16}
                        className="h-4 w-8 shrink-0 object-contain"
                      />
                    ) : null}
                    <span className="min-w-0 truncate">
                      {kind === 'deaths'
                        ? `убил ${row.attacker?.current_name ?? '—'}`
                        : `жертва ${row.victim?.current_name ?? '—'}`}
                      {row.weapon && !icon ? (
                        <span className="text-ink-3"> · {row.weapon}</span>
                      ) : null}
                      {row.isTeamkill && kind !== 'teamkills' ? (
                        <span className="text-crit-ink"> · тимкилл</span>
                      ) : null}
                    </span>
                  </span>
                  <span className="shrink-0 text-2xs tabular-nums text-ink-4">
                    {fmt(row.occurredAt)}
                  </span>
                </li>
              );
            })}
          </ul>
        </div>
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
                <span className="min-w-0 truncate text-sm text-ink">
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

export interface HistoryEntry {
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

export const ACTION_LABEL: Record<string, string> = {
  warn: 'предупреждение',
  kick: 'кик',
  ban: 'бан',
  name_ban: 'бан ника',
  ip_ban: 'бан IP',
  name_kick: 'кик за ник',
  ip_kick: 'кик по IP',
  unban: 'разбан',
};

export const ACTION_TONE: Record<string, string> = {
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

export function authorLabel(entry: HistoryEntry): string {
  if (entry.author.kind === 'player') return entry.author.name ?? 'админ';
  return entry.author.label ?? 'система';
}

export function HistoryPanel({ playerId }: { playerId: string }) {
  const [typeFilter, setTypeFilter] = useState('');
  // «Считать только действующие»: наказания с реверсом не должны решать судьбу
  // игрока — переключатель прячет их, пока оператор не попросит полный журнал.
  const [hideReverted, setHideReverted] = useState(true);

  const path = `/api/v1/players/${playerId}/moderation-actions?limit=50${
    typeFilter ? `&action_type=${typeFilter}` : ''
  }`;
  const state = usePanelData(
    playerId,
    path,
    (body) => (body as { actions?: HistoryEntry[] }).actions ?? [],
  );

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
      {state.status === 'ok' &&
      hideReverted &&
      state.data.length > 0 &&
      state.data.every((a) => a.reverted_at) ? (
        <p className="py-6 text-center text-xs text-ink-3">
          Все записи отменены — выключите фильтр.
        </p>
      ) : (
        <PanelBody state={state} emptyText="История пуста.">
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
    </div>
  );
}
