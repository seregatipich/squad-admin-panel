'use client';

import { use, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Button,
  Card,
  CardBody,
  CardHeader,
  FieldRow,
  IconButton,
  InlineBanner,
  Modal,
  PageContainer,
  PlusIcon,
  Select,
  Skeleton,
  TextInput,
  WarningIcon,
} from '@/components/ui';
import { apiFetch, apiSend, describeHttpError } from '@/lib/api';
import {
  bucketByDay,
  dayKey,
  entriesInRange,
  type RotationHistoryEntry,
  type RotationProfile,
  type RotationScheduleEntry,
  type RotationWarning,
  startOfWeekUtc,
  toDatetimeLocalValue,
  weekDays,
} from './helpers';

interface LayerOption {
  name: string;
}

interface CalendarResponse {
  entries: RotationScheduleEntry[];
  history: RotationHistoryEntry[];
  profiles: RotationProfile[];
  warnings: Record<string, RotationWarning[]>;
  can_edit: boolean;
}

interface FormState {
  scheduled_at: string;
  layer: string;
  mode: 'set_next' | 'force_change';
}

interface ProfileDraft {
  name: string;
  weekday: number | null;
  layers: string[];
}

const WEEKDAY_LABELS = ['Вс', 'Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб'];

/** Mirrors the scheduled-tasks API: an instant older than this is "in the past". */
const PAST_TOLERANCE_MS = 60_000;

/** Служебный ярлык над значением — единственное место, где §1 допускает капслок. */
const CHIP_LABEL = 'text-2xs uppercase tracking-[0.06em] text-ink-3';

function emptyForm(date: Date, layer: string): FormState {
  return { scheduled_at: toDatetimeLocalValue(date), layer, mode: 'set_next' };
}

function formatTime(date: Date): string {
  return date.toISOString().slice(11, 16);
}

function formatDayLabel(date: Date, index: number): string {
  return `${WEEKDAY_LABELS[index === 6 ? 0 : index + 1] ?? ''} ${date.toISOString().slice(8, 10)}.${date.toISOString().slice(5, 7)}`;
}

function profileDrafts(profiles: RotationProfile[]): ProfileDraft[] {
  return profiles.map((profile) => ({
    name: profile.name,
    weekday: profile.weekday,
    layers: profile.layers,
  }));
}

