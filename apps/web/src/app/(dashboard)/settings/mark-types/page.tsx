'use client';

import {
  MARK_TYPE_ICONS,
  MARK_TYPE_SEVERITY_MAX,
  MARK_TYPE_SEVERITY_MIN,
  type MarkTypeIcon,
} from '@squad/shared-config/mark-types';
import { useCallback, useEffect, useId, useState } from 'react';
import { MarkTypeIcon as MarkIconGlyph } from '@/components/MarkTypeIcon';
import { EntitySheet, RowActions } from '@/components/templates';
import {
  Button,
  Card,
  CardHeader,
  ChevronDownIcon,
  ChevronUpIcon,
  EmptyState,
  FieldRow,
  IconButton,
  InlineBanner,
  PageHeader,
  PlusIcon,
  Select,
  SkeletonTable,
  Switch,
  Table,
  TableBody,
  TableHead,
  TableRow,
  Td,
  TextInput,
  Th,
} from '@/components/ui';
import { ApiError, apiFetch, apiSend } from '@/lib/api';
import { getLiveBus } from '@/lib/live-bus';
import { hasPermission, useMe } from '@/lib/me-context';
import { usePolledResource } from '@/lib/use-polled-resource';
import {
  isSameOrder,
  isValidSlug,
  type MarkType,
  markIconLabel,
  moveItem,
  requestFailureText,
  severityLabel,
  sortByOrder,
} from './helpers';

const NO_TYPES: MarkType[] = [];

function fetchTypes(signal?: AbortSignal): Promise<MarkType[]> {
  return apiFetch<MarkType[]>('/api/v1/mark-types?include_inactive=true', { signal }).then(
    sortByOrder,
  );
}

interface DraftForm {
  slug: string;
  label_en: string;
  label_ru: string;
  icon: MarkTypeIcon;
  severity: number;
}

const EMPTY_DRAFT: DraftForm = {
  slug: '',
  label_en: '',
  label_ru: '',
  icon: MARK_TYPE_ICONS[0],
  severity: 3,
};

const SEVERITY_OPTIONS = Array.from(
  { length: MARK_TYPE_SEVERITY_MAX - MARK_TYPE_SEVERITY_MIN + 1 },
  (_, index) => MARK_TYPE_SEVERITY_MIN + index,
);

