'use client';
import Link from 'next/link';
import { useId, useState } from 'react';
import { MarkTypeIcon } from '@/components/MarkTypeIcon';
import { markBorderClass } from '@/components/mark-style';
import {
  AlertDialog,
  Button,
  ChevronDownIcon,
  DateTime,
  InlineBanner,
  TextInput,
} from '@/components/ui';
import { apiSend } from '@/lib/api';
import {
  isActiveMark,
  itemsOf,
  MARK_TYPES_PATH,
  type MarkItems,
  type MarkTypeView,
  type MarkView,
  markTitle,
  markTitles,
  playerMarksPrefix,
} from '@/lib/marks';
import { type ActionAuthor, actionAuthor, actionAuthorText } from '@/lib/moderation-actions';
import { invalidateReadCache } from '@/lib/read-cache';
import { usePlayerNames } from '@/lib/use-player-names';
import { useCachedResource } from '@/lib/use-polled-resource';
import { describeMarkError, isStaleMarkError } from './player-card-helpers';

/** Автор метки или снятия: ник со ссылкой на профиль, иначе «игрок #id» / «Сервис» / «Система». */
function MarkAuthor({
  author,
  names,
}: {
  author: ActionAuthor;
  names: ReadonlyMap<number, string | null>;
}) {
  const text = actionAuthorText(author, author.kind === 'player' ? names.get(author.id) : null);
  return author.kind === 'player' ? (
    <Link className="hover:underline" href={`/all-players/${author.id}`}>
      {text}
    </Link>
  ) : (
    <>{text}</>
  );
}

/**
 * Одна активная метка: заголовок с типом всегда виден, а комментарий и автор
 * прячутся за клик — при пачке меток список не распухает (треды можно
 * сворачивать по одной).
 */
function MarkCard({
  mark,
  title,
  canEdit,
  busy,
  onClear,
  names,
}: {
  mark: MarkView;
  title: string;
  canEdit: boolean;
  busy: boolean;
  onClear: () => void;
  names: ReadonlyMap<number, string | null>;
}) {
  const [open, setOpen] = useState(false);
  return (
    <li
      className={`rounded-ctl border border-line border-l-2 bg-raised px-3 py-2 ${markBorderClass(mark.mark_type)}`}
    >
      <div className="flex items-start justify-between gap-2">
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen((v) => !v)}
          className="inline-flex min-w-0 items-center gap-1.5 text-left text-[13px] font-medium"
          title={open ? 'Скрыть детали метки' : 'Показать комментарий и детали'}
        >
          <MarkTypeIcon code={mark.mark_type} className="size-3.5 shrink-0" />
          <span className="truncate">{title}</span>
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
            <MarkAuthor author={actionAuthor(mark)} names={names} /> ·{' '}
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
  marks: MarkView[];
  failed: boolean;
  canEdit: boolean;
  onChanged: () => void;
}) {
  // Типы нужны и без права ставить метки: из них берутся подписи.
  const typesRead = useCachedResource<MarkItems<MarkTypeView>>(MARK_TYPES_PATH);
  const allTypes = itemsOf(typesRead.data);
  const titles = markTitles(allTypes);
  const types = allTypes.filter((t) => t.active);
  const [typeCode, setTypeCode] = useState<string | null>(null);
  const [comment, setComment] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [clearTarget, setClearTarget] = useState<MarkView | null>(null);
  const [clearReason, setClearReason] = useState('');
  const [clearBusy, setClearBusy] = useState(false);
  const [reasonMissing, setReasonMissing] = useState(false);
  const reasonId = useId();

  const activeMarks = marks.filter(isActiveMark);
  const clearedMarks = marks.filter((m) => !isActiveMark(m));
  // Ники авторов — одним кэшируемым поиском на набор id, не запросом на строку.
  const names = usePlayerNames(
    marks.flatMap((m) =>
      [m.created_by_player_id, m.removed_by_player_id].filter((id): id is number => id !== null),
    ),
  );
  const activeCodes = new Set(activeMarks.map((m) => m.mark_type));
  const options = types.filter((t) => !activeCodes.has(t.code));
  const marksPrefix = playerMarksPrefix(playerId);

  async function add() {
    if (!typeCode || busy) return;
    setBusy(true);
    setError(null);
    // Кэш меток сбрасывается до запроса и после него: чтение, стартовавшее
    // посреди мутации, иначе закэшировало бы список «до» на весь TTL.
    invalidateReadCache(marksPrefix);
    try {
      await apiSend(marksPrefix, {
        method: 'POST',
        json: { mark_type: typeCode, comment: comment.trim() || undefined },
      });
      setTypeCode(null);
      setComment('');
      onChanged();
    } catch (e) {
      setError(describeMarkError(e));
      if (isStaleMarkError(e)) {
        setTypeCode(null);
        onChanged();
      }
    } finally {
      invalidateReadCache(marksPrefix);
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
    invalidateReadCache(marksPrefix);
    try {
      await apiSend(`${marksPrefix}/${clearTarget.id}`, {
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
      invalidateReadCache(marksPrefix);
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
              title={markTitle(titles, mark.mark_type)}
              names={names}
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
                const selected = typeCode === t.code;
                return (
                  <button
                    key={t.code}
                    type="button"
                    aria-pressed={selected}
                    onClick={() => setTypeCode(selected ? null : t.code)}
                    className={`inline-flex items-center gap-1 rounded-sm border px-2 py-1 text-xs transition ${
                      selected
                        ? 'border-accent bg-accent-dim font-medium text-ink'
                        : 'border-line bg-raised text-ink-2 hover:border-line-2 hover:text-ink'
                    }`}
                  >
                    <MarkTypeIcon code={t.code} className="size-3 shrink-0" />
                    {t.title}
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
              disabled={!typeCode || busy}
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
                  {markTitle(titles, mark.mark_type)}
                </span>
                {mark.comment ? <span className="text-ink-3"> — {mark.comment}</span> : null}
                <span className="block text-2xs text-ink-4">
                  <DateTime value={mark.created_at} />
                  {' → снята · '}
                  <DateTime value={mark.removed_at} /> ·{' '}
                  <MarkAuthor
                    author={actionAuthor({
                      created_by_player_id: mark.removed_by_player_id,
                      created_by_service_account_id: mark.removed_by_service_account_id,
                    })}
                    names={names}
                  />
                  {mark.remove_reason ? ` · «${mark.remove_reason}»` : ''}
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
        title={`Снять метку «${clearTarget ? markTitle(titles, clearTarget.mark_type) : ''}»`}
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
