'use client';

import { useId, useState } from 'react';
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
  Select,
  SkeletonTable,
  Table,
  TableBody,
  TableHead,
  TableRow,
  Td,
  TextInput,
  Th,
} from '@/components/ui';
import { apiResult } from '@/lib/api';
import { useCan } from '@/lib/me-context';
import { useSectionResource } from '@/lib/use-section-resource';

/** Mirrors the `Season` payload of `GET /api/v1/seasons`. */
export interface Season {
  id: string;
  name: string;
  starts_at: string;
  ends_at: string;
  status: 'upcoming' | 'active' | 'closed';
  finalized: boolean;
}

interface FormState {
  name: string;
  startsAt: string;
  endsAt: string;
  status: 'upcoming' | 'active';
}

const EMPTY_FORM: FormState = { name: '', startsAt: '', endsAt: '', status: 'upcoming' };

const STATUS_LABELS: Record<Season['status'], string> = {
  upcoming: 'Запланирован',
  active: 'Активный',
  closed: 'Закрыт',
};

/** Тон дублирует подпись статуса, а не заменяет её (§5). */
const STATUS_TONE: Record<Season['status'], 'good' | 'accent' | 'neutral'> = {
  upcoming: 'accent',
  active: 'good',
  closed: 'neutral',
};

const ERROR_MESSAGES: Record<string, string> = {
  invalid_bounds: 'Дата окончания должна быть позже даты начала.',
  active_season_exists: 'Активный сезон уже существует — закройте текущий.',
  season_name_taken: 'Сезон с таким названием уже есть.',
  season_finalized: 'Сезон финализирован и больше не редактируется.',
  season_not_found: 'Сезон не найден.',
  forbidden: 'Недостаточно прав.',
};

const NETWORK_ERROR_MESSAGE = 'Не удалось связаться с сервером. Проверьте подключение.';

function describeError(code: unknown, status: number): string {
  if (typeof code === 'string' && ERROR_MESSAGES[code]) return ERROR_MESSAGES[code];
  return `Ошибка ${status}`;
}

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

function formatRange(season: Season): string {
  return `${dateFmt.format(new Date(season.starts_at))} — ${dateFmt.format(new Date(season.ends_at))}`;
}

/**
 * Season management. Mutations need `role:edit` (the `can_edit_roles` flag the routes check), so the controls render
 * only for an operator holding it and still disappear for good the first time the API answers 401/403.
 */
const NO_SEASONS: Season[] = [];

