'use client';

import { useCallback, useEffect, useState } from 'react';
import {
  AlertDialog,
  Badge,
  Button,
  Card,
  CardBody,
  CardHeader,
  EmptyState,
  InlineBanner,
  SafeExternalLink,
  Skeleton,
  Textarea,
} from '@/components/ui';
import { apiFetch, apiResult, apiSend } from '@/lib/api';
import { formatDateTimeRu } from '@/lib/format';
import { describeLoadError } from '@/lib/load-error';
import { moderationActionLabel, moderationActionTone } from '@/lib/moderation-actions';
import { invalidateReadCache } from '@/lib/read-cache';
import {
  authorLabel,
  canDetachEvidence,
  detachEvidenceUrl,
  evidenceLabel,
  MODERATION_HISTORY_PAGE_SIZE,
  type ModerationEvidence,
  type ModerationHistoryAction,
  mediaStreamUrl,
  moderationActionsUrl,
} from './moderation-history';

interface ModerationHistoryResponse {
  actions: ModerationHistoryAction[];
}

interface DetachTarget {
  actionId: string;
  mediaId: string;
  label: string;
}

/** Типы журнала, которые считаются баном и могут быть отменены разбаном. */
const BAN_ACTION_TYPES = new Set(['ban', 'name_ban', 'ip_ban']);

function EvidenceBody({ item }: { item: ModerationEvidence }) {
  if (item.kind === 'external_link') {
    if (!item.external_url) return null;
    return (
      <SafeExternalLink href={item.external_url} className="mt-2 block break-all text-accent" />
    );
  }
  if (item.kind === 'image') {
    return (
      // biome-ignore lint/performance/noImgElement: authenticated /api/v1/media stream, not optimizable by next/image
      <img
        src={mediaStreamUrl(item.id)}
        alt={evidenceLabel(item)}
        className="mt-2 max-h-64 w-full rounded-ctl object-contain"
      />
    );
  }
  return (
    // biome-ignore lint/a11y/useMediaCaption: evidence clips have no authored captions
    <video controls src={mediaStreamUrl(item.id)} className="mt-2 max-h-64 w-full rounded-ctl" />
  );
}

/**
 * «История модерации» player-card section (MOD-3, #60): the per-player
 * `moderation_actions` ledger — action type, reason, author (panel user or
 * worker system label), server and time — with the media evidence attached to
 * each action rendered inline. Uploaded video and image files play/render
 * through the Range-streaming route (`/api/v1/media/:id/stream`, VIDEO-1 #157);
 * external links open in a new tab.
 *
 * The ledger is paged by the API (#441): the first page is loaded on mount
 * and «Показать ещё» follows the cursor of the last row shown. The header count
 * carries a «+» while more rows exist, so a page is never passed off as the
 * whole history.
 *
 * «Открепить» is offered only on evidence the viewer linked themselves — see
 * `canDetachEvidence` for why the `can_manage_media` case cannot be gated
 * client-side today — and asks for confirmation first (#446). A successful
 * detach calls `onEvidenceDetached` so the page can refresh the «Доказательства»
 * section, which lists the same links. The section self-hides on `401`/`403`,
 * matching the other player-card sections.
 */
