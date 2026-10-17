'use client';

import {
  type AppealItem,
  appealErrorResponseSchema,
  appealListResponseSchema,
} from '@squad/shared-types';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Button,
  Card,
  CardBody,
  CardHeader,
  EmptyState,
  FieldRow,
  InlineBanner,
  PageContainer,
  PageHeader,
  Pagination,
  SegmentedControl,
  Skeleton,
  StatusBadge,
  type StatusState,
  TextInput,
  Toolbar,
} from '@/components/ui';
import { apiResult } from '@/lib/api';
import { describeHttpStatus, describeLoadError } from '@/lib/load-error';
import { buildQueueApiQuery, buildQueueQueryString, totalPages } from '@/lib/queue-filters';
import { useLiveSubscription } from '@/lib/use-live-bus';
import { backToFirstPage, useUrlFilters } from '@/lib/use-url-filters';
import {
  type AppealStatus,
  allowedTransitions,
  appealNumberLabel,
  formatDateTime,
  isTerminal,
  NOTE_MAX,
  parseFilters,
  STATUS_FILTERS,
  STATUS_LABELS,
} from './helpers';

const ACTION_LABELS: Record<AppealStatus, string> = {
  pending: 'В очередь',
  in_review: 'В работу',
  approved: 'Одобрить',
  rejected: 'Отклонить',
};

/**
 * Одобрение — это разбан, подтверждающее действие карточки, поэтому первично. Отклонение
 * необратимо ничего не разрушает (`destructive` — только для уничтожения данных), поэтому
 * вторично и отличается подписью, а не цветом.
 */
const ACTION_VARIANT: Record<AppealStatus, 'primary' | 'secondary'> = {
  pending: 'secondary',
  in_review: 'secondary',
  approved: 'primary',
  rejected: 'secondary',
};

/**
 * Состояние заявки в индикаторах дизайн-системы. `in_review` и `rejected` делят тон `idle`
 * (действия сейчас не требуют), различает их подпись бейджа.
 */
const STATUS_STATE: Record<AppealStatus, StatusState> = {
  pending: 'warn',
  in_review: 'idle',
  approved: 'good',
  rejected: 'idle',
};

const DECIDE_ERROR_TEXT: Record<string, string> = {
  appeal_already_decided: 'Заявка уже решена другим модератором.',
  appeal_status_changed: 'Статус заявки уже изменил другой модератор. Список обновлён.',
  appeal_not_found: 'Заявка не найдена — возможно, её уже удалили.',
  invalid_transition: 'Такой переход статуса недопустим для текущего состояния заявки.',
  bans_cfg_conflict: 'Не удалось синхронизировать снятие бана с конфигом серверов.',
  bans_cfg_unavailable: 'Не удалось прочитать файл банов на сервере. Повторите позже.',
  ban_line_not_found:
    'Апелляцию нельзя одобрить: строки бана игрока нет в Bans.cfg сервера, поэтому панель не может подтвердить снятие. Проверьте файл банов и списки банов, затем снимите бан с карточки игрока.',
  external_server_unban_unsupported:
    'У игрока есть действующий бан на внешнем сервере: панель не может его снять. Удалите строку игрока из Bans.cfg на самом сервере и повторите.',
  forbidden: 'Недостаточно прав для решения по апелляциям.',
};

const SESSION_EXPIRED_TEXT = 'Сессия истекла. Войдите в панель заново.';

function decideErrorText(error: unknown, status: number): string {
  if (status === 401) return SESSION_EXPIRED_TEXT;
  if (typeof error === 'string' && DECIDE_ERROR_TEXT[error]) return DECIDE_ERROR_TEXT[error];
  return `Не удалось обработать апелляцию. ${describeHttpStatus(status)}`;
}

/** A load failure whose message is already Russian and is shown as is. */
class QueueLoadError extends Error {}

const PAGINATION_LABELS = {
  previous: 'Назад',
  next: 'Вперёд',
  page: (page: number, of: number) => `Страница ${page} из ${of}`,
};

/**
 * «Апелляции» — очередь рассмотрения апелляций на бан. Гейт — ключ `mod:unban`; capability-флага в
 * `GET /api/v1/me` нет, поэтому `403` от `GET /api/v1/appeals` прячет очередь целиком.
 *
 * Одобрение — это разбан: API снимает бан общим путём, игрок исчезает из публикуемого банлиста.
 * Публичный `decision_note` видит заявитель на `/appeal/<token>`, `internal_note` — только панель.
 */