export default function SeasonsSettingsPage() {
  const seasonsRead = useSectionResource<{ items: Season[] }>('/api/v1/seasons');
  const { hidden, loading, refresh: load } = seasonsRead;
  const seasons = seasonsRead.data?.items ?? NO_SEASONS;
  const canEditRoles = useCan('role:edit');
  const [rejected, setRejected] = useState(false);
  const canManage = canEditRoles && !rejected;
  const [form, setForm] = useState<FormState>(EMPTY_FORM);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [closingId, setClosingId] = useState<string | null>(null);
  const [pendingClose, setPendingClose] = useState<Season | null>(null);
  const [actionError, setError] = useState<string | null>(null);
  const error = actionError ?? seasonsRead.errorMessage;
  const [notice, setNotice] = useState<string | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const formId = useId();

  function resetForm() {
    setForm(EMPTY_FORM);
    setEditingId(null);
    setError(null);
    setFormOpen(false);
  }

  function openCreate() {
    setForm(EMPTY_FORM);
    setEditingId(null);
    setError(null);
    setNotice(null);
    setFormOpen(true);
  }

  function startEdit(season: Season) {
    // A closed season is not editable here: the status Select offers only Запланирован/Активный, so coercing 'closed' to 'upcoming' would reopen it on rename.
    if (season.status === 'closed') return;
    setEditingId(season.id);
    setError(null);
    setNotice(null);
    setForm({
      name: season.name,
      startsAt: isoToDay(season.starts_at),
      endsAt: isoToDay(season.ends_at),
      status: season.status,
    });
    setFormOpen(true);
  }

  async function submit(event: React.SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!form.name.trim() || !form.startsAt || !form.endsAt) {
      setError('Заполните название и обе даты.');
      return;
    }
    setSubmitting(true);
    setError(null);
    setNotice(null);
    try {
      const payload = {
        name: form.name.trim(),
        starts_at: dayToIso(form.startsAt),
        ends_at: dayToIso(form.endsAt),
        status: form.status,
      };
      const res = await apiResult<unknown>(
        editingId ? `/api/v1/seasons/${editingId}` : '/api/v1/seasons',
        { method: editingId ? 'PATCH' : 'POST', json: payload, discardBody: true },
      );
      if (!res.ok) {
        if (res.error.status === 401 || res.error.status === 403) {
          setRejected(true);
          return;
        }
        const body = res.error.jsonBody<{ error?: unknown }>();
        setError(describeError(body?.error, res.error.status));
        return;
      }
      setNotice(editingId ? 'Сезон обновлён.' : 'Сезон создан.');
      resetForm();
      await load();
    } catch {
      setError(NETWORK_ERROR_MESSAGE);
    } finally {
      setSubmitting(false);
    }
  }

  async function closeSeason(season: Season) {
    setClosingId(season.id);
    setError(null);
    setNotice(null);
    try {
      const res = await apiResult<unknown>(`/api/v1/seasons/${season.id}`, {
        method: 'PATCH',
        json: { status: 'closed' },
        discardBody: true,
      });
      if (!res.ok) {
        if (res.error.status === 401 || res.error.status === 403) {
          setRejected(true);
          return;
        }
        const body = res.error.jsonBody<{ error?: unknown }>();
        setError(describeError(body?.error, res.error.status));
        return;
      }
      setNotice('Сезон закрыт.');
      await load();
    } catch {
      setError(NETWORK_ERROR_MESSAGE);
    } finally {
      setClosingId(null);
      setPendingClose(null);
    }
  }

  if (hidden) return null;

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
        <InlineBanner
          tone="info"
          title="Управление сезонами требует права на редактирование ролей."
        />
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
          // На телефоне — карточки (§1.3, ревью П5 W8): «Изменить» и «Закрыть» не уезжают за край.
          <ResponsiveList
            label="Сезоны"
            framed={false}
            items={seasons}
            getKey={(season) => season.id}
            renderCard={(season) => {
              const editable = canManage && !season.finalized && season.status !== 'closed';
              const actions: RowAction[] = editable
                ? [
                    { label: 'Изменить', onSelect: () => startEdit(season) },
                    ...(season.status === 'active' && closingId === null
                      ? [
                          {
                            label: 'Закрыть…',
                            destructive: true,
                            onSelect: () => setPendingClose(season),
                          },
                        ]
                      : []),
                  ]
                : [];
              return (
                <ListCard
                  title={season.name}
                  status={
                    <span className="flex items-center gap-1">
                      <Badge tone={STATUS_TONE[season.status]} size="sm">
                        {STATUS_LABELS[season.status]}
                      </Badge>
                      {season.finalized ? <Badge size="sm">финализирован</Badge> : null}
                    </span>
                  }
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
                  {seasons.map((season) => (
                    <TableRow key={season.id}>
                      <Td>{season.name}</Td>
                      <Td className="whitespace-nowrap text-ink-2">{formatRange(season)}</Td>
                      <Td>
                        <span className="flex flex-wrap items-center gap-1">
                          <Badge tone={STATUS_TONE[season.status]} size="sm">
                            {STATUS_LABELS[season.status]}
                          </Badge>
                          {season.finalized ? <Badge size="sm">финализирован</Badge> : null}
                        </span>
                      </Td>
                      <Td align="right">
                        {/* «⋯», как в карточке и в остальных реестрах (§1.3). */}
                        {canManage && !season.finalized && season.status !== 'closed' ? (
                          <RowActions
                            label={`Действия: ${season.name}`}
                            title={season.name}
                            cancelLabel="Отмена"
                            actions={[
                              { label: 'Изменить', onSelect: () => startEdit(season) },
                              ...(season.status === 'active'
                                ? [
                                    {
                                      label: 'Закрыть…',
                                      destructive: true,
                                      disabled: closingId !== null,
                                      onSelect: () => setPendingClose(season),
                                    },
                                  ]
                                : []),
                            ]}
                          />
                        ) : (
                          <span className="text-xs text-ink-3">
                            {season.status === 'closed' ? 'сезон закрыт' : 'только просмотр'}
                          </span>
                        )}
                      </Td>
                    </TableRow>
                  ))}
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
        busy={closingId !== null}
        onConfirm={() => {
          if (pendingClose) void closeSeason(pendingClose);
        }}
      />

      {canManage && formOpen ? (
        <Modal
          open
          onClose={() => {
            if (!submitting) resetForm();
          }}
          title={editingId ? 'Изменение сезона' : 'Новый сезон'}
          size="md"
          mobileFullscreen
          closeLabel="Закрыть окно"
          footer={
            <>
              <Button onClick={resetForm} disabled={submitting}>
                Отмена
              </Button>
              <Button type="submit" form={formId} variant="primary" loading={submitting}>
                {editingId ? 'Сохранить' : 'Создать'}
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
                  onChange={(event) => setForm({ ...form, name: event.target.value })}
                />
              </FieldRow>
              <FieldRow label="Статус">
                <Select
                  value={form.status}
                  onChange={(event) =>
                    setForm({ ...form, status: event.target.value as FormState['status'] })
                  }
                >
                  <option value="upcoming">Запланирован</option>
                  <option value="active">Активный</option>
                </Select>
              </FieldRow>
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
            </div>
          </form>
        </Modal>
      ) : null}
    </>
  );
}
