'use client';

import { useId, useState } from 'react';
import { LoadFailureState } from '@/components/LoadFailureState';
import { ListCard, ResponsiveList, type RowAction, RowActions } from '@/components/templates';
import {
  AlertDialog,
  Badge,
  Button,
  Card,
  CardBody,
  CardHeader,
  DateField,
  EmptyState,
  FieldRow,
  InlineBanner,
  Modal,
  PageHeader,
  SkeletonTable,
  Table,
  TableBody,
  TableHead,
  TableRow,
  Td,
  TextInput,
  Th,
} from '@/components/ui';
import { classifyLoadFailure } from '@/lib/data/access';
import {
  createSeason,
  listSeasons,
  type SeasonDto,
  type SeasonState,
  updateSeason,
} from '@/lib/data/stats';
import { useHolds } from '@/lib/me-context';
import { describeMutationError } from '@/lib/mutation-error';
import { usePolledResource } from '@/lib/use-polled-resource';

interface FormState {
  name: string;
  startsAt: string;
  endsAt: string;
}

const EMPTY_FORM: FormState = { name: '', startsAt: '', endsAt: '' };

const STATUS_LABELS: Record<SeasonState, string> = {
  upcoming: 'Запланирован',
  active: 'Активный',
  closed: 'Закрыт',
};

/** Тон дублирует подпись статуса, а не заменяет её (§5). */
const STATUS_TONE: Record<SeasonState, 'good' | 'accent' | 'neutral'> = {
  upcoming: 'accent',
  active: 'good',
  closed: 'neutral',
};

/** Machine codes of `PATCH /seasons/{id}` (`stats/service.rs:526`). */
const ERROR_MESSAGES: Record<string, string> = {
  season_closed: 'Закрытый сезон можно только переименовать.',
  invalid_transition: 'Сезон переходит из «запланирован» в «активный», затем в «закрыт».',
  season_active: 'Активный сезон уже есть — сначала закройте текущий.',
  not_found: 'Сезон не найден.',
};

/** `YYYY-MM-DD` from a `<input type="date">` to the ISO instant the API takes. */
function dayToIso(day: string): string {
  return `${day}T00:00:00.000Z`;
}

function isoToDay(iso: string): string {
  return iso.slice(0, 10);
}

/*
 * Границы сезона хранятся как полночь UTC (`dayToIso`), поэтому и показываются
 * в UTC: в поясе браузера западнее UTC дата сместилась бы на предыдущий день.
 */
const dateFmt = new Intl.DateTimeFormat('ru-RU', {
  timeZone: 'UTC',
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
});

function formatRange(season: SeasonDto): string {
  return `${dateFmt.format(new Date(season.starts_at))} — ${dateFmt.format(new Date(season.ends_at))}`;
}

/**
 * Season management on `GET/POST /seasons` and `PATCH /seasons/{id}`. Mutations need `stats:manage`, so
 * the controls render only for an operator holding it and still disappear the first time the API
 * answers 401/403. A season moves `upcoming → active → closed`; a closed one only takes a new name.
 */
