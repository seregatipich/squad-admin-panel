'use client';
import Link from 'next/link';
import { type ComponentType, memo, type ReactNode, useEffect, useMemo, useState } from 'react';
import {
  Badge,
  Button,
  ButtonLink,
  Card,
  CardBody,
  CardHeader,
  ChevronRightIcon,
  CogIcon,
  EmptyState,
  formatAbsolute,
  formatClock,
  InlineBanner,
  ListCheckIcon,
  Modal,
  SegmentedControl,
  ServerIcon,
  SkeletonTable,
  Toolbar,
  UserIcon,
  WarningIcon,
} from '@/components/ui';
import {
  type ActivityKind,
  type ActivityStory,
  contextFacts,
  describeActivity,
  matchesActivityFilter,
} from './activity-copy';
import { ACTIVITY_FILTERS, type ActivityFilter } from './shared';
import type { AuditRow } from './types';

const ACTIVITY_FILTER_LABEL: Record<ActivityFilter, string> = {
  all: 'Всё',
  user: 'Пользователь',
  server: 'Серверы',
  infra: 'Система',
  errors: 'Ошибки',
};

const FILTER_ICON: Record<ActivityFilter, ComponentType<{ className?: string }>> = {
  all: ListCheckIcon,
  user: UserIcon,
  server: ServerIcon,
  infra: CogIcon,
  errors: WarningIcon,
};

const KIND_LABEL: Record<ActivityKind, string> = {
  user: 'Пользователь',
  system: 'Система',
  guest: 'Гость',
};

export const RecentActivity = memo(function RecentActivity({
  rows,
  servers,
  loading,
  error,
  filter,
  onFilter,
}: {
  rows: AuditRow[];
  servers: readonly { id: string; display_name: string }[];
  loading: boolean;
  error: string | null;
  filter: ActivityFilter;
  onFilter: (f: ActivityFilter) => void;
}) {
  const [openId, setOpenId] = useState<string | null>(null);
  const serverNames = useMemo(() => {
    const names = new Map<string, string>();
    for (const server of servers) names.set(server.id, server.display_name);
    return names;
  }, [servers]);
  const filtered = useMemo(
    () => rows.filter((row) => matchesActivityFilter(row, filter)),
    [rows, filter],
  );
  const openRow = rows.find((row) => row.id === openId) ?? null;

  useEffect(() => {
    if (openId && !openRow) setOpenId(null);
  }, [openId, openRow]);

  return (
    <Card as="section" padding="none" className="flex h-full flex-col">
      <CardHeader
        title="Последние действия"
        count={filter === 'all' ? rows.length : `${filtered.length} из ${rows.length}`}
        actions={
          <ButtonLink href="/audit" variant="plain" size="sm">
            Журнал действий
          </ButtonLink>
        }
      />
      <CardBody padding="sm" className="border-b border-line">
        <Toolbar
          filters={
            <SegmentedControl
              ariaLabel="Фильтр событий"
              size="sm"
              value={filter}
              onChange={(value) => onFilter(value as ActivityFilter)}
              items={ACTIVITY_FILTERS.map((f) => ({
                value: f,
                label: <FilterLabel filter={f} />,
              }))}
            />
          }
        />
      </CardBody>
      {error && rows.length > 0 ? (
        // Свежий опрос упал, а на экране строки прошлого успешного: без пометки они выглядят актуальными.
        <CardBody padding="sm" className="border-b border-line">
          <InlineBanner
            tone="warn"
            title="Журнал не обновился"
            description="Показаны данные последней успешной загрузки — они могут быть устаревшими."
          />
        </CardBody>
      ) : null}
      {loading ? (
        <CardBody>
          <SkeletonTable rows={5} cols={4} label="Загружаем последние действия" />
        </CardBody>
      ) : rows.length === 0 && error ? (
        // Ошибка не должна молча выглядеть как «событий пока нет» (сбой API/Redis или нет права audit:view).
        <EmptyState
          variant="initial"
          title={error.includes(' 403') ? 'Нет прав на просмотр журнала' : 'Журнал не загрузился'}
          description={
            error.includes(' 403')
              ? 'Обратитесь к администратору за правом audit:view.'
              : 'Не удалось получить журнал действий. Повторите попытку позже.'
          }
        />
      ) : filtered.length === 0 ? (
        <EmptyState
          variant={rows.length === 0 ? 'initial' : 'filtered'}
          title={rows.length === 0 ? 'Действий пока нет' : 'Под фильтр ничего не подходит'}
          description={
            rows.length === 0
              ? 'Как только в панели что-то произойдёт, событие появится здесь.'
              : 'Выберите другой фильтр или покажите все события.'
          }
          action={
            rows.length === 0 ? undefined : (
              <Button size="sm" onClick={() => onFilter('all')}>
                Сбросить фильтр
              </Button>
            )
          }
        />
      ) : (
        <ul
          aria-label="Последние действия"
          className="max-h-[320px] min-h-0 flex-1 divide-y divide-line overflow-y-auto"
        >
          {filtered.map((ev) => (
            <ActivityLine
              key={ev.id}
              ev={ev}
              servers={serverNames}
              onOpen={() => setOpenId(ev.id)}
            />
          ))}
        </ul>
      )}
      {openRow ? (
        <ActivityDetail ev={openRow} servers={serverNames} onClose={() => setOpenId(null)} />
      ) : null}
    </Card>
  );
});