export function AppealsBrowser() {
  const { filters, navigate } = useUrlFilters(parseFilters, buildQueueQueryString, backToFirstPage);

  const [items, setItems] = useState<AppealItem[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [forbidden, setForbidden] = useState(false);
  // Какое решение уходит на сервер: индикатор остаётся на нажатой кнопке, а не на всех решениях карточки.
  const [busyAction, setBusyAction] = useState<{ id: string; status: AppealStatus } | null>(null);
  const [decisionNote, setDecisionNote] = useState<Record<string, string>>({});
  const [internalNote, setInternalNote] = useState<Record<string, string>>({});

  // `navigate` is recreated on every render, so `load` reads it through a ref instead of a dependency,
  // otherwise the mount/poll effect would refire on every render.
  const navigateRef = useRef(navigate);
  navigateRef.current = navigate;
  // Bumped by every list request: an older response must not overwrite a newer one.
  const loadGeneration = useRef(0);

  const { status: filterStatus, page: filterPage } = filters;
  const load = useCallback(
    async (options?: { silent?: boolean }) => {
      // A background refresh (live event, reload after a decision) must not swap the list for a Skeleton:
      // that unmounts the note fields and drops focus in an unrelated in-progress reply.
      // Only a first load or an explicit filter/page change shows the skeleton.
      loadGeneration.current += 1;
      const generation = loadGeneration.current;
      if (!options?.silent) {
        setLoading(true);
        // The rows belong to the previous filter or page.
        setItems([]);
      }
      setError(null);
      try {
        const result = await apiResult<unknown>(
          `/api/v1/appeals?${buildQueueApiQuery({ status: filterStatus, page: filterPage })}`,
        );
        if (generation !== loadGeneration.current) return;
        if (!result.ok) {
          if (result.error.status === 401) throw new QueueLoadError(SESSION_EXPIRED_TEXT);
          if (result.error.status === 403) {
            setForbidden(true);
            setItems([]);
            return;
          }
          throw new QueueLoadError(describeLoadError(result.error));
        }
        const parsed = appealListResponseSchema.safeParse(result.data);
        if (!parsed.success) throw new QueueLoadError('Неожиданный формат ответа сервера');
        const data = parsed.data;
        setForbidden(false);
        // A decision on the last item of a page (or a shrinking filter) can leave `filterPage` past the new last page: jump back.
        const pagesNow = totalPages(data.total);
        if (filterPage > pagesNow) {
          navigateRef.current({ page: pagesNow });
          return;
        }
        setItems(data.items);
        setTotal(data.total);
      } catch (e) {
        if (generation !== loadGeneration.current) return;
        setError(e instanceof QueueLoadError ? e.message : describeLoadError(e));
      } finally {
        if (generation === loadGeneration.current) setLoading(false);
      }
    },
    [filterStatus, filterPage],
  );

  useEffect(() => {
    void load();
  }, [load]);

  const onAppealChanged = useCallback(() => {
    void load({ silent: true });
  }, [load]);
  useLiveSubscription('appeal.created', onAppealChanged);
  useLiveSubscription('appeal.updated', onAppealChanged);

  async function decide(appeal: AppealItem, status: AppealStatus) {
    setBusyAction({ id: appeal.id, status });
    setError(null);
    try {
      const payload: Record<string, unknown> = { status };
      const note = decisionNote[appeal.id]?.trim();
      if (note) payload.decision_note = note;
      const internal = internalNote[appeal.id]?.trim();
      if (internal) payload.internal_note = internal;

      const result = await apiResult<unknown>(`/api/v1/appeals/${appeal.id}`, {
        method: 'PATCH',
        json: payload,
        discardBody: true,
      });
      if (!result.ok) {
        const parsed = appealErrorResponseSchema.safeParse(result.error.jsonBody());
        // The queue is stale whenever a decision is refused: refresh it, then report the reason (the reload clears the banner).
        await load({ silent: true });
        setError(
          decideErrorText(parsed.success ? parsed.data.error : undefined, result.error.status),
        );
        return;
      }
      await load({ silent: true });
    } catch (e) {
      setError(describeLoadError(e));
    } finally {
      setBusyAction(null);
    }
  }

  const pages = totalPages(total);

  // Заголовок остаётся на всех ветках, включая отказ в доступе: единственный `h1` ориентирует оператора.
  const header = (
    <PageHeader
      title="Апелляции"
      subtitle="Публичный портал /appeal: забаненный игрок оставляет апелляцию без входа в панель и следит за решением по своей ссылке. Одобрение снимает бан и убирает игрока из публикуемого банлиста."
    />
  );

  if (forbidden) {
    return (
      <PageContainer width="wide">
        {header}
        <Card padding="none">
          <EmptyState
            title="Недостаточно прав для просмотра апелляций"
            description="Очередь открывается по праву mod:unban. Запросите его у администратора панели."
          />
        </Card>
      </PageContainer>
    );
  }

  return (
    <PageContainer width="wide">
      {header}

      <Toolbar
        filters={
          <SegmentedControl
            ariaLabel="Статус апелляции"
            value={filters.status}
            onChange={(value) => navigate({ status: value as '' | AppealStatus })}
            items={STATUS_FILTERS.map((option) => ({
              value: option.value,
              label: option.label,
            }))}
          />
        }
        summary={`Всего: ${total}`}
      />

      {error ? (
        <InlineBanner
          tone="crit"
          title="Ошибка запроса"
          description={error}
          action={
            <Button size="sm" onClick={() => void load()}>
              Повторить
            </Button>
          }
        />
      ) : null}

      {loading ? (
        <Skeleton variant="card" count={3} label="Загрузка апелляций" />
      ) : items.length === 0 ? (
        error ? null : (
          <Card padding="none">
            {filters.status ? (
              <EmptyState
                variant="filtered"
                title="Апелляций нет"
                description="По выбранному статусу заявок не нашлось."
                action={
                  <Button size="sm" onClick={() => navigate({ status: '' })}>
                    Сбросить фильтр
                  </Button>
                }
              />
            ) : (
              <EmptyState
                title="Апелляций нет"
                description="Заявки появятся здесь, как только забаненный игрок отправит апелляцию с публичного портала."
              />
            )}
          </Card>
        )
      ) : (
        <ul className="space-y-4">
          {items.map((appeal) => (
            <li key={appeal.id}>
              <AppealCard
                appeal={appeal}
                busyStatus={busyAction?.id === appeal.id ? busyAction.status : null}
                decisionNote={decisionNote[appeal.id] ?? ''}
                internalNote={internalNote[appeal.id] ?? ''}
                onDecisionNoteChange={(value) =>
                  setDecisionNote((map) => ({ ...map, [appeal.id]: value }))
                }
                onInternalNoteChange={(value) =>
                  setInternalNote((map) => ({ ...map, [appeal.id]: value }))
                }
                onDecide={(status) => void decide(appeal, status)}
              />
            </li>
          ))}
        </ul>
      )}

      {pages > 1 ? (
        <Pagination
          page={filters.page}
          pageCount={pages}
          onChange={(page) => navigate({ page })}
          labels={PAGINATION_LABELS}
          allowJump
        />
      ) : null}
    </PageContainer>
  );
}

function AppealCard({
  appeal,
  busyStatus,
  decisionNote,
  internalNote,
  onDecisionNoteChange,
  onInternalNoteChange,
  onDecide,
}: {
  appeal: AppealItem;
  /** Решение, которое сейчас отправляется по этой заявке, или `null`. */
  busyStatus: AppealStatus | null;
  decisionNote: string;
  internalNote: string;
  onDecisionNoteChange: (value: string) => void;
  onInternalNoteChange: (value: string) => void;
  onDecide: (status: AppealStatus) => void;
}) {
  const transitions = allowedTransitions(appeal.status);

  return (
    <Card padding="none">
      <CardHeader
        title={appealNumberLabel(appeal.number)}
        actions={
          <>
            <span className="text-xs text-ink-3">{formatDateTime(appeal.created_at)}</span>
            <StatusBadge
              state={STATUS_STATE[appeal.status]}
              label={STATUS_LABELS[appeal.status]}
              size="sm"
            />
          </>
        }
      />

      <CardBody className="space-y-3">
        <p className="text-xs text-ink-2">
          <span className="font-mono">{appeal.steam_id64}</span>
          {appeal.player?.name ? ` · ${appeal.player.name}` : ' · игрок не найден в базе'}
          {appeal.contact ? ` · контакт: ${appeal.contact}` : ''}
        </p>

        {appeal.moderation_action ? (
          <p className="text-xs text-ink-3">
            {`Обжалуемый бан от ${formatDateTime(appeal.moderation_action.created_at)}${
              appeal.moderation_action.reason
                ? ` · причина: ${appeal.moderation_action.reason}`
                : ''
            }${
              appeal.moderation_action.ban_length
                ? ` · срок: ${appeal.moderation_action.ban_length}`
                : ''
            }`}
          </p>
        ) : (
          <p className="text-xs text-ink-3">Активный бан не найден.</p>
        )}

        <p className="whitespace-pre-wrap text-[13px] text-ink">{appeal.body}</p>

        {appeal.internal_note ? (
          <p className="text-xs text-warn">Внутренняя заметка: {appeal.internal_note}</p>
        ) : null}

        {isTerminal(appeal.status) ? (
          <p className="border-t border-line pt-3 text-xs text-ink-3">
            {`Решение от ${formatDateTime(appeal.decided_at)}${
              appeal.handler?.name ? ` · ${appeal.handler.name}` : ''
            }${appeal.decision_note ? ` · «${appeal.decision_note}»` : ''}`}
          </p>
        ) : (
          <div className="space-y-3 border-t border-line pt-3">
            <FieldRow label="Ответ заявителю" hint="Его увидит заявитель на публичной странице.">
              <TextInput
                value={decisionNote}
                maxLength={NOTE_MAX}
                onChange={(event) => onDecisionNoteChange(event.target.value)}
                placeholder="Ответ заявителю (необязательно)"
              />
            </FieldRow>
            <FieldRow label="Внутренняя заметка" hint="Наружу не отдаётся.">
              <TextInput
                value={internalNote}
                maxLength={NOTE_MAX}
                onChange={(event) => onInternalNoteChange(event.target.value)}
                placeholder="Внутренняя заметка (необязательно)"
              />
            </FieldRow>
            <div className="flex flex-wrap justify-end gap-2">
              {transitions.map((next) => (
                <Button
                  key={next}
                  variant={ACTION_VARIANT[next]}
                  size="sm"
                  loading={busyStatus === next}
                  disabled={busyStatus !== null}
                  onClick={() => onDecide(next)}
                >
                  {ACTION_LABELS[next]}
                </Button>
              ))}
            </div>
          </div>
        )}
      </CardBody>
    </Card>
  );
}
