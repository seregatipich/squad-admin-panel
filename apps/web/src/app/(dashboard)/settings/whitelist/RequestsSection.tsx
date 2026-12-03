'use client';

import { useCallback, useId, useState } from 'react';
import { LoadFailureState } from '@/components/LoadFailureState';
import {
  Badge,
  Button,
  Card,
  EmptyState,
  FieldRow,
  InlineBanner,
  Modal,
  SkeletonTable,
  Table,
  TableBody,
  TableHead,
  TableRow,
  Td,
  Textarea,
  TextInput,
  Th,
} from '@/components/ui';
import { ApiError } from '@/lib/api';
import { classifyLoadFailure, type LoadFailure } from '@/lib/data/access';
import {
  approveWhitelistRequest,
  listWhitelistRequests,
  rejectWhitelistRequest,
  WHITELIST_COMMENT_MAX,
  WHITELIST_ERROR_MESSAGES,
  type WhitelistRequestView,
  type WhitelistState,
} from '@/lib/data/whitelist';
import { formatDateOrDash } from '@/lib/format';
import { describeMutationError } from '@/lib/mutation-error';
import { useCursorList } from '@/lib/use-cursor-list';
import {
  fromDateTimeInput,
  playerLabel,
  STATE_LABEL,
  STATE_TONE,
  serverLabel,
} from './whitelist-model';

/** Rows per `GET /whitelist` page. */
export const REQUESTS_PAGE_LIMIT = 50;

export type StateFilter = '' | WhitelistState;

type Decision = { readonly kind: 'approve' | 'reject'; readonly request: WhitelistRequestView };

/**
 * Requests of `GET /whitelist`, newest first, filtered by state and server. A pending one is
 * approved (`POST /whitelist/{id}/approve`, optional end date and comment) or rejected.
 */
export function RequestsSection({
  state,
  onStateChange,
  serverId,
  serverNames,
  canManage,
  onRejected,
}: {
  state: StateFilter;
  onStateChange: (state: StateFilter) => void;
  serverId: string;
  serverNames: ReadonlyMap<string, string>;
  canManage: boolean;
  onRejected: () => void;
}) {
  const [failure, setFailure] = useState<LoadFailure | null>(null);
  const [decision, setDecision] = useState<Decision | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const fetchPage = useCallback(
    async (cursor: string | null) => {
      const page = await listWhitelistRequests({
        state: state || undefined,
        serverId: serverId || undefined,
        cursor,
        limit: REQUESTS_PAGE_LIMIT,
      });
      return { items: [...page.items], nextCursor: page.next_cursor };
    },
    [state, serverId],
  );
  const list = useCursorList<WhitelistRequestView>({
    fetchPage,
    getId: (request) => request.id,
    onRestart: () => setFailure(null),
    onFirstPageError: (error) => {
      setFailure(classifyLoadFailure(error));
      return true;
    },
  });

  function applyDecision(updated: WhitelistRequestView) {
    list.setItems((items) =>
      state && updated.state !== state
        ? items.filter((item) => item.id !== updated.id)
        : items.map((item) => (item.id === updated.id ? updated : item)),
    );
    setNotice(
      updated.state === 'approved'
        ? `${playerLabel(updated)} добавлен в whitelist.`
        : `Заявка ${playerLabel(updated)} отклонена.`,
    );
  }

  let body: React.ReactNode;
  if (failure) {
    body = (
      <LoadFailureState
        failure={failure}
        subject="заявки в whitelist"
        onRetry={list.loadFirstPage}
      />
    );
  } else if (list.loading) {
    body = (
      <Card padding="none">
        <SkeletonTable rows={4} cols={5} label="Загрузка заявок" />
      </Card>
    );
  } else if (list.items.length === 0) {
    const filtered = state !== 'pending' || serverId !== '';
    body = (
      <Card padding="none">
        <EmptyState
          title={
            state === 'pending' && !serverId ? 'Новых заявок нет' : 'Заявок с такими фильтрами нет'
          }
          description={
            state === 'pending' && !serverId
              ? 'Игроки подают заявки на странице /public/whitelist после входа через Steam — новые появятся здесь.'
              : serverId
                ? 'Фильтр по серверу показывает только заявки на этот сервер, общие в него не входят.'
                : 'Выберите другой статус или вернитесь к заявкам, ждущим решения.'
          }
          action={
            filtered ? (
              <Button size="sm" onClick={() => onStateChange('pending')}>
                Показать ждущие решения
              </Button>
            ) : undefined
          }
        />
      </Card>
    );
  } else {
    body = (
      <Card padding="none">
        <Table ariaLabel="Заявки в whitelist">
          <TableHead>
            <tr>
              <Th>Игрок</Th>
              <Th>Сервер</Th>
              <Th>Сообщение</Th>
              <Th>Подана</Th>
              <Th>Статус</Th>
              {canManage ? <Th align="right">Решение</Th> : null}
            </tr>
          </TableHead>
          <TableBody>
            {list.items.map((request) => (
              <TableRow key={request.id}>
                <Td>
                  <div className="font-medium">{playerLabel(request)}</div>
                  {request.steam_id && request.player_name ? (
                    <div className="font-mono text-xs text-ink-3">{request.steam_id}</div>
                  ) : null}
                </Td>
                <Td className="text-ink-2">{serverLabel(request.server_id, serverNames)}</Td>
                <Td className="max-w-md whitespace-pre-wrap break-words text-sm">
                  {request.message ?? <span className="text-ink-3">—</span>}
                </Td>
                <Td className="whitespace-nowrap text-ink-2">
                  {formatDateOrDash(request.created_at)}
                </Td>
                <Td>
                  <Badge tone={STATE_TONE[request.state]} size="sm">
                    {STATE_LABEL[request.state]}
                  </Badge>
                  {request.decision_comment ? (
                    <div className="mt-1 text-xs text-ink-3">{request.decision_comment}</div>
                  ) : null}
                </Td>
                {canManage ? (
                  <Td align="right">
                    {request.state === 'pending' ? (
                      <div className="flex justify-end gap-2">
                        <Button size="sm" onClick={() => setDecision({ kind: 'reject', request })}>
                          Отклонить
                        </Button>
                        <Button
                          size="sm"
                          variant="primary"
                          onClick={() => setDecision({ kind: 'approve', request })}
                        >
                          Одобрить
                        </Button>
                      </div>
                    ) : null}
                  </Td>
                ) : null}
              </TableRow>
            ))}
          </TableBody>
        </Table>
        {list.error ? (
          <div className="p-3">
            <InlineBanner tone="crit" title={list.error} />
          </div>
        ) : null}
        {list.nextCursor ? (
          <div className="flex justify-center p-3">
            <Button size="sm" loading={list.loadingMore} onClick={list.requestMore}>
              Показать ещё
            </Button>
          </div>
        ) : null}
      </Card>
    );
  }

  return (
    <>
      {notice ? (
        <InlineBanner
          tone="good"
          title={notice}
          onDismiss={() => setNotice(null)}
          dismissLabel="Скрыть"
        />
      ) : null}
      {body}
      {canManage && decision ? (
        <DecisionModal
          decision={decision}
          onClose={() => setDecision(null)}
          onDone={(updated) => {
            setDecision(null);
            applyDecision(updated);
          }}
          onStale={() => {
            setDecision(null);
            list.loadFirstPage();
          }}
          onRejected={() => {
            setDecision(null);
            onRejected();
          }}
        />
      ) : null}
    </>
  );
}

