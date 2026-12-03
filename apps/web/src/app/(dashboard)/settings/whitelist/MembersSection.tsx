'use client';

import { useCallback, useId, useState } from 'react';
import { LoadFailureState } from '@/components/LoadFailureState';
import {
  AlertDialog,
  Badge,
  Button,
  Card,
  EmptyState,
  FieldRow,
  InlineBanner,
  Modal,
  Select,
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
import { classifyLoadFailure, type LoadFailure } from '@/lib/data/access';
import type { ServerRef } from '@/lib/data/dto';
import {
  addWhitelistMember,
  listWhitelistMembers,
  removeWhitelistMember,
  WHITELIST_COMMENT_MAX,
  WHITELIST_ERROR_MESSAGES,
  type WhitelistMemberView,
} from '@/lib/data/whitelist';
import { formatDateOrDash } from '@/lib/format';
import { describeMutationError } from '@/lib/mutation-error';
import { useCursorList } from '@/lib/use-cursor-list';
import { fromDateTimeInput, isExpired, playerLabel, serverLabel } from './whitelist-model';

/** Rows per `GET /whitelist/members` page. */
export const MEMBERS_PAGE_LIMIT = 100;

/**
 * Active holders of the whitelist role (`GET /whitelist/members`). A member is added by player id,
 * SteamID64 or EOS ID (`POST /whitelist/members`) and removed by assignment
 * (`DELETE /whitelist/members/{id}`).
 */
export function MembersSection({
  serverId,
  servers,
  serverNames,
  canManage,
  addOpen,
  onAddClose,
  onRejected,
}: {
  serverId: string;
  servers: readonly ServerRef[];
  serverNames: ReadonlyMap<string, string>;
  canManage: boolean;
  addOpen: boolean;
  onAddClose: () => void;
  onRejected: () => void;
}) {
  const [failure, setFailure] = useState<LoadFailure | null>(null);
  const [pendingRemove, setPendingRemove] = useState<WhitelistMemberView | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [now] = useState(() => Date.now());

  const fetchPage = useCallback(
    async (cursor: string | null) => {
      const page = await listWhitelistMembers({
        serverId: serverId || undefined,
        cursor,
        limit: MEMBERS_PAGE_LIMIT,
      });
      return { items: [...page.items], nextCursor: page.next_cursor };
    },
    [serverId],
  );
  const list = useCursorList<WhitelistMemberView>({
    fetchPage,
    getId: (member) => member.assignment_id,
    onRestart: () => setFailure(null),
    onFirstPageError: (thrown) => {
      setFailure(classifyLoadFailure(thrown));
      return true;
    },
  });

  async function remove(member: WhitelistMemberView) {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await removeWhitelistMember(member.assignment_id);
      list.setItems((items) => items.filter((m) => m.assignment_id !== member.assignment_id));
      setNotice(`${playerLabel(member)} убран из whitelist.`);
    } catch (thrown) {
      const described = describeMutationError(thrown, WHITELIST_ERROR_MESSAGES);
      if (described.rejected) onRejected();
      setError(described.message);
    } finally {
      setBusy(false);
      setPendingRemove(null);
    }
  }

  const banners = (
    <>
      {error ? <InlineBanner tone="crit" title={error} /> : null}
      {notice ? (
        <InlineBanner
          tone="good"
          title={notice}
          onDismiss={() => setNotice(null)}
          dismissLabel="Скрыть"
        />
      ) : null}
    </>
  );

  const body = failure ? (
    <LoadFailureState failure={failure} subject="список whitelist" onRetry={list.loadFirstPage} />
  ) : list.loading ? (
    <Card padding="none">
      <SkeletonTable rows={5} cols={5} label="Загрузка whitelist" />
    </Card>
  ) : list.items.length === 0 ? (
    <Card padding="none">
      <EmptyState
        title={serverId ? 'На этом сервере whitelist пуст' : 'В whitelist пока никого'}
        description={
          serverId
            ? 'Фильтр по серверу показывает только выдачи на этот сервер, общие в него не входят.'
            : canManage
              ? 'Добавьте игрока кнопкой «Добавить игрока» или одобрите заявку на вкладке «Заявки».'
              : 'Игроки появятся здесь, когда администраторы одобрят заявки.'
        }
      />
    </Card>
  ) : (
    <Card padding="none">
      <Table ariaLabel="Участники whitelist">
        <TableHead>
          <tr>
            <Th>Игрок</Th>
            <Th>Сервер</Th>
            <Th>Действует до</Th>
            <Th>Комментарий</Th>
            <Th>Выдан</Th>
            {canManage ? <Th align="right">Действия</Th> : null}
          </tr>
        </TableHead>
        <TableBody>
          {list.items.map((member) => (
            <TableRow key={member.assignment_id}>
              <Td>
                <div className="font-medium">{playerLabel(member)}</div>
                {member.steam_id && member.player_name ? (
                  <div className="font-mono text-xs text-ink-3">{member.steam_id}</div>
                ) : null}
              </Td>
              <Td className="text-ink-2">{serverLabel(member.server_id, serverNames)}</Td>
              <Td className="whitespace-nowrap">
                {member.expires_at === null ? (
                  <span className="text-ink-2">Бессрочно</span>
                ) : isExpired(member.expires_at, now) ? (
                  <Badge tone="neutral" size="sm">
                    Истёк {formatDateOrDash(member.expires_at)}
                  </Badge>
                ) : (
                  formatDateOrDash(member.expires_at)
                )}
              </Td>
              <Td className="max-w-xs break-words text-sm">
                {member.comment ?? <span className="text-ink-3">—</span>}
              </Td>
              <Td className="whitespace-nowrap text-ink-2">
                {formatDateOrDash(member.created_at)}
              </Td>
              {canManage ? (
                <Td align="right">
                  <Button size="sm" variant="ghost" onClick={() => setPendingRemove(member)}>
                    Убрать
                  </Button>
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

  return (
    <>
      {banners}
      {body}
      <AlertDialog
        open={pendingRemove !== null}
        onClose={() => {
          if (!busy) setPendingRemove(null);
        }}
        title="Убрать из whitelist"
        body={
          pendingRemove ? (
            <>
              {playerLabel(pendingRemove)} потеряет whitelist (
              {serverLabel(pendingRemove.server_id, serverNames).toLowerCase()}).
            </>
          ) : null
        }
        confirmLabel="Убрать"
        busy={busy}
        onConfirm={() => {
          if (pendingRemove) void remove(pendingRemove);
        }}
      />
      {canManage && addOpen ? (
        <AddMemberModal
          servers={servers}
          onClose={onAddClose}
          onAdded={(member) => {
            onAddClose();
            setNotice(`${playerLabel(member)} добавлен в whitelist.`);
            list.loadFirstPage();
          }}
          onRejected={() => {
            onAddClose();
            onRejected();
          }}
        />
      ) : null}
    </>
  );
}

function AddMemberModal({
  servers,
  onClose,
  onAdded,
  onRejected,
}: {
  servers: readonly ServerRef[];
  onClose: () => void;
  onAdded: (member: WhitelistMemberView) => void;
  onRejected: () => void;
}) {
  const formId = useId();
  const [player, setPlayer] = useState('');
  const [serverId, setServerId] = useState('');
  const [expires, setExpires] = useState('');
  const [comment, setComment] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!player.trim()) {
      setError('Укажите игрока.');
      return;
    }
    const expiresAt = fromDateTimeInput(expires);
    if (expiresAt === undefined) {
      setError('Не удалось прочитать дату окончания.');
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const member = await addWhitelistMember({
        player: player.trim(),
        server_id: serverId || null,
        expires_at: expiresAt,
        comment: comment.trim() || null,
      });
      onAdded(member);
    } catch (thrown) {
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
      title="Добавить в whitelist"
      size="md"
      mobileFullscreen
      closeLabel="Закрыть окно"
      footer={
        <>
          <Button onClick={onClose} disabled={submitting}>
            Отмена
          </Button>
          <Button type="submit" form={formId} variant="primary" loading={submitting}>
            Добавить
          </Button>
        </>
      }
    >
      <form id={formId} onSubmit={submit} className="space-y-4">
        {error ? <InlineBanner tone="crit" title={error} /> : null}
        <FieldRow label="Игрок" hint="SteamID64, EOS ID или номер игрока в панели.">
          <TextInput
            value={player}
            onChange={(e) => setPlayer(e.target.value)}
            className="font-mono"
          />
        </FieldRow>
        <FieldRow label="Сервер">
          <Select value={serverId} onChange={(e) => setServerId(e.target.value)}>
            <option value="">Все серверы</option>
            {servers.map((server) => (
              <option key={server.id} value={server.id}>
                {server.name}
              </option>
            ))}
          </Select>
        </FieldRow>
        <FieldRow label="Действует до" hint="Пусто — бессрочно.">
          <TextInput
            type="datetime-local"
            value={expires}
            onChange={(e) => setExpires(e.target.value)}
          />
        </FieldRow>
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
