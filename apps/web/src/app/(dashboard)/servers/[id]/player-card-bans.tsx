'use client';
import { AlertDialog, Button, Checkbox, InlineBanner, Textarea } from '@/components/ui';
import { type ActiveBan, UNBAN_ACKNOWLEDGE_LABEL, type UnbanNotice } from './player-card-helpers';
import type { UnbanFlow } from './use-unban-flow';

export function BanNotices({
  checkFailed,
  onRetry,
  notice,
  onDismissNotice,
  activeBan,
}: {
  checkFailed: boolean;
  onRetry: () => void;
  notice: UnbanNotice | null;
  onDismissNotice: () => void;
  activeBan: ActiveBan | null;
}) {
  return (
    <>
      {/* Активный бан — плашкой с причиной сразу на карточке, чтобы не
          лезть в журнал за контекстом. */}
      {checkFailed ? (
        <InlineBanner
          tone="warn"
          title="Не удалось проверить действующие баны"
          description="Отсутствие плашки бана ниже ничего не значит."
          action={
            <Button size="sm" onClick={onRetry}>
              Повторить
            </Button>
          }
        />
      ) : null}
      {notice ? (
        <InlineBanner
          tone="warn"
          title={notice.title}
          description={notice.description}
          onDismiss={onDismissNotice}
          dismissLabel="Скрыть предупреждение"
        />
      ) : null}
      {activeBan ? (
        <InlineBanner
          tone="crit"
          title={`Забанен${activeBan.server_name ? ` на «${activeBan.server_name}»` : ''}`}
          description={activeBan.reason ?? 'Причина не указана.'}
        />
      ) : null}
    </>
  );
}

/**
 * Разбан — обратимая операция (журнал остаётся), поэтому подтверждение
 * обычное, без ввода-челленджа; причина обязательна схемой API.
 */
export function UnbanDialog({
  playerName,
  activeBan,
  unban,
}: {
  playerName: string;
  activeBan: ActiveBan | null;
  unban: UnbanFlow;
}) {
  return (
    <AlertDialog
      open={unban.open && activeBan !== null}
      onClose={unban.close}
      title="Разбанить игрока"
      confirmLabel="Разбанить"
      tone="default"
      busy={unban.busy}
      onConfirm={unban.submit}
      body={
        <div className="space-y-3">
          <p>
            {playerName} — бан
            {activeBan?.server_name ? ` на «${activeBan.server_name}»` : ''}
            {activeBan?.reason ? ` (${activeBan.reason})` : ''} будет отменён.
          </p>
          <Textarea
            aria-label="Причина разбана"
            value={unban.reason}
            onChange={(e) => unban.setReason(e.target.value)}
            maxLength={300}
            rows={2}
            placeholder="Причина разбана"
            invalid={unban.error !== null}
          />
          {unban.error ? <p className="text-xs text-crit">{unban.error}</p> : null}
          {unban.acknowledgeNeeded ? (
            <Checkbox
              label={UNBAN_ACKNOWLEDGE_LABEL}
              checked={unban.acknowledged}
              onChange={(e) => unban.setAcknowledged(e.target.checked)}
            />
          ) : null}
        </div>
      }
    />
  );
}
