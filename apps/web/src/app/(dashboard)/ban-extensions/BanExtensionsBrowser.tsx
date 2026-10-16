'use client';

import { usePathname, useRouter, useSearchParams } from 'next/navigation';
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
import { apiResult, describeHttpError } from '@/lib/api';
import {
  allowedTransitions,
  banLengthLabel,
  buildApiQuery,
  buildQueryString,
  type ExtensionFilters,
  type ExtensionItem,
  formatDateTime,
  isExtensionItem,
  isTerminal,
  NOTE_MAX,
  parseFilters,
  type RequestStatus,
  requestNumberLabel,
  STATUS_FILTERS,
  STATUS_LABELS,
  totalPages,
} from './helpers';

const ACTION_LABELS: Record<RequestStatus, string> = {
  pending: 'В очередь',
  applying: 'Применяется',
  approved: 'Одобрить',
  rejected: 'Отклонить',
};

/**
 * Одобрение — это реальный AdminBan на сервере, то есть подтверждающее
 * действие карточки: оно первично. Отклонение не меняет бан и остаётся
 * вторичным — отличается подписью, а не цветом (§5 дизайн-системы).
 */
const ACTION_VARIANT: Record<RequestStatus, 'primary' | 'secondary'> = {
  pending: 'secondary',
  applying: 'secondary',
  approved: 'primary',
  rejected: 'secondary',
};

/** Состояние заявки в терминах индикаторов дизайн-системы. */
const STATUS_STATE: Record<RequestStatus, StatusState> = {
  pending: 'warn',
  applying: 'info',
  approved: 'good',
  rejected: 'idle',
};

const DECIDE_ERROR_TEXT: Record<string, string> = {
  request_not_found: 'Заявка не найдена — возможно, её уже удалили.',
  request_already_decided: 'Заявка уже решена другим модератором.',
  action_reverted: 'Бан, к которому относится заявка, уже снят.',
  action_failed: 'Не удалось применить продление на сервере (RCON).',
  target_identity_missing: 'У игрока нет EOS/SteamID — продлить бан нельзя.',
  forbidden: 'Недостаточно прав для решения по продлениям.',
};

function decideErrorText(error: unknown, status: number): string {
  if (typeof error === 'string' && DECIDE_ERROR_TEXT[error]) return DECIDE_ERROR_TEXT[error];
  return `Не удалось обработать заявку (HTTP ${status}).`;
}

const PAGINATION_LABELS = {
  previous: 'Назад',
  next: 'Вперёд',
  page: (page: number, of: number) => `Страница ${page} из ${of}`,
};

interface ExtensionListData {
  items: ExtensionItem[];
  total: number;
}

function parseListData(value: unknown): ExtensionListData | null {
  if (typeof value !== 'object' || value === null) return null;
  const v = value as { items?: unknown; total?: unknown };
  if (!Array.isArray(v.items) || typeof v.total !== 'number') return null;
  if (!v.items.every(isExtensionItem)) return null;
  return { items: v.items, total: v.total };
}

/**
 * «Продления банов» — очередь запросов на продление бана от модераторов без
 * права mod:ban_perm. Одобрение применяет на сервере свежий AdminBan с
 * запрошенным сроком (Bans.cfg append-only, поздняя строка выигрывает), так
 * что решение — реальное мод-действие, а не только статусная запись.
 *
 * Гейт — каталожный ключ `mod:ban_extend`; доступ определяется ответом самого
 * списка: `403` от `GET /api/v1/ban-extensions` прячет очередь целиком.
 */
