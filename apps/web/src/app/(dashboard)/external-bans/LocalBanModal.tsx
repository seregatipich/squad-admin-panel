'use client';

import { useId, useState } from 'react';
import { Button, FieldRow, InlineBanner, Modal, Select, TextInput } from '@/components/ui';
import { type ExternalBanView, localBan } from '@/lib/data/external-bans';
import { describeMutationError } from '@/lib/mutation-error';
import { DURATION_OPTIONS, REASON_MAX, validateReason } from './helpers';

const ERRORS: Record<string, string> = {
  already_converted: 'Из этого внешнего бана уже сделан локальный.',
  duration_too_long: 'Эта длительность больше разрешённой вам. Выберите короче.',
  unknown_rule: 'Правило наказания не найдено.',
  not_found: 'Игрок или внешний бан не найден — возможно, список уже обновился.',
};

/**
 * Confirmation of `POST /players/{id}/external-bans/{extId}/local-ban`: a global local ban for the
 * known player of an external ban. Reason defaults to the external one on the backend.
 */
export function LocalBanModal({
  ban,
  playerName,
  onClose,
  onDone,
}: {
  ban: ExternalBanView & { player_id: number };
  playerName: string;
  onClose: () => void;
  onDone: () => void;
}) {
  const [duration, setDuration] = useState('');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const durationId = useId();

  async function submit() {
    const invalid = validateReason(reason);
    if (invalid) {
      setError(invalid);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await localBan(ban.player_id, ban.id, {
        duration_minutes: duration === '' ? undefined : Number(duration),
        reason: reason.trim() || undefined,
      });
    } catch (thrown) {
      setError(describeMutationError(thrown, ERRORS).message);
      setBusy(false);
      return;
    }
    setBusy(false);
    onDone();
  }

  return (
    <Modal
      open
      onClose={() => {
        if (!busy) onClose();
      }}
      title="Локальный бан из внешнего"
      size="md"
      closeLabel="Закрыть окно"
      footer={
        <>
          <Button onClick={onClose} disabled={busy}>
            Отмена
          </Button>
          <Button variant="destructive" loading={busy} onClick={() => void submit()}>
            Забанить
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <p className="text-sm text-ink-2">
          {playerName} получит глобальный бан на всех серверах. Из одного внешнего бана можно
          сделать только один локальный.
        </p>
        {error ? <InlineBanner tone="crit" title={error} /> : null}
        <FieldRow label="Срок" htmlFor={durationId}>
          <Select
            id={durationId}
            value={duration}
            onChange={(event) => setDuration(event.target.value)}
          >
            {DURATION_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </Select>
        </FieldRow>
        <FieldRow label="Причина" hint="Пусто — причина внешнего бана.">
          <TextInput
            value={reason}
            maxLength={REASON_MAX}
            onChange={(event) => setReason(event.target.value)}
          />
        </FieldRow>
      </div>
    </Modal>
  );
}