function DecisionModal({
  decision,
  onClose,
  onDone,
  onStale,
  onRejected,
}: {
  decision: Decision;
  onClose: () => void;
  onDone: (updated: WhitelistRequestView) => void;
  /** `409 already_decided`: someone else decided it; reload the list. */
  onStale: () => void;
  onRejected: () => void;
}) {
  const formId = useId();
  const approve = decision.kind === 'approve';
  const [comment, setComment] = useState('');
  const [expires, setExpires] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const expiresAt = approve ? fromDateTimeInput(expires) : null;
    if (expiresAt === undefined) {
      setError('Не удалось прочитать дату окончания.');
      return;
    }
    setSubmitting(true);
    setError(null);
    const body = { comment: comment.trim() || null };
    try {
      const updated = approve
        ? await approveWhitelistRequest(decision.request.id, { ...body, expires_at: expiresAt })
        : await rejectWhitelistRequest(decision.request.id, body);
      onDone(updated);
    } catch (thrown) {
      if (thrown instanceof ApiError && thrown.errorBody()?.code === 'already_decided') {
        onStale();
        return;
      }
      const described = describeMutationError(thrown, WHITELIST_ERROR_MESSAGES);
      if (described.rejected) onRejected();
      else setError(described.message);
      setSubmitting(false);
    }
  }

  return (
    <Modal
      open
      onClose={() => {
        if (!submitting) onClose();
      }}
      title={approve ? 'Одобрить заявку' : 'Отклонить заявку'}
      size="md"
      mobileFullscreen
      closeLabel="Закрыть окно"
      footer={
        <>
          <Button onClick={onClose} disabled={submitting}>
            Отмена
          </Button>
          <Button
            type="submit"
            form={formId}
            variant={approve ? 'primary' : 'destructive'}
            loading={submitting}
          >
            {approve ? 'Одобрить' : 'Отклонить'}
          </Button>
        </>
      }
    >
      <form id={formId} onSubmit={submit} className="space-y-4">
        {error ? <InlineBanner tone="crit" title={error} /> : null}
        <p className="text-sm">
          {approve
            ? `${playerLabel(decision.request)} получит роль whitelist${decision.request.server_id ? ' на сервере заявки' : ' на всех серверах'}.`
            : `${playerLabel(decision.request)} увидит, что заявка отклонена, и сможет подать новую.`}
        </p>
        {approve ? (
          <FieldRow label="Действует до" hint="Пусто — бессрочно.">
            <TextInput
              type="datetime-local"
              value={expires}
              onChange={(e) => setExpires(e.target.value)}
            />
          </FieldRow>
        ) : null}
        <FieldRow label="Комментарий (необязательно)">
          <Textarea
            rows={3}
            value={comment}
            maxLength={WHITELIST_COMMENT_MAX}
            onChange={(e) => setComment(e.target.value)}
          />
        </FieldRow>
      </form>
    </Modal>
  );
}
