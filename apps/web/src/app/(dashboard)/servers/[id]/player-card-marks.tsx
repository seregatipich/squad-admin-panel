'use client';
import { useId, useState } from 'react';
import {
  AlertDialog,
  Button,
  ChevronDownIcon,
  DateTime,
  FlagIcon,
  InlineBanner,
  TextInput,
} from '@/components/ui';
import { apiSend } from '@/lib/api';
import type { PlayerMark } from '@/lib/marks';
import { invalidateReadCache } from '@/lib/read-cache';
import { useApiResource } from '@/lib/use-polled-resource';
import type { MarkType } from '../../settings/mark-types/helpers';
import { describeMarkError, isStaleMarkError, markToneClass } from './player-card-helpers';

/**
 * Одна активная метка: заголовок с типом всегда виден, а комментарий и автор
 * прячутся за клик — при пачке меток список не распухает (треды можно
 * сворачивать по одной).
 */
function MarkCard({
  mark,
  canEdit,
  busy,
  onClear,
}: {
  mark: PlayerMark;
  canEdit: boolean;
  busy: boolean;
  onClear: () => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <li
      className={`rounded-ctl border border-line border-l-2 bg-raised px-3 py-2 ${markToneClass(mark.mark_type.severity)}`}
    >
      <div className="flex items-start justify-between gap-2">
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen((v) => !v)}
          className="inline-flex min-w-0 items-center gap-1.5 text-left text-[13px] font-medium"
          title={open ? 'Скрыть детали метки' : 'Показать комментарий и детали'}
        >
          <FlagIcon className="size-3.5 shrink-0" />
          <span className="truncate">{mark.mark_type.label_ru}</span>
          <ChevronDownIcon
            className={`size-3 shrink-0 text-ink-3 transition-transform duration-150 ${open ? '' : '-rotate-90'}`}
          />
        </button>
        {canEdit ? (
          <Button size="sm" disabled={busy} onClick={onClear}>
            Снять
          </Button>
        ) : null}
      </div>
      {open ? (
        <>
          {mark.comment ? <p className="mt-1 text-xs text-ink-2">{mark.comment}</p> : null}
          <p className="mt-1 text-2xs text-ink-4">
            {mark.created_by_name ? `поставил ${mark.created_by_name} · ` : ''}
            <DateTime value={mark.created_at} />
          </p>
        </>
      ) : null}
    </li>
  );
}

/**
 * Панель меток: активные метки карточками (тип, комментарий, автор, дата),
 * снятие через диалог с причиной — каждое снятие пишется в аудит API и
 * остаётся в «Снятые» ниже. Добавление — чипами типов вместо селекта.
 * Право `player:set_flags` проверяет и API; без него панель — только чтение.
 */