export default function MarkTypesPage() {
  // Mutations and live `mark_type.changed` events re-read through `loadTypes`;
  // the first read (and its retry) goes through the resource.
  const typesRead = usePolledResource('mark-types', fetchTypes);
  const { setData: setTypes } = typesRead;
  const types = typesRead.data ?? NO_TYPES;
  const loading = typesRead.loading;
  const { me } = useMe();
  const [busy, setBusy] = useState(false);
  const [actionMsg, setMsg] = useState<{
    kind: 'ok' | 'err' | 'invalid';
    text: string;
    retryable?: boolean;
  } | null>(null);
  const [draft, setDraft] = useState<DraftForm>(EMPTY_DRAFT);
  // §1 п.5, §2.G: список первым, создание — в листе «Новый тип метки» (как в оповещениях).
  const [createOpen, setCreateOpen] = useState(false);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [editDraft, setEditDraft] = useState<Omit<DraftForm, 'slug'>>({
    label_en: '',
    label_ru: '',
    icon: MARK_TYPE_ICONS[0],
    severity: 3,
  });
  const [dragIndex, setDragIndex] = useState<number | null>(null);

  const slugId = useId();
  const canEdit = hasPermission(me, 'role:edit');

  const loadTypes = useCallback(async () => {
    setTypes(await fetchTypes());
  }, [setTypes]);

  useEffect(() => {
    const bus = getLiveBus();
    return bus.subscribe((event) => {
      if (event.type !== 'mark_type.changed') return;
      loadTypes().catch((error) =>
        setMsg({ kind: 'err', text: requestFailureText(error), retryable: true }),
      );
    });
  }, [loadTypes]);

  const msg: typeof actionMsg = typesRead.error
    ? { kind: 'err', text: requestFailureText(typesRead.error), retryable: true }
    : actionMsg;

  /**
   * Re-reads the list after a successful mutation. The mutation already
   * succeeded, so a failed re-read is reported as a stale list, not as a failed save.
   */
  async function reloadAfterMutation(successText: string) {
    try {
      await loadTypes();
      setMsg({ kind: 'ok', text: successText });
    } catch {
      setMsg({
        kind: 'ok',
        text: `${successText} Список не удалось обновить — перезагрузите страницу.`,
      });
    }
  }

  function openCreate() {
    setMsg(null);
    setCreateOpen(true);
  }

  async function createType() {
    if (!isValidSlug(draft.slug)) {
      setMsg({
        kind: 'invalid',
        text: 'Идентификатор: 2–40 символов, только a–z, 0–9 и подчёркивание.',
      });
      return;
    }
    if (!draft.label_en.trim() || !draft.label_ru.trim()) {
      setMsg({ kind: 'invalid', text: 'Заполните оба названия.' });
      return;
    }
    setBusy(true);
    setMsg(null);
    try {
      try {
        await apiSend('/api/v1/mark-types', {
          method: 'POST',
          json: {
            slug: draft.slug.trim(),
            label_en: draft.label_en.trim(),
            label_ru: draft.label_ru.trim(),
            icon: draft.icon,
            severity: draft.severity,
          },
        });
      } catch (e) {
        if (e instanceof ApiError && e.status === 409) {
          setMsg({ kind: 'err', text: 'Тип с таким идентификатором уже существует.' });
          return;
        }
        throw e;
      }
      setDraft(EMPTY_DRAFT);
      setCreateOpen(false);
      await reloadAfterMutation('Тип метки создан и уже доступен в модалке установки.');
    } catch (err) {
      setMsg({ kind: 'err', text: requestFailureText(err) });
    } finally {
      setBusy(false);
    }
  }

  function startEdit(type: MarkType) {
    setEditingId(type.id);
    setEditDraft({
      label_en: type.label_en,
      label_ru: type.label_ru,
      icon: type.icon,
      severity: type.severity,
    });
    setMsg(null);
  }

  async function saveEdit(id: number) {
    if (!editDraft.label_en.trim() || !editDraft.label_ru.trim()) {
      setMsg({ kind: 'invalid', text: 'Заполните оба названия.' });
      return;
    }
    setBusy(true);
    setMsg(null);
    try {
      await apiSend(`/api/v1/mark-types/${id}`, {
        method: 'PATCH',
        json: {
          label_en: editDraft.label_en.trim(),
          label_ru: editDraft.label_ru.trim(),
          icon: editDraft.icon,
          severity: editDraft.severity,
        },
      });
      setEditingId(null);
      await reloadAfterMutation('Тип метки обновлён.');
    } catch (err) {
      setMsg({ kind: 'err', text: requestFailureText(err) });
    } finally {
      setBusy(false);
    }
  }

  async function toggleActive(type: MarkType) {
    setBusy(true);
    setMsg(null);
    try {
      await apiSend(`/api/v1/mark-types/${type.id}`, {
        method: 'PATCH',
        json: { is_active: !type.is_active },
      });
      await reloadAfterMutation(
        type.is_active
          ? 'Тип деактивирован: скрыт из модалки, но сохранён в истории и фильтрах.'
          : 'Тип снова активен.',
      );
    } catch (err) {
      setMsg({ kind: 'err', text: requestFailureText(err) });
    } finally {
      setBusy(false);
    }
  }

  async function persistOrder(next: MarkType[]) {
    const previous = types;
    setTypes(next);
    setBusy(true);
    setMsg(null);
    try {
      await apiSend('/api/v1/mark-types/reorder', {
        method: 'PATCH',
        json: { ordered_ids: next.map((t) => t.id) },
      });
    } catch (err) {
      setTypes(previous);
      setMsg({ kind: 'err', text: requestFailureText(err) });
      setBusy(false);
      return;
    }
    // The new order is saved: a failed re-read must not roll the list back to
    // the old order the server no longer has.
    try {
      await loadTypes();
    } catch {
      setMsg({
        kind: 'ok',
        text: 'Порядок сохранён. Список не удалось обновить — перезагрузите страницу.',
      });
    } finally {
      setBusy(false);
    }
  }

  function reorder(fromIndex: number, toIndex: number) {
    if (busy) return;
    const next = moveItem(types, fromIndex, toIndex);
    if (!isSameOrder(next, types)) void persistOrder(next);
  }

  function handleDrop(targetIndex: number) {
    if (busy) {
      setDragIndex(null);
      return;
    }
    if (dragIndex === null || dragIndex === targetIndex) {
      setDragIndex(null);
      return;
    }
    const next = moveItem(types, dragIndex, targetIndex);
    setDragIndex(null);
    if (!isSameOrder(next, types)) void persistOrder(next);
  }

  return (
    <>
      <PageHeader
        title="Типы меток"
        subtitle="Справочник причин для меток подозрения. Порядок задаёт очерёдность в модалке установки. Деактивированный тип исчезает из модалки, но остаётся в истории игроков и фильтрах вотчлиста."
        actions={
          canEdit && !loading ? (
            <Button variant="primary" onClick={openCreate}>
              <PlusIcon />
              Создать тип
            </Button>
          ) : undefined
        }
      />

      {msg?.kind === 'ok' && !createOpen ? (
        <InlineBanner
          tone="good"
          title={msg.text}
          onDismiss={() => setMsg(null)}
          dismissLabel="Скрыть сообщение"
        />
      ) : null}
      {msg?.kind === 'invalid' && !createOpen ? (
        <InlineBanner
          tone="warn"
          title={msg.text}
          onDismiss={() => setMsg(null)}
          dismissLabel="Скрыть сообщение"
        />
      ) : null}
      {msg?.kind === 'err' && !createOpen ? (
        <InlineBanner
          tone="crit"
          title="Не удалось выполнить запрос"
          description={msg.text}
          action={
            msg.retryable ? (
              <Button size="sm" onClick={() => void typesRead.refresh()}>
                Повторить
              </Button>
            ) : undefined
          }
        />
      ) : null}

      <Card padding="none">
        <CardHeader
          title="Таксономия"
          count={types.length}
          description={
            canEdit && types.length > 0
              ? 'Перетаскивайте строки за рукоятку слева или используйте кнопки «Выше» и «Ниже», чтобы изменить порядок.'
              : undefined
          }
        />
        {loading ? (
          <div className="p-3">
            <SkeletonTable rows={6} cols={canEdit ? 8 : 6} label="Загрузка типов меток" />
          </div>
        ) : types.length === 0 ? (
          <EmptyState
            title="Типов пока нет"
            description="Заведите первый тип метки — он сразу появится в модалке установки метки."
            action={
              canEdit ? (
                <Button variant="primary" onClick={openCreate}>
                  <PlusIcon />
                  Создать тип
                </Button>
              ) : undefined
            }
          />
        ) : (
          <Table ariaLabel="Типы меток">
            <TableHead>
              <tr>
                {canEdit ? (
                  <Th width="4.5rem">
                    <span className="sr-only">Порядок</span>
                  </Th>
                ) : null}
                <Th>Идентификатор</Th>
                {/* RU и EN — одной колонкой, EN второй строкой: таблица помещается в колонку
                    настроек (ревью B4). */}
                <Th>Название</Th>
                <Th>Иконка</Th>
                <Th>Тяжесть</Th>
                <Th>Статус</Th>
                {canEdit ? (
                  <Th align="right">
                    <span className="sr-only">Действия</span>
                  </Th>
                ) : null}
              </tr>
            </TableHead>
            <TableBody>
              {types.map((type, index) => {
                const isEditing = editingId === type.id;
                const cells = (
                  <>
                    {canEdit ? (
                      <Td className="whitespace-nowrap text-ink-4">
                        {/* Ручка для мыши и стрелки для клавиатуры/тача (#720): «Выше / Ниже»
                            живут здесь, а не в колонке действий, чтобы строка влезала в
                            колонку настроек без внутренней прокрутки (ревью B4). */}
                        <span className="inline-flex items-center gap-0.5">
                          <span aria-hidden="true" className="cursor-grab px-0.5">
                            ⠿
                          </span>
                          {isEditing ? null : (
                            <>
                              <IconButton
                                size="sm"
                                label="Выше"
                                icon={<ChevronUpIcon className="size-3.5" />}
                                disabled={busy || index === 0}
                                onClick={() => reorder(index, index - 1)}
                              />
                              <IconButton
                                size="sm"
                                label="Ниже"
                                icon={<ChevronDownIcon className="size-3.5" />}
                                disabled={busy || index === types.length - 1}
                                onClick={() => reorder(index, index + 1)}
                              />
                            </>
                          )}
                        </span>
                      </Td>
                    ) : null}
                    <Td className="font-mono text-xs text-ink-2">{type.slug}</Td>
                    {isEditing ? (
                      <>
                        <Td>
                          <div className="flex flex-col gap-1">
                            <TextInput
                              size="sm"
                              aria-label={`Название (RU) для ${type.slug}`}
                              value={editDraft.label_ru}
                              onChange={(e) =>
                                setEditDraft((d) => ({ ...d, label_ru: e.target.value }))
                              }
                              maxLength={64}
                            />
                            <TextInput
                              size="sm"
                              aria-label={`Название (EN) для ${type.slug}`}
                              value={editDraft.label_en}
                              onChange={(e) =>
                                setEditDraft((d) => ({ ...d, label_en: e.target.value }))
                              }
                              maxLength={64}
                            />
                          </div>
                        </Td>
                        <Td>
                          <Select
                            size="sm"
                            aria-label={`Иконка для ${type.slug}`}
                            value={editDraft.icon}
                            onChange={(e) =>
                              setEditDraft((d) => ({ ...d, icon: e.target.value as MarkTypeIcon }))
                            }
                          >
                            {MARK_TYPE_ICONS.map((icon) => (
                              <option key={icon} value={icon}>
                                {markIconLabel(icon)}
                              </option>
                            ))}
                          </Select>
                        </Td>
                        <Td>
                          <Select
                            size="sm"
                            aria-label={`Тяжесть для ${type.slug}`}
                            value={editDraft.severity}
                            onChange={(e) =>
                              setEditDraft((d) => ({ ...d, severity: Number(e.target.value) }))
                            }
                          >
                            {SEVERITY_OPTIONS.map((severity) => (
                              <option key={severity} value={severity}>
                                {severity}
                              </option>
                            ))}
                          </Select>
                        </Td>
                      </>
                    ) : (
                      <>
                        <Td>
                          <div>{type.label_ru}</div>
                          <div className="text-xs text-ink-3">{type.label_en}</div>
                        </Td>
                        <Td className="text-xs text-ink-2">
                          <span className="inline-flex items-center gap-1.5" title={type.icon}>
                            <MarkIconGlyph icon={type.icon} className="size-3.5" />
                            {markIconLabel(type.icon)}
                          </span>
                        </Td>
                        <Td className="whitespace-nowrap text-ink-2">
                          {type.severity} — {severityLabel(type.severity)}
                        </Td>
                      </>
                    )}
                    <Td>
                      {/* Статус — Switch, как в оповещениях и автоматизации (Ж1): тот же PATCH
                          is_active, что был в меню «⋯». Без права правки — только чтение. */}
                      <Switch
                        checked={type.is_active}
                        onChange={() => void toggleActive(type)}
                        label={`Тип «${type.label_ru || type.slug}» активен`}
                        disabled={!canEdit || busy || isEditing}
                      />
                    </Td>
                    {canEdit ? (
                      <Td align="right" className="whitespace-nowrap">
                        <span className="inline-flex items-center gap-2">
                          {isEditing ? (
                            <>
                              <Button
                                size="sm"
                                variant="primary"
                                disabled={busy}
                                onClick={() => void saveEdit(type.id)}
                              >
                                Сохранить
                              </Button>
                              <Button size="sm" onClick={() => setEditingId(null)}>
                                Отмена
                              </Button>
                            </>
                          ) : (
                            <RowActions
                              label={`Действия: ${type.slug}`}
                              title={type.label_ru || type.slug}
                              cancelLabel="Отмена"
                              actions={[
                                {
                                  label: 'Изменить',
                                  disabled: busy,
                                  onSelect: () => startEdit(type),
                                },
                              ]}
                            />
                          )}
                        </span>
                      </Td>
                    ) : null}
                  </>
                );

                // Перетаскивание живёт на самой строке, а `TableRow` обработчиков
                // не принимает — поэтому подвижная строка собрана вручную, с теми
                // же классами, что даёт примитив.
                return canEdit && !isEditing ? (
                  <tr
                    key={type.id}
                    draggable={!busy}
                    onDragStart={() => setDragIndex(index)}
                    onDragOver={(e) => {
                      if (dragIndex !== null) e.preventDefault();
                    }}
                    onDrop={() => handleDrop(index)}
                    className={`h-9 transition-colors hover:bg-raised/40 ${
                      dragIndex === index ? 'opacity-40' : ''
                    }`}
                  >
                    {cells}
                  </tr>
                ) : (
                  <TableRow key={type.id}>{cells}</TableRow>
                );
              })}
            </TableBody>
          </Table>
        )}
      </Card>

      {canEdit ? (
        <EntitySheet
          open={createOpen}
          onOpenChange={(open) => {
            if (!open && !busy) setCreateOpen(false);
          }}
          title="Новый тип метки"
          description="Появится в модалке установки метки последним в списке."
          submitLabel="Создать тип"
          cancelLabel="Отмена"
          onSubmit={() => void createType()}
          submitting={busy}
        >
          {createOpen ? (
            <div className="space-y-4">
              {msg?.kind === 'invalid' ? <InlineBanner tone="warn" title={msg.text} /> : null}
              {msg?.kind === 'err' ? (
                <InlineBanner
                  tone="crit"
                  title="Не удалось выполнить запрос"
                  description={msg.text}
                />
              ) : null}
              <div className="grid grid-cols-1 gap-4">
                <FieldRow label="Идентификатор (лат.)" htmlFor={slugId}>
                  <TextInput
                    id={slugId}
                    type="text"
                    value={draft.slug}
                    onChange={(e) => setDraft((d) => ({ ...d, slug: e.target.value }))}
                    maxLength={40}
                    placeholder="ghost_peek"
                  />
                </FieldRow>
                <FieldRow label="Название (EN)" htmlFor={`${slugId}-en`}>
                  <TextInput
                    id={`${slugId}-en`}
                    type="text"
                    value={draft.label_en}
                    onChange={(e) => setDraft((d) => ({ ...d, label_en: e.target.value }))}
                    maxLength={64}
                  />
                </FieldRow>
                <FieldRow label="Название (RU)" htmlFor={`${slugId}-ru`}>
                  <TextInput
                    id={`${slugId}-ru`}
                    type="text"
                    value={draft.label_ru}
                    onChange={(e) => setDraft((d) => ({ ...d, label_ru: e.target.value }))}
                    maxLength={64}
                  />
                </FieldRow>
                <FieldRow label="Иконка" htmlFor={`${slugId}-icon`}>
                  <Select
                    id={`${slugId}-icon`}
                    value={draft.icon}
                    onChange={(e) =>
                      setDraft((d) => ({ ...d, icon: e.target.value as MarkTypeIcon }))
                    }
                  >
                    {MARK_TYPE_ICONS.map((icon) => (
                      <option key={icon} value={icon}>
                        {markIconLabel(icon)}
                      </option>
                    ))}
                  </Select>
                </FieldRow>
                <FieldRow label="Тяжесть" htmlFor={`${slugId}-sev`}>
                  <Select
                    id={`${slugId}-sev`}
                    value={draft.severity}
                    onChange={(e) => setDraft((d) => ({ ...d, severity: Number(e.target.value) }))}
                  >
                    {SEVERITY_OPTIONS.map((severity) => (
                      <option key={severity} value={severity}>
                        {severity} — {severityLabel(severity)}
                      </option>
                    ))}
                  </Select>
                </FieldRow>
              </div>
            </div>
          ) : null}
        </EntitySheet>
      ) : null}
    </>
  );
}
