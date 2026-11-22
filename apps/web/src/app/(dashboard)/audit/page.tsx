'use client';
import type { ServerListResponse, ServerOption } from '@squad/shared-types';
import Link from 'next/link';
import { memo, useCallback, useMemo, useState } from 'react';
import { FeedAvatar, FeedCard, FeedDay, groupByDay } from '@/components/templates';
import {
  Badge,
  Button,
  ChevronRightIcon,
  DateTime,
  EmptyState,
  formatClock,
  InlineBanner,
  PageContainer,
  PageHeader,
  SearchField,
  SegmentedControl,
  SkeletonTable,
  Toolbar,
} from '@/components/ui';
import { apiFetch } from '@/lib/api';
import { describeLoadError } from '@/lib/load-error';
import { useApiResource } from '@/lib/use-polled-resource';
import {
  type ActivityStory,
  contextFacts,
  describeActivity,
  matchesActivityFilter,
} from '../dashboard/activity-copy';
import { ACTIVITY_FILTERS, type ActivityFilter } from '../dashboard/shared';

interface AuditEntry {
  id: string;
  created_at: string;
  /**
   * `GET /api/v1/audit` never returns `actor_user_id` or `actor_kind: 'user'`: the
   * `audit_log_actor_kind` check constraint allows only `'steam'` or `'system'`
   * (packages/db/src/schema/audit-log.ts), so the actor and actor search key off that shape.
   */
  actor_kind: 'steam' | 'system';
  /** Ник игрока-оператора (`players.canonical_name`); у автоматики — `null`. */
  actor_name?: string | null;
  actor_player_id: string | null;
  actor_token_id: string | null;
  actor_system_label: string | null;
  action_type: string;
  target_type: string | null;
  target_id: string | null;
  status_code: number | null;
  duration_ms: number | null;
  context: Record<string, unknown>;
  row_hash?: string | null;
  prev_hash?: string | null;
}

interface VerifyChainResult {
  ok: boolean;
  checked: number;
  broken_at: string | null;
  reason: 'prev_hash' | 'row_hash' | null;
}

const POLL_MS = 6000;
/** Записей на экране до «Показать ещё»: лента подгружает старые порциями (спека §1.9). */
const PAGE = 50;
const EMPTY_ITEMS: AuditEntry[] = [];
const NO_SERVERS: ServerOption[] = [];

/** Сегменты ленты (спека §1.9): те же группы, что у «Последних действий» на Панели. */
const FILTER_LABEL: Record<ActivityFilter, string> = {
  all: 'Все',
  user: 'Пользователи',
  server: 'Серверы',
  infra: 'Система',
  errors: 'Отказы',
};

/**
 * Факты `context`, которые идут в строку чипами (спека §1.9: срок, причина…). Остальное — метод,
 * адрес, служебные поля — только в «Технических деталях».
 */
const CHIP_FACTS = new Set(['Причина']);

/** Фраза записи одной строкой — для поиска и доступного имени раскрытия. */
function sentenceOf(story: ActivityStory): string {
  if (!story.target) return `${story.actor} ${story.phrase}`;
  if (story.target.place) return `${story.actor} ${story.phrase} на ${story.target.text}`;
  if (story.target.quoted) return `${story.actor} ${story.phrase} «${story.target.text}»`;
  return `${story.actor} ${story.phrase} ${story.target.text}`;
}

/**
 * Одна запись ленты (BUG-13, спека §1.9): время · аватар актора (⚙ для панели) · человеческая
 * фраза из `activity-copy.ts` · чипы контекста · «отказ» для 4xx/5xx. Код действия, ответ, JSON и
 * хеши цепочки — в «Технических деталях». Memoized: the page polls 200 rows every 6 s, and a poll
 * that changes nothing should render only the rows that differ.
 */