function FilterLabel({ filter }: { filter: ActivityFilter }) {
  const Icon = FILTER_ICON[filter];
  return (
    <span className="inline-flex items-center gap-1">
      <Icon className="size-3" />
      {ACTIVITY_FILTER_LABEL[filter]}
    </span>
  );
}

function ActivityLine({
  ev,
  servers,
  onOpen,
}: {
  ev: AuditRow;
  servers: ReadonlyMap<string, string>;
  onOpen: () => void;
}) {
  const story = describeActivity(ev, servers);
  const clock = formatClock(ev.created_at);
  const absolute = formatAbsolute(ev.created_at);
  return (
    <li className="flex items-start gap-2.5 px-3 py-2">
      <ActorMark kind={story.kind} />
      <div className="flex min-w-0 flex-1 items-start justify-between gap-3">
        <p className="min-w-0 text-[13px] leading-5 text-ink">
          <ActorName name={story.actor} href={story.actorHref} /> <span>{story.phrase}</span>
          {story.target ? <TargetText target={story.target} /> : null}
        </p>
        <div className="flex shrink-0 items-center gap-2">
          {story.outcome ? (
            <Badge tone={story.outcome.tone} size="sm" title={story.outcome.title}>
              {story.outcome.label}
            </Badge>
          ) : null}
          <time
            dateTime={ev.created_at}
            title={absolute ?? undefined}
            className="pt-0.5 font-mono text-2xs tabular-nums text-ink-3"
            // Пояс сервера и пояс браузера расходятся: текст часов здесь ожидаемо разный.
            suppressHydrationWarning
          >
            {clock ?? '—'}
          </time>
          <button
            type="button"
            aria-label={`Подробности: ${sentenceOf(story)}`}
            onClick={onOpen}
            className="grid size-6 place-items-center rounded-md text-ink-3 hover:bg-surface hover:text-ink pointer-coarse:-my-2 pointer-coarse:size-10"
          >
            <ChevronRightIcon className="size-3.5" />
          </button>
        </div>
      </div>
    </li>
  );
}

