'use client';

import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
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
  PageContainer,
  PageHeader,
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
import {
  addClanMembers,
  CLAN_ERROR_MESSAGES,
  CLAN_MEMBERS_PER_REQUEST,
  CLAN_NAME_MAX,
  CLAN_TAG_MAX,
  type ClanDto,
  type ClanMemberDto,
  type ClanPatchRequest,
  deleteClan,
  getClan,
  isPanelClan,
  listClanMembers,
  parsePlayerList,
  removeClanMember,
  updateClan,
} from '@/lib/data/clans';
import { formatDateOrDash } from '@/lib/format';
import { useHolds } from '@/lib/me-context';
import { describeMutationError } from '@/lib/mutation-error';
import { useCursorList } from '@/lib/use-cursor-list';
import { usePolledResource } from '@/lib/use-polled-resource';
import {
  fromDateTimeInput,
  memberLabel,
  priorityBadge,
  sourceLabel,
  toDateTimeInput,
} from '../clan-model';

/** Rows per `GET /clans/{id}/members` page. */
export const MEMBERS_PAGE_LIMIT = 100;

/**
 * `/clans/{id}` — a clan (`GET /clans/{id}`) and its members (`GET /clans/{id}/members`).
 * With `clans:manage`: priority of any clan; tag, name, members and deletion of a `panel` clan.
 */
