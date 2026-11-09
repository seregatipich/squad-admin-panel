import { useState } from 'react';
import { invalidateReadCache } from '@/lib/read-cache';
import {
  type ActiveBan,
  describeUnbanError,
  isLedgerOnlyUnbanRefusal,
  sendUnban,
  UNBAN_ACKNOWLEDGE_REQUIRED_TEXT,
  type UnbanNotice,
} from './player-card-helpers';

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
  // Отказ «строки бана нет» оператор снимает явным подтверждением; без отказа флажка нет.
  const [acknowledgeNeeded, setAcknowledgeNeeded] = useState(false);
  const [acknowledged, setAcknowledged] = useState(false);
  const [notice, setNotice] = useState<UnbanNotice | null>(null);

  function begin() {
    setAcknowledgeNeeded(false);
    setAcknowledged(false);
    setNotice(null);
    setOpen(true);
  }

  async function submit() {
    if (!activeBan || busy) return;
    const trimmed = reason.trim();
    if (!trimmed) {
      setError('Укажите причину разбана — она попадёт в журнал.');
      return;
    }
    if (acknowledgeNeeded && !acknowledged) {
      setError(UNBAN_ACKNOWLEDGE_REQUIRED_TEXT);
      return;
    }
    setBusy(true);
    setError(null);
    // Чтение, стартовавшее посреди разбана, закэшировало бы состояние «до»
    // на 30 с, поэтому кэш игрока сбрасывается и до запроса, и после него.
    invalidateReadCache(`/api/v1/players/${playerId}`);
    try {
      setNotice(await sendUnban(activeBan.id, trimmed, acknowledgeNeeded));
      setOpen(false);
      setReason('');
    } catch (unbanErr) {
      setAcknowledgeNeeded(isLedgerOnlyUnbanRefusal(unbanErr));
      setAcknowledged(false);
      setError(describeUnbanError(unbanErr));
    } finally {
      // Журнал мог измениться и при отказе (бан уже сняли в другом окне), а у
      // игрока может остаться второй действующий бан — берём состояние с сервера.
      invalidateReadCache(`/api/v1/players/${playerId}`);
      onSettled();
      setBusy(false);
    }
  }

  return {
    open,
    reason,
    busy,
    error,
    acknowledgeNeeded,
    acknowledged,
    notice,
    begin,
    close: () => setOpen(false),
    setReason,
    setAcknowledged,
    dismissNotice: () => setNotice(null),
    submit,
  };
}

export type UnbanFlow = ReturnType<typeof useUnbanFlow>;
