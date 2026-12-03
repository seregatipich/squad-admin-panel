import { useState } from 'react';
import { invalidateReadCache } from '@/lib/read-cache';
import { type ActiveBan, describeUnbanError, sendUnban } from './player-card-helpers';

interface UseUnbanFlowOptions {
  playerId: string | null;
  activeBan: ActiveBan | null;
  /** Вызывается после каждой попытки, удачной или нет: оттуда перечитывают журнал и баны. */
  onSettled: () => void;
}

/** Состояние и отправка разбана из карточки игрока. */
export function useUnbanFlow({ playerId, activeBan, onSettled }: UseUnbanFlowOptions) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  function begin() {
    setError(null);
    setOpen(true);
  }

  async function submit() {
    if (!activeBan || busy) return;
    const trimmed = reason.trim();
    if (!trimmed) {
      setError('Укажите причину разбана — она попадёт в журнал.');
      return;
    }
    setBusy(true);
    setError(null);
    // Чтение, стартовавшее посреди разбана, закэшировало бы состояние «до»
    // на 30 с, поэтому кэш игрока сбрасывается и до запроса, и после него.
    invalidateReadCache(`/api/v1/players/${playerId}`);
    invalidateReadCache('/api/v1/bans?');
    try {
      await sendUnban(activeBan.id, trimmed);
      setOpen(false);
      setReason('');
    } catch (unbanErr) {
      setError(describeUnbanError(unbanErr));
    } finally {
      // Журнал мог измениться и при отказе (бан уже сняли в другом окне), а у
      // игрока может остаться второй действующий бан — берём состояние с сервера.
      invalidateReadCache(`/api/v1/players/${playerId}`);
      invalidateReadCache('/api/v1/bans?');
      onSettled();
      setBusy(false);
    }
  }

  return {
    open,
    reason,
    busy,
    error,
    begin,
    close: () => setOpen(false),
    setReason,
    submit,
  };
}

export type UnbanFlow = ReturnType<typeof useUnbanFlow>;