export function MarksPanel({
  playerId,
  marks,
  failed,
  canEdit,
  onChanged,
}: {
  playerId: string;
  marks: PlayerMark[];
  failed: boolean;
  canEdit: boolean;
  onChanged: () => void;
}) {
  const typesRead = useApiResource<MarkType[]>('/api/v1/mark-types', { enabled: canEdit });
  const types = (Array.isArray(typesRead.data) ? typesRead.data : []).filter((t) => t.is_active);
  const [typeId, setTypeId] = useState<number | null>(null);
  const [comment, setComment] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [clearTarget, setClearTarget] = useState<PlayerMark | null>(null);
  const [clearReason, setClearReason] = useState('');
  const [clearBusy, setClearBusy] = useState(false);
  const [reasonMissing, setReasonMissing] = useState(false);
  const reasonId = useId();

  const activeMarks = marks.filter((m) => m.active);
  const clearedMarks = marks.filter((m) => !m.active);
  const activeTypeIds = new Set(activeMarks.map((m) => m.mark_type.id));
  const options = types.filter((t) => !activeTypeIds.has(t.id));

  async function add() {
    if (!typeId || busy) return;
    setBusy(true);
    setError(null);
    // Кэш меток сбрасывается до запроса и после него: чтение, стартовавшее
    // посреди мутации, иначе закэшировало бы список «до» на весь TTL.
    invalidateReadCache(`/api/v1/players/${playerId}/marks`);
    try {
      await apiSend(`/api/v1/players/${playerId}/marks`, {
        method: 'POST',
        json: { mark_type_id: typeId, comment: comment.trim() || undefined },
      });
      setTypeId(null);
      setComment('');
      onChanged();
    } catch (e) {
      setError(describeMarkError(e));
      if (isStaleMarkError(e)) {
        setTypeId(null);
        onChanged();
      }
    } finally {
      invalidateReadCache(`/api/v1/players/${playerId}/marks`);
      setBusy(false);
    }
  }

  async function clear() {
    if (!clearTarget || clearBusy) return;
    // API (`RemoveMark.reason`) требует причину от 1 до 500 символов.
    if (clearReason.trim() === '') {
      setReasonMissing(true);
      return;
    }
    setClearBusy(true);
    setError(null);
    invalidateReadCache(`/api/v1/players/${playerId}/marks`);
    try {
      await apiSend(`/api/v1/players/${playerId}/marks/${clearTarget.id}`, {
        method: 'DELETE',
        json: { reason: clearReason.trim() },
      });
      setClearTarget(null);
      setClearReason('');
      onChanged();
    } catch (e) {
      setError(describeMarkError(e));
      if (isStaleMarkError(e)) {
        setClearTarget(null);
        onChanged();
      }
    } finally {
      invalidateReadCache(`/api/v1/players/${playerId}/marks`);
      setClearBusy(false);
    }
  }

  return (
    <section aria-label="Метки игрока" className="space-y-3">
      {failed ? (
        <InlineBanner
          tone="warn"
          title="Не удалось загрузить метки"
          description="Список ниже может быть неполным."
          action={
            <Button size="sm" onClick={onChanged}>
              Повторить
            </Button>
          }
        />
      ) : null}
      {activeMarks.length > 0 ? (
        <ul className="grid gap-2 sm:grid-cols-2">
          {activeMarks.map((mark) => (
            <MarkCard
              key={mark.id}
              mark={mark}
              canEdit={canEdit}
              busy={busy || clearBusy}
              onClear={() => {
                setClearReason('');
                setClearTarget(mark);
              }}
            />
          ))}
        </ul>
      ) : failed ? null : (
        <p className="text-xs text-ink-3">Активных меток нет.</p>
      )}

      {canEdit ? (
        <div className="space-y-2 rounded-ctl border border-line bg-raised/50 p-3">
          <p className="text-2xs font-medium uppercase tracking-[0.08em] text-ink-3">
            Поставить метку
          </p>
          {typesRead.error ? (
            <div className="flex flex-wrap items-center gap-2 text-2xs text-crit">
              <span role="alert">Не удалось загрузить типы меток.</span>
              <Button size="sm" onClick={() => void typesRead.refresh()}>
                Повторить
              </Button>
            </div>
          ) : options.length > 0 ? (
            <div className="flex flex-wrap gap-1.5">
              {options.map((t) => {
                const selected = typeId === t.id;
                return (
                  <button
                    key={t.id}
                    type="button"
                    aria-pressed={selected}
                    onClick={() => setTypeId(selected ? null : t.id)}
                    className={`inline-flex items-center gap-1 rounded-sm border px-2 py-1 text-xs transition ${
                      selected
                        ? 'border-accent bg-accent-dim font-medium text-ink'
                        : 'border-line bg-raised text-ink-2 hover:border-line-2 hover:text-ink'
                    }`}
                  >
                    <FlagIcon className="size-3 shrink-0" />
                    {t.label_ru}
                  </button>
                );
              })}
            </div>
          ) : (
            <p className="text-2xs text-ink-4">Все доступные метки уже поставлены.</p>
          )}
          <div className="flex flex-wrap items-center gap-2">
            <TextInput
              aria-label="Комментарий к метке"
              value={comment}
              onChange={(e) => setComment(e.target.value)}
              placeholder="Комментарий для других админов"
              size="sm"
              className="min-w-56 flex-1"
              maxLength={512}
            />
            <Button
              size="sm"
              variant="primary"
              onClick={() => void add()}
              disabled={!typeId || busy}
              loading={busy}
            >
              Поставить
            </Button>
          </div>
        </div>
      ) : null}

      {/* Журнал снятых меток: кто, когда и с какой причиной снял — каждое
          снятие также пишется в аудит API. */}
      {clearedMarks.length > 0 ? (
        <details className="space-y-1">
          <summary className="cursor-pointer select-none text-2xs font-medium uppercase tracking-[0.08em] text-ink-3">
            Снятые метки ({clearedMarks.length})
          </summary>
          <ul className="mt-1 space-y-1">
            {clearedMarks.map((mark) => (
              <li
                key={mark.id}
                className="rounded-ctl border border-line bg-raised/40 px-3 py-1.5 text-xs opacity-70"
              >
                <span className="font-medium text-ink-2 line-through">
                  {mark.mark_type.label_ru}
                </span>
                {mark.comment ? <span className="text-ink-3"> — {mark.comment}</span> : null}
                <span className="block text-2xs text-ink-4">
                  {mark.created_by_name ? `поставил ${mark.created_by_name} · ` : ''}
                  <DateTime value={mark.created_at} />
                  {' → '}
                  {mark.cleared_by_name ? `снял ${mark.cleared_by_name} · ` : 'снята · '}
                  <DateTime value={mark.cleared_at} />
                  {mark.clear_reason ? ` · «${mark.clear_reason}»` : ''}
                </span>
              </li>
            ))}
          </ul>
        </details>
      ) : null}

      {error ? (
        <p role="alert" className="text-2xs text-crit">
          {error}
        </p>
      ) : null}

      {/* Снятие метки с причиной: API требует её, она попадает в журнал
          метки и в аудит. */}
      <AlertDialog
        open={clearTarget !== null}
        onClose={() => {
          setClearTarget(null);
          setReasonMissing(false);
        }}
        title={`Снять метку «${clearTarget?.mark_type.label_ru ?? ''}»`}
        confirmLabel="Снять метку"
        tone="default"
        busy={clearBusy}
        onConfirm={clear}
        body={
          <div className="space-y-2">
            <p>
              Метка перестанет быть активной, но останется в журнале с автором и причиной снятия.
            </p>
            <TextInput
              id={reasonId}
              aria-label="Причина снятия"
              value={clearReason}
              onChange={(e) => {
                setClearReason(e.target.value);
                setReasonMissing(false);
              }}
              placeholder="Причина снятия"
              maxLength={500}
              aria-invalid={reasonMissing || undefined}
            />
            {reasonMissing ? (
              <p role="alert" className="text-xs text-crit">
                Укажите причину снятия
              </p>
            ) : null}
          </div>
        }
      />
    </section>
  );
}
