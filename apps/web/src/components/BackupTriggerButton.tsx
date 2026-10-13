'use client';
import { useEffect, useState } from 'react';
import { AlertDialog, Button, InlineBanner } from '@/components/ui';
import { apiResult } from '@/lib/api';
import { describeHostActionError } from '@/lib/api-error-text';

type Phase = 'idle' | 'confirming' | 'running' | 'done' | 'error';

interface Props {
  disabled?: boolean;
  disabledReason?: string;
  /** Called after a successful backup so the parent can refresh the snapshot list. */
  onBackedUp?: () => void;
}

/**
 * Triggers a manual restic backup through `POST /api/v1/host/backups`. Mirrors {@link DockerPruneButton}'s confirm-modal state
 * machine with a single {@link AlertDialog} confirm step. Tone is normal, not `destructive`: a backup overwrites and deletes nothing (§5).
 */
export function BackupTriggerButton({ disabled, disabledReason, onBackedUp }: Props) {
  const [phase, setPhase] = useState<Phase>('idle');
  const [errorText, setErrorText] = useState<string | null>(null);

  useEffect(() => {
    if (phase !== 'done') return;
    const t = setTimeout(() => setPhase('idle'), 8_000);
    return () => clearTimeout(t);
  }, [phase]);

  async function onConfirm() {
    setPhase('running');
    setErrorText(null);
    try {
      const res = await apiResult<unknown>('/api/v1/host/backups', {
        method: 'POST',
        discardBody: true,
      });
      if (!res.ok) {
        if (res.error.status === 403) {
          setErrorText('Нет прав на эту операцию.');
        } else {
          setErrorText(`Не удалось создать бэкап: ${describeHostActionError(res.error)}`);
        }
        setPhase('error');
        return;
      }
      setPhase('done');
      onBackedUp?.();
    } catch (err) {
      setErrorText(`Не удалось дотянуться до агента: ${(err as Error).message}`);
      setPhase('error');
    }
  }

  function close() {
    setPhase('idle');
    setErrorText(null);
  }

  const isModalOpen = phase === 'confirming' || phase === 'running' || phase === 'error';

  return (
    <>
      <Button
        onClick={() => setPhase('confirming')}
        disabled={disabled}
        title={disabled ? disabledReason : 'Сделать резервную копию Postgres + Redis сейчас'}
      >
        Создать бэкап
      </Button>
      {phase === 'done' ? <span className="ml-2 text-xs text-good">Бэкап создан</span> : null}

      {/* Окно монтируется только на время вопроса: закрытый `<dialog>` остаётся
          в разметке, и его содержимое иначе продолжало бы отвечать на поиск. */}
      {isModalOpen ? (
        <AlertDialog
          open
          onClose={close}
          title="Создать бэкап?"
          tone="default"
          body={
            <>
              <p>
                Снимет логический дамп Postgres (pg_dump) и Redis (RDB) и добавит новый restic
                snapshot. Операция безопасна и ничего не перезаписывает. Может занять до минуты.
              </p>
              {phase === 'error' && errorText ? (
                <div className="mt-3">
                  <InlineBanner tone="crit" title={errorText} />
                </div>
              ) : null}
            </>
          }
          confirmLabel={phase === 'error' ? 'Повторить' : 'Создать бэкап'}
          cancelLabel={phase === 'error' ? 'Закрыть' : 'Отменить'}
          busy={phase === 'running'}
          onConfirm={onConfirm}
        />
      ) : null}
    </>
  );
}
