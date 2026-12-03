'use client';
import { AlertDialog, Button, InlineBanner, Textarea } from '@/components/ui';
import { type ActiveBan, banScopeText } from './player-card-helpers';
import type { UnbanFlow } from './use-unban-flow';

/** «22.12.2026» — дата окончания бана. */
function fmtBanExpiry(iso: string): string {
  return new Date(iso).toLocaleDateString('ru-RU');
}

export function BanNotices({
  checkFailed,
  onRetry,
  activeBan,
  serverId,
}: {
  checkFailed: boolean;
  onRetry: () => void;
  activeBan: ActiveBan | null;
  serverId: string;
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
      {activeBan ? (
        <InlineBanner
          tone="crit"
          title={`Забанен ${banScopeText(activeBan, serverId)}${
            activeBan.expires_at ? ` до ${fmtBanExpiry(activeBan.expires_at)}` : ' навсегда'
          }`}
          description={activeBan.reason || 'Причина не указана.'}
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
  serverId,
  unban,
}: {
  playerName: string;
  activeBan: ActiveBan | null;
  serverId: string;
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
            {activeBan ? ` ${banScopeText(activeBan, serverId)}` : ''}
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
        </div>
      }
    />
  );
}