export default function ClanPage() {
  const params = useParams<{ id: string }>();
  const id = Number(params.id);
  const validId = Number.isInteger(id) && id > 0;
  const router = useRouter();
  const canManageHeld = useHolds('clans:manage');
  const [rejected, setRejected] = useState(false);
  const canManage = canManageHeld && !rejected;
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [membersFailure, setMembersFailure] = useState<LoadFailure | null>(null);
  const [addOpen, setAddOpen] = useState(false);
  const [pendingRemove, setPendingRemove] = useState<ClanMemberDto | null>(null);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [now] = useState(() => Date.now());

  const clan = usePolledResource(validId ? `clan:${id}` : null, (signal) =>
    getClan(id, { signal }),
  );
  const fetchPage = useCallback(
    async (cursor: string | null) => {
      if (!validId) return { items: [], nextCursor: null };
      const page = await listClanMembers(id, { cursor, limit: MEMBERS_PAGE_LIMIT });
      return { items: [...page.items], nextCursor: page.next_cursor };
    },
    [id, validId],
  );
  const members = useCursorList<ClanMemberDto>({
    fetchPage,
    getId: (member) => member.player_id,
    onRestart: () => setMembersFailure(null),
    onFirstPageError: (thrown) => {
      setMembersFailure(classifyLoadFailure(thrown));
      return true;
    },
  });

  /** Runs one change; reloads the clan; returns whether it succeeded. */
  async function run(action: () => Promise<unknown>, done: string): Promise<boolean> {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await action();
    } catch (thrown) {
      const described = describeMutationError(thrown, CLAN_ERROR_MESSAGES);
      if (described.rejected) setRejected(true);
      setError(described.message);
      return false;
    } finally {
      setBusy(false);
    }
    setNotice(done);
    await clan.refresh();
    return true;
  }

  if (!validId) {
    return (
      <PageContainer>
        <EmptyState title="Клан не найден" description="В адресе нет номера клана." />
      </PageContainer>
    );
  }

  const data = clan.data;
  if (!data) {
    return (
      <PageContainer width="wide">
        {clan.error ? (
          <LoadFailureState
            failure={classifyLoadFailure(clan.error)}
            subject="клан"
            onRetry={() => void clan.refresh()}
          />
        ) : (
          <Card padding="none">
            <SkeletonTable rows={4} cols={3} label="Загрузка клана" />
          </Card>
        )}
      </PageContainer>
    );
  }

  const panel = isPanelClan(data);
  const priority = priorityBadge(data, now);
  const canEditMembers = canManage && panel;

  return (
    <PageContainer width="wide">
      <PageHeader
        title={`[${data.tag}] ${data.name}`}
        subtitle={`Источник: ${sourceLabel(data.source)} · участников: ${data.member_count} · создан ${formatDateOrDash(data.created_at)}`}
        actions={
          canEditMembers ? (
            <Button variant="primary" onClick={() => setAddOpen(true)}>
              Добавить участников
            </Button>
          ) : undefined
        }
      />
      <div className="flex flex-wrap gap-2">
        <Badge tone="neutral" size="sm">
          {sourceLabel(data.source)}
        </Badge>
        {priority ? (
          <Badge tone={priority.tone} size="sm">
            {priority.label}
          </Badge>
        ) : (
          <Badge tone="neutral" size="sm">
            Без приоритета
          </Badge>
        )}
      </div>
      {!panel ? (
        <InlineBanner
          tone="info"
          title="Клан ведёт RNSquadJS"
          description="Состав, тег и название приходят из его снимков. В панели можно задать только приоритет."
        />
      ) : null}
      {notice ? <InlineBanner tone="good" title={notice} /> : null}
      {error ? <InlineBanner tone="crit" title={error} /> : null}

      <Card padding="none">
        <h2 className="px-4 pt-4 text-sm font-semibold">Участники</h2>
        {membersFailure ? (
          <LoadFailureState
            failure={membersFailure}
            subject="состав клана"
            onRetry={members.loadFirstPage}
          />
        ) : members.loading ? (
          <SkeletonTable rows={4} cols={3} label="Загрузка участников" />
        ) : members.items.length === 0 ? (
          <EmptyState
            title="В клане пока никого нет"
            description={
              canEditMembers
                ? 'Добавьте игроков кнопкой «Добавить участников» — по SteamID64, EOS ID или номеру игрока.'
                : panel
                  ? 'Участников добавляет администратор с правом clans:manage.'
                  : 'Состав появится со следующим снимком RNSquadJS.'
            }
          />
        ) : (
          <>
            <Table ariaLabel="Участники клана">
              <TableHead>
                <tr>
                  <Th>Игрок</Th>
                  <Th>SteamID64 / EOS ID</Th>
                  <Th>В клане с</Th>
                  {canEditMembers ? <Th align="right">Действия</Th> : null}
                </tr>
              </TableHead>
              <TableBody>
                {members.items.map((member) => (
                  <TableRow key={member.player_id}>
                    <Td>
                      <Link
                        href={`/all-players/${member.player_id}`}
                        className="font-medium underline-offset-2 hover:underline"
                      >
                        {memberLabel(member)}
                      </Link>
                    </Td>
                    <Td className="font-mono text-xs text-ink-2">
                      {member.steam_id ?? member.eos_id ?? '—'}
                    </Td>
                    <Td className="whitespace-nowrap text-ink-2">
                      {formatDateOrDash(member.joined_at)}
                    </Td>
                    {canEditMembers ? (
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
            {members.error ? (
              <div className="p-3">
                <InlineBanner tone="crit" title={members.error} />
              </div>
            ) : null}
            {members.nextCursor ? (
              <div className="flex justify-center p-3">
                <Button size="sm" loading={members.loadingMore} onClick={members.requestMore}>
                  Показать ещё
                </Button>
              </div>
            ) : null}
          </>
        )}
      </Card>

      {canManage ? (
        <ClanSettingsCard
          key={data.updated_at}
          clan={data}
          busy={busy}
          onSave={(patch) => run(() => updateClan(id, patch), 'Клан сохранён.')}
          onDelete={() => setDeleteOpen(true)}
        />
      ) : null}

      <AlertDialog
        open={pendingRemove !== null}
        onClose={() => {
          if (!busy) setPendingRemove(null);
        }}
        title="Убрать из клана"
        body={
          pendingRemove ? (
            <>
              {memberLabel(pendingRemove)} перестанет быть участником клана «{data.name}»
              {priority?.tone === 'good' ? ' и потеряет резервный слот' : ''}.
            </>
          ) : null
        }
        confirmLabel="Убрать"
        busy={busy}
        onConfirm={() => {
          const member = pendingRemove;
          if (!member) return;
          void run(
            () => removeClanMember(id, member.player_id),
            `${memberLabel(member)} больше не в клане.`,
          ).then((ok) => {
            setPendingRemove(null);
            if (ok)
              members.setItems((items) => items.filter((m) => m.player_id !== member.player_id));
          });
        }}
      />

      <AlertDialog
        open={deleteOpen}
        onClose={() => {
          if (!busy) setDeleteOpen(false);
        }}
        title="Удалить клан"
        body={<>Клан «{data.name}» и его состав будут удалены безвозвратно.</>}
        confirmLabel="Удалить клан"
        busy={busy}
        challenge={{ expected: data.tag, label: 'Повторите тег клана', hint: data.tag }}
        onConfirm={() => {
          void run(() => deleteClan(id), 'Клан удалён.').then((ok) => {
            setDeleteOpen(false);
            if (ok) router.push('/clans');
          });
        }}
      />

      {canEditMembers && addOpen ? (
        <AddMembersModal
          clanName={data.name}
          busy={busy}
          onClose={() => setAddOpen(false)}
          onSubmit={async (players) => {
            const ok = await run(
              () => addClanMembers(id, players),
              players.length === 1
                ? 'Игрок добавлен в клан.'
                : `Добавлено игроков: ${players.length}.`,
            );
            if (ok) {
              setAddOpen(false);
              members.loadFirstPage();
            }
            return ok;
          }}
        />
      ) : null}
    </PageContainer>
  );
}

function ClanSettingsCard({
  clan,
  busy,
  onSave,
  onDelete,
}: {
  clan: ClanDto;
  busy: boolean;
  onSave: (patch: ClanPatchRequest) => Promise<boolean>;
  onDelete: () => void;
}) {
  const panel = isPanelClan(clan);
  const formId = useId();
  const [tag, setTag] = useState(clan.tag);
  const [name, setName] = useState(clan.name);
  const [priority, setPriority] = useState(toDateTimeInput(clan.priority_expires_at));
  const [error, setError] = useState<string | null>(null);

  function patchFromForm(): ClanPatchRequest | string {
    const patch: ClanPatchRequest = {};
    if (panel && tag.trim() !== clan.tag) {
      if (!tag.trim()) return 'Тег не может быть пустым.';
      patch.tag = tag.trim();
    }
    if (panel && name.trim() !== clan.name) {
      if (!name.trim()) return 'Название не может быть пустым.';
      patch.name = name.trim();
    }
    if (priority !== toDateTimeInput(clan.priority_expires_at)) {
      const until = fromDateTimeInput(priority);
      if (until === undefined) return 'Не удалось прочитать дату окончания приоритета.';
      patch.priority_expires_at = until;
    }
    return patch;
  }

  const draft = patchFromForm();
  const dirty = typeof draft === 'string' || Object.keys(draft).length > 0;

  return (
    <Card>
      <form
        id={formId}
        className="space-y-4"
        onSubmit={(event) => {
          event.preventDefault();
          if (typeof draft === 'string') {
            setError(draft);
            return;
          }
          setError(null);
          void onSave(draft);
        }}
      >
        <h2 className="text-sm font-semibold">Настройки клана</h2>
        {error ? <InlineBanner tone="crit" title={error} /> : null}
        <div className="grid gap-4 sm:grid-cols-[10rem_1fr]">
          <FieldRow label="Тег" hint={panel ? undefined : 'Меняется в RNSquadJS.'}>
            <TextInput
              value={tag}
              maxLength={CLAN_TAG_MAX}
              disabled={!panel}
              onChange={(e) => setTag(e.target.value)}
            />
          </FieldRow>
          <FieldRow label="Название" hint={panel ? undefined : 'Меняется в RNSquadJS.'}>
            <TextInput
              value={name}
              maxLength={CLAN_NAME_MAX}
              disabled={!panel}
              onChange={(e) => setName(e.target.value)}
            />
          </FieldRow>
        </div>
        <FieldRow
          label="Приоритет до"
          hint="Резервный слот для участников. Пусто — без приоритета."
        >
          <div className="flex flex-wrap items-center gap-2">
            <TextInput
              type="datetime-local"
              value={priority}
              onChange={(e) => setPriority(e.target.value)}
            />
            {priority ? (
              <Button size="sm" variant="ghost" onClick={() => setPriority('')}>
                Снять приоритет
              </Button>
            ) : null}
          </div>
        </FieldRow>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Button type="submit" variant="primary" loading={busy} disabled={!dirty}>
            Сохранить
          </Button>
          {panel ? (
            <Button variant="destructive" onClick={onDelete} disabled={busy}>
              Удалить клан…
            </Button>
          ) : null}
        </div>
      </form>
    </Card>
  );
}

function AddMembersModal({
  clanName,
  busy,
  onClose,
  onSubmit,
}: {
  clanName: string;
  busy: boolean;
  onClose: () => void;
  onSubmit: (players: string[]) => Promise<boolean>;
}) {
  const formId = useId();
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const players = parsePlayerList(text);

  return (
    <Modal
      open
      onClose={() => {
        if (!busy) onClose();
      }}
      title={`Добавить в «${clanName}»`}
      size="md"
      mobileFullscreen
      closeLabel="Закрыть окно"
      footer={
        <>
          <Button onClick={onClose} disabled={busy}>
            Отмена
          </Button>
          <Button type="submit" form={formId} variant="primary" loading={busy}>
            Добавить
          </Button>
        </>
      }
    >
      <form
        id={formId}
        className="space-y-4"
        onSubmit={(event) => {
          event.preventDefault();
          if (players.length === 0) {
            setError('Укажите хотя бы одного игрока.');
            return;
          }
          if (players.length > CLAN_MEMBERS_PER_REQUEST) {
            setError(`За раз можно добавить не больше ${CLAN_MEMBERS_PER_REQUEST} игроков.`);
            return;
          }
          setError(null);
          void onSubmit(players);
        }}
      >
        {error ? <InlineBanner tone="crit" title={error} /> : null}
        <FieldRow
          label="Игроки"
          hint={`SteamID64, EOS ID или номер игрока — через пробел, запятую или с новой строки. До ${CLAN_MEMBERS_PER_REQUEST} за раз.`}
        >
          <Textarea rows={5} value={text} onChange={(e) => setText(e.target.value)} />
        </FieldRow>
        <p className="text-xs text-ink-3 tabular-nums">Распознано: {players.length}</p>
      </form>
    </Modal>
  );
}