export default function RotationCalendarPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const [entries, setEntries] = useState<RotationScheduleEntry[]>([]);
  const [history, setHistory] = useState<RotationHistoryEntry[]>([]);
  const [profiles, setProfiles] = useState<ProfileDraft[]>([]);
  const [layerPool, setLayerPool] = useState<LayerOption[]>([]);
  const [warnings, setWarnings] = useState<Record<string, RotationWarning[]>>({});
  const [canEdit, setCanEdit] = useState(false);
  const [weekStart, setWeekStart] = useState(() => startOfWeekUtc(new Date()));
  const [loading, setLoading] = useState(true);
  // Week whose data is on screen. A failed load must not read as an empty week
  // (or as a permission problem: `canEdit` defaults to false), so the grid is
  // shown only for the week that actually loaded.
  const [loadedWeekMs, setLoadedWeekMs] = useState<number | null>(null);
  const [busyEntryId, setBusyEntryId] = useState<string | null>(null);
  // `datetime-local` value the edited entry had when the modal opened: an
  // unchanged past time may be saved again (to change the layer), a new one may not.
  const [initialScheduledAt, setInitialScheduledAt] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [profileSaving, setProfileSaving] = useState(false);
  const [modalOpen, setModalOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [form, setForm] = useState<FormState>(() => emptyForm(new Date(), ''));

  // A ref, not state: it must be readable synchronously the instant an edit
  // happens, with no wait for a re-render to land before the next `load()`.
  const profilesDirtyRef = useRef(false);
  // Generation of the newest calendar load: the answer of an older one (a week
  // switched away from, or a refresh that lost the race) never reaches state.
  const loadSeq = useRef(0);

  const rangeTo = useMemo(() => {
    const end = new Date(weekStart.getTime());
    end.setUTCDate(end.getUTCDate() + 7);
    // One millisecond before next Monday 00:00 UTC — Sunday 23:59:59.999 —
    // so `entriesInRange`'s inclusive `<=` bound covers the whole last second
    // of the week instead of losing it to truncation.
    end.setUTCMilliseconds(-1);
    return end;
  }, [weekStart]);

  // The layer catalog does not vary per week: fetched once on mount, not on
  // every week switch or mutation.
  useEffect(() => {
    const controller = new AbortController();
    apiFetch<{ rows: LayerOption[] }>('/api/v1/layers', { signal: controller.signal })
      .then((layers) => setLayerPool(layers.rows))
      .catch((error) => {
        if ((error as Error).name !== 'AbortError') setErr(describeHttpError(error));
      });
    return () => controller.abort();
  }, []);

  const load = useCallback(
    async (signal?: AbortSignal) => {
      const seq = ++loadSeq.current;
      setErr(null);
      try {
        const calendar = await apiFetch<CalendarResponse>(
          `/api/v1/servers/${id}/rotation-schedule?from=${weekStart.toISOString()}&to=${rangeTo.toISOString()}`,
          { signal },
        );
        if (signal?.aborted || seq !== loadSeq.current) return;
        setLoadedWeekMs(weekStart.getTime());
        setEntries(calendar.entries);
        setHistory(calendar.history);
        // Unsaved profile edits must not be clobbered by a background
        // refresh (e.g. after toggling an entry) or a week switch.
        setProfiles((current) =>
          profilesDirtyRef.current ? current : profileDrafts(calendar.profiles),
        );
        setWarnings(calendar.warnings);
        setCanEdit(calendar.can_edit);
      } catch (error) {
        if (signal?.aborted || seq !== loadSeq.current) return;
        if ((error as Error).name !== 'AbortError') setErr(describeHttpError(error));
      } finally {
        if (!signal?.aborted && seq === loadSeq.current) setLoading(false);
      }
    },
    [id, rangeTo, weekStart],
  );

  // Mutations reload through this ref: a closure captured at click time would
  // reload the week the page showed then, overwriting a week switched to since.
  const loadRef = useRef(load);
  useEffect(() => {
    loadRef.current = load;
  }, [load]);

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  const scheduled = useMemo(
    () => entriesInRange(entries, weekStart, rangeTo),
    [entries, rangeTo, weekStart],
  );
  const days = useMemo(() => weekDays(weekStart), [weekStart]);
  const weekLoaded = loadedWeekMs === weekStart.getTime();
  const scheduledByDay = useMemo(
    () => bucketByDay(scheduled, (entry) => new Date(entry.scheduled_at)),
    [scheduled],
  );
  const historyByDay = useMemo(
    () => bucketByDay(history, (entry) => new Date(entry.started_at)),
    [history],
  );

  function openCreate(day: Date) {
    if (!canEdit) return;
    const date = new Date(day.getTime());
    date.setUTCHours(10, 0, 0, 0);
    setEditingId(null);
    setInitialScheduledAt(null);
    setForm(emptyForm(date, layerPool[0]?.name ?? ''));
    setModalOpen(true);
  }

  function openEdit(entry: RotationScheduleEntry) {
    if (!canEdit) return;
    setEditingId(entry.id);
    const scheduledAt = toDatetimeLocalValue(new Date(entry.scheduled_at));
    setInitialScheduledAt(scheduledAt);
    setForm({ scheduled_at: scheduledAt, layer: entry.layer, mode: entry.mode });
    setModalOpen(true);
  }

  const formInPast =
    form.scheduled_at !== initialScheduledAt &&
    Date.parse(`${form.scheduled_at}:00.000Z`) < Date.now() - PAST_TOLERANCE_MS;

  async function submit(event: React.SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (formInPast || Number.isNaN(Date.parse(`${form.scheduled_at}:00.000Z`))) return;
    setSubmitting(true);
    setErr(null);
    setMsg(null);
    try {
      const payload = {
        scheduled_at: new Date(`${form.scheduled_at}:00.000Z`).toISOString(),
        layer: form.layer,
        mode: form.mode,
      };
      const url = editingId
        ? `/api/v1/servers/${id}/rotation-schedule/${editingId}`
        : `/api/v1/servers/${id}/rotation-schedule`;
      const saved = await apiFetch<{ warnings?: RotationWarning[] }>(url, {
        method: editingId ? 'PATCH' : 'POST',
        json: payload,
      });
      setModalOpen(false);
      setMsg(
        saved.warnings?.length
          ? `Сохранено с предупреждением: ${saved.warnings.map((warning) => warning.message).join('; ')}`
          : editingId
            ? 'Запись обновлена'
            : 'Запись создана',
      );
      await loadRef.current();
    } catch (error) {
      setErr(describeHttpError(error, true));
    } finally {
      setSubmitting(false);
    }
  }

  async function toggleEntry(entry: RotationScheduleEntry) {
    if (!canEdit) return;
    await updateEntry(entry, { enabled: !entry.enabled });
  }

  async function updateEntry(entry: RotationScheduleEntry, body: Record<string, unknown>) {
    if (busyEntryId) return;
    setBusyEntryId(entry.id);
    setErr(null);
    try {
      await apiSend(`/api/v1/servers/${id}/rotation-schedule/${entry.id}`, {
        method: 'PATCH',
        json: body,
      });
      await loadRef.current();
    } catch (error) {
      setErr(describeHttpError(error));
    } finally {
      setBusyEntryId(null);
    }
  }

  async function removeEntry(entry: RotationScheduleEntry) {
    if (!canEdit || busyEntryId) return;
    setBusyEntryId(entry.id);
    setErr(null);
    try {
      await apiSend(`/api/v1/servers/${id}/rotation-schedule/${entry.id}`, { method: 'DELETE' });
      setMsg('Запись удалена');
      await loadRef.current();
    } catch (error) {
      setErr(describeHttpError(error));
    } finally {
      setBusyEntryId(null);
    }
  }

  async function saveProfiles() {
    if (!canEdit) return;
    setProfileSaving(true);
    setErr(null);
    try {
      await apiSend(`/api/v1/servers/${id}/rotation-profiles`, {
        method: 'PUT',
        json: { profiles },
      });
      setMsg('Профили сохранены — применятся со следующего матча');
      profilesDirtyRef.current = false;
      await loadRef.current();
    } catch (error) {
      setErr(describeHttpError(error, true));
    } finally {
      setProfileSaving(false);
    }
  }

  /** Every edit to the profiles draft goes through here so it marks the draft dirty. */
  function updateProfiles(updater: (current: ProfileDraft[]) => ProfileDraft[]) {
    profilesDirtyRef.current = true;
    setProfiles(updater);
  }

  function addProfile() {
    const usedDays = new Set(profiles.map((profile) => profile.weekday));
    const weekday = [1, 2, 3, 4, 5, 6, 0].find((day) => !usedDays.has(day)) ?? null;
    updateProfiles((current) => [...current, { name: 'Новый профиль', weekday, layers: [] }]);
  }

  if (loading) {
    return (
      <PageContainer width="wide">
        <Skeleton variant="card" count={3} label="Календарь ротации загружается" />
      </PageContainer>
    );
  }

  return (
    <PageContainer width="wide">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-xs text-ink-3">
          История сыгранных карт, запланированные смены и недельные профили LayerRotation.cfg.
        </p>
        <div className="flex items-center gap-2">
          <Button onClick={() => setWeekStart((date) => new Date(date.getTime() - 7 * 86_400_000))}>
            ← Неделя
          </Button>
          <Button onClick={() => setWeekStart(startOfWeekUtc(new Date()))}>Сегодня</Button>
          <Button onClick={() => setWeekStart((date) => new Date(date.getTime() + 7 * 86_400_000))}>
            Неделя →
          </Button>
        </div>
      </div>

      {err ? (
        <InlineBanner
          tone="crit"
          title={err}
          action={
            <Button size="sm" onClick={() => void load()}>
              Повторить
            </Button>
          }
        />
      ) : null}
      {msg ? <InlineBanner tone="good" title={msg} /> : null}
      {!weekLoaded && !err ? (
        <Skeleton variant="card" count={3} label="Календарь ротации загружается" />
      ) : null}
      {weekLoaded && !canEdit ? (
        <InlineBanner tone="info" title="Только просмотр — нужна squad-привилегия changemap." />
      ) : null}

      {weekLoaded ? (
        <div data-testid="rotation-calendar-grid" className="grid grid-cols-1 gap-2 sm:grid-cols-7">
          {days.map((day, index) => {
            const key = dayKey(day);
            const dayScheduled = scheduledByDay.get(key) ?? [];
            const dayHistory = historyByDay.get(key) ?? [];
            return (
              <Card key={key} padding="sm" className="min-h-[10rem]">
                <div className="mb-2 flex items-center justify-between gap-1">
                  <span className="text-xs font-semibold text-ink-2">
                    {formatDayLabel(day, index)}
                  </span>
                  {canEdit ? (
                    <IconButton
                      icon={<PlusIcon />}
                      label="Добавить смену ротации"
                      onClick={() => openCreate(day)}
                    />
                  ) : null}
                </div>
                <div className="space-y-1">
                  {dayHistory.map((match) => (
                    <div
                      key={`history-${match.id}`}
                      className="rounded-ctl border border-warn/40 bg-warn/10 px-1.5 py-1 text-2xs text-warn-ink"
                    >
                      <span className={`block ${CHIP_LABEL}`}>Сыграно</span>
                      {formatTime(new Date(match.started_at))} ·{' '}
                      {match.layer ?? match.map ?? 'карта'}
                    </div>
                  ))}
                  {dayScheduled.map((entry) => (
                    <div
                      key={entry.id}
                      className={`rounded-ctl border px-1.5 py-1 text-2xs ${
                        entry.enabled
                          ? 'border-accent/40 bg-accent-dim text-accent-ink'
                          : 'border-line bg-raised/60 text-ink-3 opacity-70'
                      }`}
                    >
                      <span className={`block ${CHIP_LABEL}`}>
                        {entry.enabled ? 'Запланировано' : 'Выключено'}
                      </span>
                      <button
                        type="button"
                        onClick={() => openEdit(entry)}
                        disabled={!canEdit}
                        className="block w-full text-left disabled:cursor-default"
                      >
                        {formatTime(new Date(entry.scheduled_at))} · {entry.layer} ·{' '}
                        {entry.mode === 'force_change' ? 'сменить сразу' : 'следующий матч'}
                      </button>
                      {canEdit ? (
                        <div className="mt-1 flex flex-wrap items-center gap-1">
                          <Button
                            variant="ghost"
                            size="sm"
                            disabled={busyEntryId === entry.id}
                            onClick={() => toggleEntry(entry)}
                          >
                            {entry.enabled ? 'выключить' : 'включить'}
                          </Button>
                          <Button
                            variant="ghost"
                            size="sm"
                            disabled={busyEntryId === entry.id}
                            onClick={() => removeEntry(entry)}
                          >
                            удалить
                          </Button>
                        </div>
                      ) : null}
                      {(warnings[entry.id] ?? []).map((warning) => (
                        <p
                          key={`${entry.id}-${warning.type}`}
                          className="mt-1 text-2xs text-warn-ink"
                        >
                          <WarningIcon className="mr-1 inline size-3 align-[-1px]" />
                          {warning.message}
                        </p>
                      ))}
                    </div>
                  ))}
                  {dayHistory.length === 0 && dayScheduled.length === 0 ? (
                    <p className="text-2xs text-ink-3">—</p>
                  ) : null}
                </div>
              </Card>
            );
          })}
        </div>
      ) : null}

      {/* Обёртка держит `data-testid`: `Card` намеренно не пробрасывает
          произвольные атрибуты, чтобы поверхность оставалась одной и той же. */}
      {loadedWeekMs !== null ? (
        <div data-testid="rotation-profiles">
          <Card padding="none">
            <CardHeader
              title="Недельные профили"
              description="Профиль дня применяется в 04:00 по часовому поясу сервера."
              actions={
                canEdit ? (
                  <Button size="sm" onClick={addProfile}>
                    Добавить профиль
                  </Button>
                ) : undefined
              }
            />
            <CardBody className="space-y-3">
              <div className="space-y-2">
                {profiles.map((profile, profileIndex) => (
                  <div
                    key={`${profile.weekday ?? 'default'}-${profileIndex}`}
                    className="grid gap-2 rounded-ctl border border-line p-3 lg:grid-cols-[1fr_10rem_2fr_auto]"
                  >
                    <TextInput
                      value={profile.name}
                      aria-label="Название профиля"
                      disabled={!canEdit}
                      onChange={(event) =>
                        updateProfiles((current) =>
                          current.map((item, index) =>
                            index === profileIndex ? { ...item, name: event.target.value } : item,
                          ),
                        )
                      }
                    />
                    <Select
                      value={profile.weekday == null ? 'default' : String(profile.weekday)}
                      aria-label="День профиля"
                      disabled={!canEdit}
                      onChange={(event) =>
                        updateProfiles((current) =>
                          current.map((item, index) =>
                            index === profileIndex
                              ? {
                                  ...item,
                                  weekday:
                                    event.target.value === 'default'
                                      ? null
                                      : Number(event.target.value),
                                }
                              : item,
                          ),
                        )
                      }
                    >
                      <option value="default">По умолчанию</option>
                      {WEEKDAY_LABELS.map((label, day) => (
                        <option key={label} value={day}>
                          {label}
                        </option>
                      ))}
                    </Select>
                    {/* Множественный выбор растёт вниз и не помещается в 32px
                    высоты примитива `Select`, поэтому здесь нативный
                    `<select multiple>` на тех же токенах поверхности. */}
                    <select
                      multiple
                      value={profile.layers}
                      aria-label="Слои профиля"
                      disabled={!canEdit}
                      onChange={(event) =>
                        updateProfiles((current) =>
                          current.map((item, index) =>
                            index === profileIndex
                              ? {
                                  ...item,
                                  layers: Array.from(
                                    event.target.selectedOptions,
                                    (option) => option.value,
                                  ),
                                }
                              : item,
                          ),
                        )
                      }
                      className="min-h-20 w-full rounded-ctl border border-line bg-raised px-2 py-2 font-mono text-xs text-ink disabled:cursor-not-allowed disabled:opacity-40"
                    >
                      {layerPool.map((layer) => (
                        <option key={layer.name} value={layer.name}>
                          {layer.name}
                        </option>
                      ))}
                    </select>
                    {canEdit ? (
                      <Button
                        variant="ghost"
                        size="sm"
                        className="self-start"
                        onClick={() =>
                          updateProfiles((current) =>
                            current.filter((_, index) => index !== profileIndex),
                          )
                        }
                      >
                        удалить
                      </Button>
                    ) : null}
                  </div>
                ))}
                {profiles.length === 0 ? (
                  <p className="text-xs text-ink-3">Профили не настроены.</p>
                ) : null}
              </div>
              {canEdit ? (
                <Button variant="primary" onClick={saveProfiles} loading={profileSaving}>
                  Сохранить профили
                </Button>
              ) : null}
            </CardBody>
          </Card>
        </div>
      ) : null}

      {modalOpen ? (
        <Modal
          open
          onClose={() => setModalOpen(false)}
          title={editingId ? 'Изменить смену' : 'Новая смена'}
          closeLabel="Закрыть"
        >
          <form onSubmit={submit} className="space-y-4">
            <FieldRow
              label="Время (UTC)"
              error={formInPast ? 'Это время уже прошло: выберите момент в будущем.' : undefined}
            >
              <TextInput
                type="datetime-local"
                value={form.scheduled_at}
                required
                onChange={(event) =>
                  setForm((current) => ({ ...current, scheduled_at: event.target.value }))
                }
              />
            </FieldRow>
            <FieldRow label="Слой">
              <Select
                value={form.layer}
                required
                onChange={(event) =>
                  setForm((current) => ({ ...current, layer: event.target.value }))
                }
              >
                {layerPool.map((layer) => (
                  <option key={layer.name} value={layer.name}>
                    {layer.name}
                  </option>
                ))}
              </Select>
            </FieldRow>
            <FieldRow label="Действие">
              <Select
                value={form.mode}
                onChange={(event) =>
                  setForm((current) => ({
                    ...current,
                    mode: event.target.value as FormState['mode'],
                  }))
                }
              >
                <option value="set_next">Следующий матч (AdminSetNextLayer)</option>
                <option value="force_change">Сменить сразу (AdminChangeLayer)</option>
              </Select>
            </FieldRow>
            <div className="flex justify-end gap-2">
              <Button onClick={() => setModalOpen(false)}>Отмена</Button>
              <Button
                type="submit"
                variant="primary"
                disabled={!form.layer || formInPast}
                loading={submitting}
              >
                {editingId ? 'Сохранить' : 'Создать'}
              </Button>
            </div>
          </form>
        </Modal>
      ) : null}
    </PageContainer>
  );
}
