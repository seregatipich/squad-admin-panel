'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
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
  PageContainer,
  PageHeader,
  Select,
  SkeletonTable,
  Table,
  TableBody,
  TableHead,
  TableRow,
  Td,
  TextInput,
  Th,
  Toolbar,
} from '@/components/ui';
import { classifyLoadFailure, type LoadFailure } from '@/lib/data/access';
import {
  CLAN_ERROR_MESSAGES,
  CLAN_NAME_MAX,
  CLAN_TAG_MAX,
  type ClanDto,
  type ClanSource,
  createClan,
  listClans,
} from '@/lib/data/clans';
import { useHolds } from '@/lib/me-context';
import { describeMutationError } from '@/lib/mutation-error';
import { useCursorList } from '@/lib/use-cursor-list';
import { fromDateTimeInput, priorityBadge, sourceLabel } from './clan-model';

/** Rows per `GET /clans` page. */
export const CLANS_PAGE_LIMIT = 100;

type SourceFilter = '' | ClanSource;

/**
 * `/clans` — every clan from `GET /clans` (`clans:read`), filtered by source. A new clan is
 * `POST /clans` (`clans:manage`): tag, name and an optional priority end. garnison-backend keeps
 * no description, public page, slots or primary server, and has no search or sort.
 */
export default function ClansPage() {
  const router = useRouter();
  const canManageHeld = useHolds('clans:manage');
  const [rejected, setRejected] = useState(false);
  const canManage = canManageHeld && !rejected;
  const [source, setSource] = useState<SourceFilter>('');
  const [failure, setFailure] = useState<LoadFailure | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const sourceSelectId = useId();
  const [now] = useState(() => Date.now());

  const fetchPage = useCallback(
    async (cursor: string | null) => {
      const page = await listClans({
        source: source || undefined,
        cursor,
        limit: CLANS_PAGE_LIMIT,
      });
      return { items: [...page.items], nextCursor: page.next_cursor };
    },
    [source],
  );
  const list = useCursorList<ClanDto>({
    fetchPage,
    getId: (clan) => clan.id,
    onRestart: () => setFailure(null),
    onFirstPageError: (error) => {
      setFailure(classifyLoadFailure(error));
      return true;
    },
  });

  const body = failure ? (
    <LoadFailureState failure={failure} subject="список кланов" onRetry={list.loadFirstPage} />
  ) : list.loading ? (
    <Card padding="none">
      <SkeletonTable rows={5} cols={5} label="Загрузка кланов" />
    </Card>
  ) : list.items.length === 0 ? (
    <Card padding="none">
      <EmptyState
        title={source ? 'Кланов этого источника нет' : 'Кланов пока нет'}
        description={
          source
            ? 'Выберите другой источник или покажите все кланы.'
            : canManage
              ? 'Создайте клан кнопкой «Новый клан» или подключите RNSquadJS — его кланы появятся здесь сами.'
              : 'Кланы появятся, когда их создадут в панели или пришлёт RNSquadJS.'
        }
        action={
          source ? (
            <Button size="sm" onClick={() => setSource('')}>
              Показать все
            </Button>
          ) : undefined
        }
      />
    </Card>
  ) : (
    <Card padding="none">
      <Table ariaLabel="Кланы">
        <TableHead>
          <tr>
            <Th>Тег</Th>
            <Th>Название</Th>
            <Th>Источник</Th>
            <Th align="right">Участников</Th>
            <Th>Приоритет</Th>
          </tr>
        </TableHead>
        <TableBody>
          {list.items.map((clan) => {
            const priority = priorityBadge(clan, now);
            return (
              <TableRow key={clan.id}>
                <Td className="font-mono text-sm">{clan.tag}</Td>
                <Td>
                  <Link
                    href={`/clans/${clan.id}`}
                    className="font-medium underline-offset-2 hover:underline"
                  >
                    {clan.name}
                  </Link>
                </Td>
                <Td className="text-ink-2">{sourceLabel(clan.source)}</Td>
                <Td align="right" className="tabular-nums">
                  {clan.member_count}
                </Td>
                <Td>
                  {priority ? (
                    <Badge tone={priority.tone} size="sm">
                      {priority.label}
                    </Badge>
                  ) : (
                    <span className="text-ink-3">—</span>
                  )}
                </Td>
              </TableRow>
            );
          })}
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
    <PageContainer width="wide">
      <PageHeader
        title="Кланы"
        subtitle="Кланы панели и кланы из RNSquadJS. Приоритет даёт участникам резервный слот до указанной даты."
        actions={
          canManage ? (
            <Button variant="primary" onClick={() => setCreateOpen(true)}>
              Новый клан
            </Button>
          ) : undefined
        }
      />
      <Toolbar
        filters={
          <>
            <label htmlFor={sourceSelectId} className="sr-only">
              Источник
            </label>
            <Select
              id={sourceSelectId}
              value={source}
              onChange={(event) => setSource(event.target.value as SourceFilter)}
            >
              <option value="">Все источники</option>
              <option value="panel">Панель</option>
              <option value="rnsquadjs">RNSquadJS</option>
            </Select>
          </>
        }
      />
      {body}
      {canManage && createOpen ? (
        <CreateClanModal
          onClose={() => setCreateOpen(false)}
          onCreated={(clan) => router.push(`/clans/${clan.id}`)}
          onRejected={() => {
            setCreateOpen(false);
            setRejected(true);
          }}
        />
      ) : null}
    </PageContainer>
  );
}

function CreateClanModal({
  onClose,
  onCreated,
  onRejected,
}: {
  onClose: () => void;
  onCreated: (clan: ClanDto) => void;
  onRejected: () => void;
}) {
  const formId = useId();
  const [tag, setTag] = useState('');
  const [name, setName] = useState('');
  const [priority, setPriority] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!tag.trim() || !name.trim()) {
      setError('Укажите тег и название.');
      return;
    }
    const until = fromDateTimeInput(priority);
    if (until === undefined) {
      setError('Не удалось прочитать дату окончания приоритета.');
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const clan = await createClan({
        tag: tag.trim(),
        name: name.trim(),
        priority_expires_at: until,
      });
      onCreated(clan);
    } catch (thrown) {
      const described = describeMutationError(thrown, CLAN_ERROR_MESSAGES);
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
      title="Новый клан"
      size="md"
      mobileFullscreen
      closeLabel="Закрыть окно"
      footer={
        <>
          <Button onClick={onClose} disabled={submitting}>
            Отмена
          </Button>
          <Button type="submit" form={formId} variant="primary" loading={submitting}>
            Создать
          </Button>
        </>
      }
    >
      <form id={formId} onSubmit={submit} className="space-y-4">
        {error ? <InlineBanner tone="crit" title={error} /> : null}
        <div className="grid gap-4 sm:grid-cols-[10rem_1fr]">
          <FieldRow label="Тег">
            <TextInput
              value={tag}
              maxLength={CLAN_TAG_MAX}
              onChange={(e) => setTag(e.target.value)}
            />
          </FieldRow>
          <FieldRow label="Название">
            <TextInput
              value={name}
              maxLength={CLAN_NAME_MAX}
              onChange={(e) => setName(e.target.value)}
            />
          </FieldRow>
        </div>
        <FieldRow label="Приоритет до" hint="Пусто — без приоритета.">
          <TextInput
            type="datetime-local"
            value={priority}
            onChange={(e) => setPriority(e.target.value)}
          />
        </FieldRow>
      </form>
    </Modal>
  );
}