function ActivityDetail({
  ev,
  servers,
  onClose,
}: {
  ev: AuditRow;
  servers: ReadonlyMap<string, string>;
  onClose: () => void;
}) {
  const story = describeActivity(ev, servers);
  const when = formatAbsolute(ev.created_at);
  const facts = contextFacts(ev.context);
  return (
    <Modal
      open
      onClose={onClose}
      title={story.actor}
      description={sentenceOf(story)}
      size="md"
      closeLabel="Закрыть"
    >
      <dl className="grid grid-cols-[max-content_minmax(0,1fr)] gap-x-4 gap-y-2 text-[13px] leading-5">
        <Fact term="Время">{when ?? '—'}</Fact>
        <Fact term="Тип">{KIND_LABEL[story.kind]}</Fact>
        {story.source ? <Fact term="Подсистема">{story.source}</Fact> : null}
        {story.viaToken ? <Fact term="Ключ API">да</Fact> : null}
        <Fact term="Код">
          <span className="font-mono text-xs">{story.code}</span>
        </Fact>
        {story.target ? (
          <Fact term="Цель">
            {story.target.href ? (
              <Link href={story.target.href} className="text-ink no-underline hover:text-accent">
                {story.target.text}
              </Link>
            ) : (
              story.target.text
            )}
          </Fact>
        ) : null}
        {ev.target_id && ev.target_id !== story.target?.text ? (
          <Fact term="Идентификатор">
            <span className="break-all font-mono text-xs">{ev.target_id}</span>
          </Fact>
        ) : null}
        <Fact term="Итог">
          {story.outcome?.label ?? (ev.status_code == null ? '—' : 'Выполнено')}
        </Fact>
        {ev.status_code != null ? (
          <Fact term="Код ответа">
            <span className="font-mono text-xs">{ev.status_code}</span>
          </Fact>
        ) : null}
        {typeof ev.duration_ms === 'number' &&
        !facts.some((fact) => fact.label === 'Длительность') ? (
          <Fact term="Длительность">
            <span className="font-mono text-xs">{ev.duration_ms} мс</span>
          </Fact>
        ) : null}
        {facts.map((fact) => (
          <Fact key={fact.label} term={fact.label}>
            {fact.value}
          </Fact>
        ))}
      </dl>
      {story.actorHref ? (
        <p className="mt-4">
          <Link
            href={story.actorHref}
            className="text-[13px] text-accent no-underline hover:underline"
          >
            Карточка игрока
          </Link>
        </p>
      ) : null}
    </Modal>
  );
}

function Fact({ term, children }: { term: string; children: ReactNode }) {
  return (
    <>
      <dt className="text-ink-3">{term}</dt>
      <dd className="min-w-0 text-ink">{children}</dd>
    </>
  );
}

function ActorMark({ kind }: { kind: ActivityKind }) {
  const Icon = kind === 'system' ? CogIcon : UserIcon;
  return (
    <span className="mt-0.5 grid size-6 shrink-0 place-items-center rounded-md bg-raised text-ink-3">
      <Icon className="size-3.5" />
    </span>
  );
}

function sentenceOf(story: ActivityStory): string {
  if (!story.target) return `${story.actor} ${story.phrase}`;
  if (story.target.place) return `${story.actor} ${story.phrase} на ${story.target.text}`;
  if (story.target.quoted) return `${story.actor} ${story.phrase} «${story.target.text}»`;
  return `${story.actor} ${story.phrase} ${story.target.text}`;
}

function ActorName({ name, href }: { name: string; href: string | null }) {
  if (!href) return <span className="font-medium">{name}</span>;
  return (
    <Link href={href} className="touch-hit font-medium text-ink no-underline hover:text-accent">
      {name}
    </Link>
  );
}

function TargetText({
  target,
}: {
  target: { text: string; href: string | null; quoted: boolean; place: boolean };
}) {
  if (target.place) return <span>{` на ${target.text}`}</span>;
  const body = target.href ? (
    <Link href={target.href} className="touch-hit text-ink no-underline hover:text-accent">
      {target.text}
    </Link>
  ) : (
    target.text
  );
  if (!target.quoted) return <span> {body}</span>;
  return (
    <span>
      {' «'}
      {body}
      {'»'}
    </span>
  );
}