export function BanExtensionsBrowser() {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const filters = parseFilters(searchParams);

  const [items, setItems] = useState<ExtensionItem[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [forbidden, setForbidden] = useState(false);
  const [busyAction, setBusyAction] = useState<{ id: string; action: string } | null>(null);
  const [decisionNote, setDecisionNote] = useState<Record<string, string>>({});

  const navigate = useCallback(
    (partial: Partial<ExtensionFilters>) => {
      const next = { ...filters, ...partial, page: partial.page ?? 1 };
      const qs = buildQueryString(next);
      router.replace(qs ? `${pathname}?${qs}` : pathname);
    },
    [filters, pathname, router],
  );
  // `navigate` пересоздаётся на каждом рендере, поэтому load читает его через
  // ref — иначе маунт-эффект перезапускался бы на каждый рендер.
  const navigateRef = useRef(navigate);
  navigateRef.current = navigate;

  const { status: filterStatus, page: filterPage } = filters;
  const load = useCallback(
    async (options?: { silent?: boolean }) => {
      if (!options?.silent) setLoading(true);
      setError(null);
      try {
        const result = await apiResult<unknown>(
          `/api/v1/ban-extensions?${buildApiQuery({ status: filterStatus, page: filterPage })}`,
        );
        if (!result.ok) {
          if (result.error.status === 403 || result.error.status === 401) {
            setForbidden(true);
            setItems([]);
            return;
          }
          throw new Error(describeHttpError(result.error));
        }
        const data = parseListData(result.data);
        if (!data) throw new Error('Неожиданный формат ответа сервера');
        setForbidden(false);
        // Решение по последней заявке страницы может оставить номер страницы
        // за пределами нового хвоста — прыгаем назад, а не рисуем пустоту.
        const pagesNow = totalPages(data.total);
        if (filterPage > pagesNow) {
          navigateRef.current({ page: pagesNow });
          return;
        }
        setItems(data.items);
        setTotal(data.total);
      } catch (e) {
        setError((e as Error).message);
      } finally {
        setLoading(false);
      }
    },
    [filterStatus, filterPage],
  );

  useEffect(() => {
    void load();
  }, [load]);

  async function decide(item: ExtensionItem, action: 'approve' | 'reject') {
    setBusyAction({ id: item.id, action });
    setError(null);
    try {
      const payload: Record<string, unknown> = { action };
      const note = decisionNote[item.id]?.trim();
      if (note) payload.decision_note = note;

      const result = await apiResult<unknown>(`/api/v1/ban-extensions/${item.id}`, {
        method: 'PATCH',
        json: payload,
        discardBody: true,
      });
      if (!result.ok) {
        const json = result.error.jsonBody();
        const code =
          typeof json === 'object' &&
          json !== null &&
          typeof (json as { error?: unknown }).error === 'string'
            ? (json as { error: string }).error
            : undefined;
        setError(decideErrorText(code, result.error.status));
        return;
      }
      await load({ silent: true });
    } catch (e) {
      setError(`Ошибка сети: ${(e as Error).message}`);
    } finally {
      setBusyAction(null);
    }
  }

  const pages = totalPages(total);

  const header = (
    <PageHeader
      title="Продления банов"
      subtitle="Запросы на продление бана от модераторов без права перманентного бана. Одобрение отправляет серверу новый AdminBan с запрошенным сроком — поздняя строка в Bans.cfg фактически продлевает бан."
    />
  );

  if (forbidden) {
    return (
      <PageContainer width="wide">
        {header}
        <Card padding="none">
          <EmptyState
            title="Недостаточно прав для просмотра продлений"
            description="Очередь открывается по праву mod:ban_extend. Запросите его у администратора панели."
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
            ariaLabel="Статус заявки"
            value={filters.status}
            onChange={(value) => navigate({ status: value as '' | RequestStatus })}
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
        <Skeleton variant="card" count={3} label="Загрузка заявок" />
      ) : items.length === 0 ? (
        <Card padding="none">
          {filters.status ? (
            <EmptyState
              variant="filtered"
              title="Заявок нет"
              description="По выбранному статусу заявок не нашлось."
              action={
                <Button size="sm" onClick={() => navigate({ status: '' })}>
                  Сбросить фильтр
                </Button>
              }
            />
          ) : (
            <EmptyState
              title="Заявок нет"
              description="Запросы на продление появятся здесь, когда модератор запросит продление бана из карточки игрока."
            />
          )}
        </Card>
      ) : (
        <ul className="space-y-4">
          {items.map((item) => (
            <li key={item.id}>
              <ExtensionCard
                item={item}
                busyAction={busyAction?.id === item.id ? busyAction.action : null}
                decisionNote={decisionNote[item.id] ?? ''}
                onDecisionNoteChange={(value) =>
                  setDecisionNote((map) => ({ ...map, [item.id]: value }))
                }
                onDecide={(action) => void decide(item, action)}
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

function ExtensionCard({
  item,
  busyAction,
  decisionNote,
  onDecisionNoteChange,
  onDecide,
}: {
  item: ExtensionItem;
  /** Решение, которое сейчас отправляется по этой заявке, или `null`. */
  busyAction: string | null;
  decisionNote: string;
  onDecisionNoteChange: (value: string) => void;
  onDecide: (action: 'approve' | 'reject') => void;
}) {
  const transitions = allowedTransitions(item.status);

  return (
    <Card padding="none">
      <CardHeader
        title={requestNumberLabel(item.number)}
        actions={
          <>
            <span className="text-xs text-ink-3">{formatDateTime(item.created_at)}</span>
            <StatusBadge
              state={STATUS_STATE[item.status]}
              label={STATUS_LABELS[item.status]}
              size="sm"
            />
          </>
        }
      />

      <CardBody className="space-y-3">
        <p className="text-xs text-ink-2">
          <span className="font-medium text-ink">{item.player.name}</span>
          {item.player.steam_id64 ? (
            <span className="font-mono"> · {item.player.steam_id64}</span>
          ) : null}
          {` · сервер: ${item.server.name}`}
        </p>

        <p className="text-xs text-ink-3">
          {`Бан от ${formatDateTime(item.moderation_action.created_at)} · срок: ${banLengthLabel(
            item.moderation_action.ban_length,
          )}${
            item.moderation_action.reason ? ` · причина: ${item.moderation_action.reason}` : ''
          }${item.moderation_action.reverted_at ? ' · БАН УЖЕ СНЯТ' : ''}`}
        </p>

        <p className="text-sm text-ink">
          Просит <span className="font-medium">{item.requested_by.name}</span> продлить до{' '}
          <span className="font-mono font-medium">{banLengthLabel(item.ban_length)}</span>
        </p>
        <p className="whitespace-pre-wrap text-sm text-ink">{item.reason}</p>

        {isTerminal(item.status) ? (
          <p className="border-t border-line pt-3 text-xs text-ink-3">
            {`Решение от ${formatDateTime(item.decided_at)}${
              item.decided_by ? ` · ${item.decided_by.name}` : ''
            }${item.decision_note ? ` · «${item.decision_note}»` : ''}${
              item.applied_action_id ? ' · продление применено' : ''
            }`}
          </p>
        ) : (
          <div className="space-y-3 border-t border-line pt-3">
            <FieldRow label="Комментарий к решению" hint="Виден только внутри панели.">
              <TextInput
                value={decisionNote}
                maxLength={NOTE_MAX}
                onChange={(event) => onDecisionNoteChange(event.target.value)}
                placeholder="Комментарий (необязательно)"
              />
            </FieldRow>
            <div className="flex flex-wrap justify-end gap-2">
              {transitions.map((next) => (
                <Button
                  key={next}
                  variant={ACTION_VARIANT[next]}
                  size="sm"
                  loading={busyAction === next}
                  disabled={busyAction !== null}
                  onClick={() => onDecide(next === 'approved' ? 'approve' : 'reject')}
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