export function ModerationHistorySection({
  playerId,
  viewerPlayerId,
  canUnban = false,
  onEvidenceDetached,
}: {
  playerId: string;
  viewerPlayerId: string | null;
  /** Зритель держит `mod:unban` — показывать «Разбанить» на активных банах. */
  canUnban?: boolean;
  /** Called after an evidence link was detached on the server. */
  onEvidenceDetached?: () => void;
}) {
  const [actions, setActions] = useState<ModerationHistoryAction[] | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [loadMoreError, setLoadMoreError] = useState<string | null>(null);
  const [hidden, setHidden] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [detachError, setDetachError] = useState<string | null>(null);
  const [detachTarget, setDetachTarget] = useState<DetachTarget | null>(null);
  const [detaching, setDetaching] = useState(false);
  const [unbanTarget, setUnbanTarget] = useState<ModerationHistoryAction | null>(null);
  const [unbanReason, setUnbanReason] = useState('');
  const [unbanBusy, setUnbanBusy] = useState(false);
  const [unbanError, setUnbanError] = useState<string | null>(null);

  const load = useCallback(() => {
    let cancelled = false;
    setLoading(true);
    setHidden(false);
    setError(null);
    apiResult<ModerationHistoryResponse>(moderationActionsUrl(playerId, null))
      .then((res) => {
        if (res.ok) return res.data;
        if (res.error.status === 401 || res.error.status === 403) {
          setHidden(true);
          return null;
        }
        throw res.error;
      })
      .then((body) => {
        if (cancelled || !body) return;
        setActions(body.actions.slice(0, MODERATION_HISTORY_PAGE_SIZE));
        setHasMore(body.actions.length > MODERATION_HISTORY_PAGE_SIZE);
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(describeLoadError(err));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [playerId]);

  useEffect(() => load(), [load]);

  async function loadMore() {
    const cursor = actions?.at(-1)?.id;
    if (!cursor) return;
    setLoadingMore(true);
    setLoadMoreError(null);
    try {
      const body = await apiFetch<ModerationHistoryResponse>(
        moderationActionsUrl(playerId, cursor),
      );
      const page = body.actions.slice(0, MODERATION_HISTORY_PAGE_SIZE);
      setActions((current) => {
        const known = new Set((current ?? []).map((row) => row.id));
        return [...(current ?? []), ...page.filter((row) => !known.has(row.id))];
      });
      setHasMore(body.actions.length > MODERATION_HISTORY_PAGE_SIZE);
    } catch (err) {
      setLoadMoreError(describeLoadError(err));
    } finally {
      setLoadingMore(false);
    }
  }

  async function detach(target: DetachTarget) {
    const { actionId, mediaId } = target;
    setDetaching(true);
    setDetachError(null);
    try {
      const res = await apiResult<void>(detachEvidenceUrl(mediaId, actionId), {
        method: 'DELETE',
        discardBody: true,
      });
      if (!res.ok) {
        if (res.error.status === 403) {
          setDetachError('Недостаточно прав, чтобы открепить это доказательство.');
          return;
        }
        throw res.error;
      }
      setActions((current) =>
        current === null
          ? current
          : current.map((action) => {
              if (action.id !== actionId) return action;
              const evidence = action.evidence.filter((item) => item.id !== mediaId);
              return { ...action, evidence, evidence_count: evidence.length };
            }),
      );
      invalidateReadCache(`/api/v1/players/${playerId}`);
      onEvidenceDetached?.();
    } catch (err) {
      setDetachError(describeLoadError(err));
    } finally {
      setDetaching(false);
      setDetachTarget(null);
    }
  }

  /** Разбан — обратимая запись в журнал; причина обязательна схемой API. */
  async function submitUnban() {
    if (!unbanTarget || unbanBusy) return;
    const trimmed = unbanReason.trim();
    if (!trimmed) {
      setUnbanError('Укажите причину разбана — она попадёт в журнал.');
      return;
    }
    setUnbanBusy(true);
    setUnbanError(null);
    try {
      await apiSend(`/api/v1/moderation-actions/${unbanTarget.id}/revert`, {
        method: 'POST',
        json: { reason: trimmed },
      });
      // Журнал и прогретые чтения этого игрока устарели — оба сбрасываем.
      invalidateReadCache(`/api/v1/players/${playerId}`);
      setUnbanTarget(null);
      setUnbanReason('');
      load();
    } catch (err) {
      setUnbanError(describeLoadError(err));
    } finally {
      setUnbanBusy(false);
    }
  }

  if (hidden) return null;

  return (
    <Card padding="none" as="section">
      <CardHeader
        title="История модерации"
        count={actions && actions.length > 0 ? `${actions.length}${hasMore ? '+' : ''}` : undefined}
      />
      <CardBody className="space-y-3">
        {detachError ? <InlineBanner tone="crit" title={detachError} /> : null}

        {error ? (
          <InlineBanner
            tone="crit"
            title="Не удалось загрузить историю модерации"
            description={error}
            action={
              <Button size="sm" onClick={() => load()}>
                Повторить
              </Button>
            }
          />
        ) : loading ? (
          <Skeleton variant="block" count={2} label="Загрузка истории модерации" />
        ) : !actions || actions.length === 0 ? (
          <EmptyState
            title="Действий модерации нет"
            description="К этому игроку панель ещё не применяла ни предупреждений, ни банов."
          />
        ) : (
          <ul className="space-y-2">
            {actions.map((action) => (
              <li key={action.id} className="rounded-ctl border border-line p-2 text-[13px]">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="flex flex-wrap items-center gap-2">
                    <Badge size="sm" tone={moderationActionTone(action.action_type)}>
                      {moderationActionLabel(action.action_type)}
                    </Badge>
                    {action.reverted_at ? <Badge size="sm">отменено</Badge> : null}
                  </span>
                  <span className="text-xs text-ink-3">{formatDateTimeRu(action.created_at)}</span>
                </div>

                {action.reason ? <p className="mt-1 text-ink-2">{action.reason}</p> : null}

                <div className="mt-1 flex flex-wrap items-center justify-between gap-2 text-xs text-ink-3">
                  <span>
                    {authorLabel(action.author)}
                    {action.server ? ` · ${action.server.name ?? action.server.id}` : ''}
                  </span>
                  {canUnban && !action.reverted_at && BAN_ACTION_TYPES.has(action.action_type) ? (
                    <Button
                      size="sm"
                      variant="success"
                      onClick={() => {
                        setUnbanError(null);
                        setUnbanReason('');
                        setUnbanTarget(action);
                      }}
                    >
                      Разбанить
                    </Button>
                  ) : null}
                </div>

                {action.evidence.length > 0 ? (
                  <ul className="mt-2 space-y-2">
                    {action.evidence.map((item) => (
                      <li key={item.id} className="rounded-ctl border border-line p-2">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="text-ink-2">{evidenceLabel(item)}</span>
                          {canDetachEvidence(item.linked_by_player_id, viewerPlayerId) ? (
                            <Button
                              size="sm"
                              onClick={() =>
                                setDetachTarget({
                                  actionId: action.id,
                                  mediaId: item.id,
                                  label: evidenceLabel(item),
                                })
                              }
                            >
                              Открепить
                            </Button>
                          ) : null}
                        </div>
                        <EvidenceBody item={item} />
                      </li>
                    ))}
                  </ul>
                ) : null}
              </li>
            ))}
          </ul>
        )}

        {actions && hasMore && !error ? (
          <div className="space-y-2">
            {loadMoreError ? (
              <InlineBanner
                tone="crit"
                title="Не удалось загрузить следующую страницу"
                description={loadMoreError}
              />
            ) : null}
            <Button size="sm" loading={loadingMore} onClick={() => void loadMore()}>
              Показать ещё
            </Button>
          </div>
        ) : null}
      </CardBody>

      <AlertDialog
        open={detachTarget !== null}
        onClose={() => setDetachTarget(null)}
        title="Открепить доказательство?"
        body={
          detachTarget
            ? `«${detachTarget.label}» больше не будет привязано к этому действию модерации. Сам файл останется в медиатеке.`
            : ''
        }
        confirmLabel="Открепить доказательство"
        cancelLabel="Отмена"
        tone="destructive"
        busy={detaching}
        onConfirm={() => (detachTarget ? detach(detachTarget) : undefined)}
      />

      <AlertDialog
        open={unbanTarget !== null}
        onClose={() => setUnbanTarget(null)}
        title="Разбанить игрока"
        body={
          <div className="space-y-3">
            <p>
              {moderationActionLabel(unbanTarget?.action_type ?? 'ban')}
              {unbanTarget?.server
                ? ` на «${unbanTarget.server.name ?? unbanTarget.server.id}»`
                : ''}
              {unbanTarget?.reason ? ` (${unbanTarget.reason})` : ''} будет отменён.
            </p>
            <Textarea
              aria-label="Причина разбана"
              value={unbanReason}
              onChange={(e) => setUnbanReason(e.target.value)}
              maxLength={300}
              rows={2}
              placeholder="Причина разбана"
              invalid={unbanError !== null}
            />
            {unbanError ? <p className="text-xs text-crit">{unbanError}</p> : null}
          </div>
        }
        confirmLabel="Разбанить"
        cancelLabel="Отмена"
        tone="default"
        busy={unbanBusy}
        onConfirm={() => void submitUnban()}
      />
    </Card>
  );
}