const AuditRow = memo(function AuditRow({
  entry,
  servers,
  open,
  onToggle,
}: {
  entry: AuditEntry;
  servers: ReadonlyMap<string, string>;
  open: boolean;
  onToggle: (id: string) => void;
}) {
  const story = describeActivity(entry, servers);
  const facts = contextFacts(entry.context);
  const failed = entry.status_code != null && entry.status_code >= 400;
  const detailId = `audit-detail-${entry.id}`;
  return (
    <li className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 px-3 py-2 sm:grid-cols-[4.5rem_auto_minmax(0,1fr)] sm:px-4">
      <DateTime
        value={entry.created_at}
        mode="clock"
        className="pt-1 font-mono text-2xs text-ink-3 tabular-nums max-sm:hidden"
      />
      <FeedAvatar name={story.actor} system={story.kind !== 'user'} />
      <div className="min-w-0 space-y-1">
        <div className="flex items-start justify-between gap-3">
          <p className="min-w-0 text-[13px] leading-5 text-ink">
            {story.actorHref ? (
              <Link
                href={story.actorHref}
                className="touch-hit font-medium text-ink no-underline hover:text-accent"
              >
                {story.actor}
              </Link>
            ) : (
              <span className="font-medium">{story.actor}</span>
            )}{' '}
            {story.phrase}
            {story.target ? <Target target={story.target} /> : null}
          </p>
          {failed ? (
            <span className="shrink-0 pt-0.5 font-mono text-2xs text-ink-4 max-sm:hidden">
              {`${entry.action_type} · ${entry.status_code}`}
            </span>
          ) : null}
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {/* Телефон: время в ряду чипов, колонки времени нет (макет notes-audit-mobile.png). */}
          <span
            aria-hidden="true"
            className="font-mono text-2xs text-ink-3 tabular-nums sm:hidden"
            suppressHydrationWarning
          >
            {formatClock(entry.created_at)}
          </span>
          {story.outcome ? (
            <Badge tone="crit" size="sm" title={`${story.outcome.label}: ${story.outcome.title}`}>
              ✕ отказ
            </Badge>
          ) : null}
          {story.source ? <Badge size="sm">{story.source}</Badge> : null}
          {story.viaToken ? <Badge size="sm">по ключу API</Badge> : null}
          {story.detail ? <Badge size="sm">{story.detail}</Badge> : null}
          {facts
            .filter((fact) => CHIP_FACTS.has(fact.label) && fact.value.length <= 60)
            .map((fact) => (
              <Badge key={fact.label} size="sm" title={fact.label}>
                {fact.value}
              </Badge>
            ))}
          <button
            type="button"
            onClick={() => onToggle(entry.id)}
            aria-expanded={open}
            aria-controls={detailId}
            aria-label={`Технические детали: ${sentenceOf(story)}`}
            className="inline-flex items-center gap-1 text-2xs text-ink-4 transition-colors hover:text-ink pointer-coarse:-my-3 pointer-coarse:min-h-10"
          >
            <ChevronRightIcon
              className={`size-3 transition-transform duration-150 ${open ? 'rotate-90' : ''}`}
            />
            <span className="sm:hidden">Детали</span>
            <span className="max-sm:hidden">Технические детали</span>
          </button>
        </div>
        {open ? (
          <div
            id={detailId}
            className="space-y-1 rounded-md border border-line bg-bg px-3 py-2 font-mono text-2xs text-ink-3"
          >
            <p className="text-ink-2">{entry.action_type}</p>
            <dl className="grid grid-cols-[auto_1fr] gap-x-2 break-all">
              <dt>status:</dt>
              <dd>{entry.status_code ?? '—'}</dd>
              <dt>ms:</dt>
              <dd>{entry.duration_ms ?? '—'}</dd>
              {entry.target_type ? (
                <>
                  <dt>target:</dt>
                  <dd>{`${entry.target_type} ${entry.target_id ?? ''}`}</dd>
                </>
              ) : null}
              {entry.actor_player_id || entry.actor_system_label ? (
                <>
                  <dt>actor:</dt>
                  <dd>{entry.actor_player_id ?? entry.actor_system_label}</dd>
                </>
              ) : null}
            </dl>
            <pre className="whitespace-pre-wrap break-all">
              {JSON.stringify(entry.context, null, 2)}
            </pre>
            {entry.row_hash ? (
              <dl className="grid grid-cols-[auto_1fr] gap-x-2 break-all">
                <dt>row_hash:</dt>
                <dd>{entry.row_hash}</dd>
                <dt>prev_hash:</dt>
                <dd>{entry.prev_hash ?? '—'}</dd>
              </dl>
            ) : null}
          </div>
        ) : null}
      </div>
    </li>
  );
});