export default function SeasonsSettingsPage() {
  const resource = usePolledResource('settings:seasons', (signal) => listSeasons({ signal }));
  const { loading, refresh: load } = resource;
  const seasons = resource.data ?? [];
  const canManageHeld = useHolds('stats:manage');
  const [rejected, setRejected] = useState(false);
  const canManage = canManageHeld && !rejected;
  const [form, setForm] = useState<FormState>(EMPTY_FORM);
  const [editing, setEditing] = useState<SeasonDto | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [pendingClose, setPendingClose] = useState<SeasonDto | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const formId = useId();
  const loadFailure = resource.error ? classifyLoadFailure(resource.error) : null;

  function resetForm() {
    setForm(EMPTY_FORM);
    setEditing(null);
    setError(null);
    setFormOpen(false);
  }

  function openCreate() {
    setForm(EMPTY_FORM);
    setEditing(null);
    setError(null);
    setNotice(null);
    setFormOpen(true);
  }

  function startEdit(season: SeasonDto) {
    setEditing(season);
    setError(null);
    setNotice(null);
    setForm({
      name: season.name,
      startsAt: isoToDay(season.starts_at),
      endsAt: isoToDay(season.ends_at),
    });
    setFormOpen(true);
  }

  /** Runs one mutation, then reloads; returns whether it succeeded. */
  async function run(action: () => Promise<unknown>, done: string): Promise<boolean> {
    setError(null);
    setNotice(null);
    try {
      await action();
    } catch (failure) {
      const described = describeMutationError(failure, ERROR_MESSAGES);
      if (described.rejected) setRejected(true);
      else setError(described.message);
      return false;
    }
    setNotice(done);
    await load();
    return true;
  }

  async function submit(event: React.SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    const closed = editing?.state === 'closed';
    if (!form.name.trim() || (!closed && (!form.startsAt || !form.endsAt))) {
      setError('Заполните название и обе даты.');
      return;
    }
    setSubmitting(true);
    const name = form.name.trim();
    const dates = { starts_at: dayToIso(form.startsAt), ends_at: dayToIso(form.endsAt) };
    const ok = editing
      ? await run(
          () => updateSeason(editing.id, closed ? { name } : { name, ...dates }),
          'Сезон обновлён.',
        )
      : await run(() => createSeason({ name, ...dates }), 'Сезон создан.');
    setSubmitting(false);
    if (ok) resetForm();
  }

  async function advance(season: SeasonDto, state: Exclude<SeasonState, 'upcoming'>) {
    setBusyId(season.id);
    await run(
      () => updateSeason(season.id, { state }),
      state === 'active' ? 'Сезон запущен.' : 'Сезон закрыт.',
    );
    setBusyId(null);
    setPendingClose(null);
  }

  if (loadFailure) {
    return (
      <>
        <PageHeader title="Сезоны" />
        <LoadFailureState failure={loadFailure} subject="сезоны" onRetry={() => void load()} />
      </>
    );
  }

  const rowActions = (season: SeasonDto): RowAction[] =>
    !canManage
      ? []
      : [
          { label: 'Изменить', onSelect: () => startEdit(season) },
          ...(season.state === 'upcoming'
            ? [
                {
                  label: 'Запустить',
                  disabled: busyId !== null,
                  onSelect: () => void advance(season, 'active'),
                },
              ]
            : []),
          ...(season.state === 'active'
            ? [
                {
                  label: 'Закрыть…',
                  destructive: true,
                  disabled: busyId !== null,
                  onSelect: () => setPendingClose(season),
                },
              ]
            : []),
        ];

  const statusBadge = (season: SeasonDto) => (
    <Badge tone={STATUS_TONE[season.state]} size="sm">
      {STATUS_LABELS[season.state]}
    </Badge>
  );

  return (
    <>
      <PageHeader
        title="Сезоны"
        subtitle="Именованные интервалы для сезонных лидербордов. Активным может быть только один сезон."
        actions={
          canManage ? (
            <Button variant="primary" onClick={openCreate}>
              Новый сезон
            </Button>
          ) : undefined
        }
      />

      {canManage ? null : (
        <InlineBanner tone="info" title="Управление сезонами требует права stats:manage." />
      )}
      {notice ? <InlineBanner tone="good" title={notice} /> : null}
      {error && !formOpen ? <InlineBanner tone="crit" title={error} /> : null}

      <Card padding="none" as="section">
        <CardHeader title="Все сезоны" count={seasons.length > 0 ? seasons.length : undefined} />
        {loading ? (
          <CardBody padding="sm">
            <SkeletonTable rows={3} cols={4} label="Загрузка сезонов" />
          </CardBody>
        ) : seasons.length === 0 ? (
          <EmptyState
            title="Сезонов пока нет"
            description="Создайте первый сезон кнопкой «Новый сезон» — до этого сезонные лидерборды пусты."
          />
        ) : (
          // На телефоне — карточки (§1.3): «Изменить» и «Закрыть» не уезжают за край.
          <ResponsiveList
            label="Сезоны"
            framed={false}
            items={seasons}
            getKey={(season) => String(season.id)}
            renderCard={(season) => {
              const actions = rowActions(season);
              return (
                <ListCard
                  title={season.name}
                  status={statusBadge(season)}
                  meta={<span>{formatRange(season)}</span>}
                  actions={
                    actions.length > 0 ? (
                      <RowActions
                        label={`Действия: ${season.name}`}
                        title={season.name}
                        cancelLabel="Отмена"
                        actions={actions}
                      />
                    ) : undefined
                  }
                />
              );
            }}
            table={
              <Table ariaLabel="Сезоны">
                <TableHead>
                  <tr>
                    <Th>Название</Th>
                    <Th>Период</Th>
                    <Th>Статус</Th>
                    <Th align="right">Действия</Th>
                  </tr>
                </TableHead>
                <TableBody>
                  {seasons.map((season) => {
                    const actions = rowActions(season);
                    return (
                      <TableRow key={season.id}>
                        <Td>{season.name}</Td>
                        <Td className="whitespace-nowrap text-ink-2">{formatRange(season)}</Td>
                        <Td>{statusBadge(season)}</Td>
                        <Td align="right">
                          {actions.length > 0 ? (
                            <RowActions
                              label={`Действия: ${season.name}`}
                              title={season.name}
                              cancelLabel="Отмена"
                              actions={actions}
                            />
                          ) : (
                            <span className="text-xs text-ink-3">только просмотр</span>
                          )}
                        </Td>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            }
          />
        )}
      </Card>

      <AlertDialog
        open={pendingClose !== null}
        onClose={() => setPendingClose(null)}
        title="Закрыть сезон"
        body={
          pendingClose
            ? `Сезон «${pendingClose.name}» будет закрыт, и вернуть его в работу из панели нельзя.`
            : ''
        }
        confirmLabel="Закрыть сезон"
        busy={busyId !== null}
        onConfirm={() => {
          if (pendingClose) void advance(pendingClose, 'closed');
        }}
      />

      {canManage && formOpen ? (
        <Modal
          open
          onClose={() => {
            if (!submitting) resetForm();
          }}
          title={editing ? 'Изменение сезона' : 'Новый сезон'}
          size="md"
          mobileFullscreen
          closeLabel="Закрыть окно"
          footer={
            <>
              <Button onClick={resetForm} disabled={submitting}>
                Отмена
              </Button>
              <Button type="submit" form={formId} variant="primary" loading={submitting}>
                {editing ? 'Сохранить' : 'Создать'}
              </Button>
            </>
          }
        >
          <form id={formId} onSubmit={submit} className="space-y-4">
            {error ? <InlineBanner tone="crit" title={error} /> : null}
            <div className="grid gap-4 sm:grid-cols-2">
              <FieldRow label="Название">
                <TextInput
                  value={form.name}
                  maxLength={100}
                  onChange={(event) => setForm({ ...form, name: event.target.value })}
                />
              </FieldRow>
              {editing?.state === 'closed' ? (
                <p className="self-end text-sm text-ink-2">
                  Закрытый сезон можно только переименовать.
                </p>
              ) : (
                <>
                  <FieldRow label="Начало (UTC)">
                    <DateField
                      value={form.startsAt}
                      onChange={(startsAt) => setForm({ ...form, startsAt })}
                    />
                  </FieldRow>
                  <FieldRow label="Окончание (UTC, не включительно)">
                    <DateField
                      value={form.endsAt}
                      onChange={(endsAt) => setForm({ ...form, endsAt })}
                    />
                  </FieldRow>
                </>
              )}
            </div>
          </form>
        </Modal>
      ) : null}
    </>
  );
}