function Target({ target }: { target: NonNullable<ActivityStory['target']> }) {
  if (target.place) return <span>{` на ${target.text}`}</span>;
  const body = target.href ? (
    <Link href={target.href} className="touch-hit text-accent no-underline hover:brightness-110">
      {target.text}
    </Link>
  ) : (
    <span className="text-accent">{target.text}</span>
  );
  return <span> {body}</span>;
}

export default function AuditPage() {
  const [q, setQ] = useState('');
  const [filter, setFilter] = useState<ActivityFilter>('all');
  const [expanded, setExpanded] = useState<string | null>(null);
  const [shown, setShown] = useState(PAGE);
  const toggleExpanded = useCallback(
    (id: string) => setExpanded((current) => (current === id ? null : id)),
    [],
  );
  const [verifying, setVerifying] = useState(false);
  const [verifyResult, setVerifyResult] = useState<VerifyChainResult | null>(null);
  const [verifyErr, setVerifyErr] = useState<string | null>(null);

  async function verifyChain() {
    setVerifying(true);
    setVerifyErr(null);
    setVerifyResult(null);
    try {
      setVerifyResult(await apiFetch<VerifyChainResult>('/api/v1/audit/verify-chain'));
    } catch (e) {
      setVerifyErr(describeLoadError(e));
    } finally {
      setVerifying(false);
    }
  }

  // Тик, догнавший незавершённый запрос, пропускает сам хук; скрытая вкладка тики тоже пропускает.
  const audit = useApiResource<{ items: AuditEntry[] }>('/api/v1/audit?page=1&page_size=200', {
    intervalMs: POLL_MS,
    pauseWhenHidden: true,
  });
  const items = audit.data?.items ?? EMPTY_ITEMS;
  const loaded = !audit.loading;
  // With no data yet the error banner above stands alone: a failed first load
  // must not read as an empty journal.
  const err = audit.error ? describeLoadError(audit.error) : null;

  // Имена серверов для фразы («изменил настройки сервера Северная бригада | Narva»): тот же
  // список, что у Панели; пока он не пришёл, сервер назван коротким id.
  const serversResource = useApiResource<ServerListResponse>('/api/v1/servers');
  const serverList = serversResource.data?.items ?? NO_SERVERS;
  const servers = useMemo(() => {
    const names = new Map<string, string>();
    for (const server of serverList) names.set(server.id, server.display_name);
    return names;
  }, [serverList]);

  const failedCount = useMemo(
    () => items.filter((row) => matchesActivityFilter(row, 'errors')).length,
    [items],
  );

  const rows = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return items.filter((r) => {
      if (!matchesActivityFilter(r, filter)) return false;
      if (!needle) return true;
      return (
        r.action_type.toLowerCase().includes(needle) ||
        (r.target_type ?? '').toLowerCase().includes(needle) ||
        (r.target_id ?? '').toLowerCase().includes(needle) ||
        (r.actor_player_id ?? '').toLowerCase().includes(needle) ||
        (r.actor_system_label ?? '').toLowerCase().includes(needle) ||
        sentenceOf(describeActivity(r, servers)).toLowerCase().includes(needle)
      );
    });
  }, [items, q, filter, servers]);

  // A new query or segment starts from the newest page again.
  const [shownFor, setShownFor] = useState({ q, filter });
  if (shownFor.q !== q || shownFor.filter !== filter) {
    setShownFor({ q, filter });
    setShown(PAGE);
  }
  const days = useMemo(
    () => groupByDay(rows.slice(0, shown), (row) => row.created_at),
    [rows, shown],
  );
  const filtered = q.trim() !== '' || filter !== 'all';

  return (
    <PageContainer>
      <PageHeader
        title="Журнал действий"
        subtitle="Кто что сделал в панели — последние 200 записей. Записи связаны в цепочку, её целостность можно проверить."
        actions={
          <Button onClick={verifyChain} loading={verifying}>
            Проверить цепочку
          </Button>
        }
      />

      {err ? (
        <InlineBanner
          tone="crit"
          title="Не удалось загрузить журнал"
          description={err}
          action={
            <Button size="sm" onClick={() => void audit.refresh()}>
              Повторить
            </Button>
          }
        />
      ) : null}

      {verifyErr ? (
        <InlineBanner
          tone="crit"
          title={`Проверка цепочки не удалась: ${verifyErr}`}
          action={
            <Button size="sm" onClick={verifyChain} loading={verifying}>
              Повторить
            </Button>
          }
        />
      ) : null}

      {verifyResult ? (
        verifyResult.ok ? (
          <InlineBanner
            tone="good"
            title={`Цепочка цела: проверено записей — ${verifyResult.checked}.`}
          />
        ) : (
          <InlineBanner
            tone="crit"
            title={`Обнаружен разрыв цепочки на записи #${verifyResult.broken_at} (${verifyResult.reason}).`}
            description={`Проверено до разрыва — ${verifyResult.checked}.`}
          />
        )
      ) : null}

      <Toolbar
        search={
          <SearchField
            value={q}
            onCommit={setQ}
            placeholder="Действие, цель или кто…"
            label="Фильтр записей журнала"
            clearLabel="Очистить фильтр"
          />
        }
        filters={
          <SegmentedControl
            ariaLabel="Кто действовал"
            size="sm"
            value={filter}
            onChange={(value) => setFilter(value as ActivityFilter)}
            items={ACTIVITY_FILTERS.map((value) => ({
              value,
              label:
                value === 'errors' && failedCount > 0
                  ? `${FILTER_LABEL[value]} ${failedCount}`
                  : FILTER_LABEL[value],
            }))}
          />
        }
        summary={`Показано: ${rows.length} из ${items.length}`}
      />

      {!loaded ? (
        <div className="rounded-card border border-line bg-surface p-4">
          <SkeletonTable rows={8} cols={3} label="Журнал загружается" />
        </div>
      ) : audit.data === undefined ? null : rows.length === 0 ? (
        items.length ? (
          <EmptyState
            variant="filtered"
            title="Нет совпадений."
            description="Под этот фильтр не подходит ни одна запись журнала."
            action={
              <Button
                size="sm"
                onClick={() => {
                  setQ('');
                  setFilter('all');
                }}
              >
                Сбросить фильтр
              </Button>
            }
          />
        ) : (
          <EmptyState
            title="Журнал пуст."
            description="Записи появляются сами, как только оператор или система что-то делает."
          />
        )
      ) : (
        <FeedCard
          label="Журнал действий"
          footer={
            <div className="flex items-center justify-between gap-3 border-t border-line px-4 py-2.5 text-2xs text-ink-4">
              <span>
                {filtered
                  ? `Подходящие записи из последних ${items.length}.`
                  : `Последние ${items.length} записей журнала.`}
              </span>
              {rows.length > shown ? (
                <Button size="sm" variant="ghost" onClick={() => setShown((n) => n + PAGE)}>
                  {`Показать ещё ${Math.min(PAGE, rows.length - shown)}`}
                </Button>
              ) : null}
            </div>
          }
        >
          {days.map((day) => (
            <FeedDay key={day.key} label={day.label}>
              {day.items.map((entry) => (
                <AuditRow
                  key={entry.id}
                  entry={entry}
                  servers={servers}
                  open={expanded === entry.id}
                  onToggle={toggleExpanded}
                />
              ))}
            </FeedDay>
          ))}
        </FeedCard>
      )}
    </PageContainer>
  );
}
