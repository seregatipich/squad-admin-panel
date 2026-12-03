'use client';
import { Modal } from '@/components/ui';
import type { EventRecord } from '@/lib/data/dto';
import { formatDateTimeRu } from '@/lib/format';
import { kindLabel } from './helpers';

/**
 * Dialog with the full record of the selected event. `GET /events/{id}` does not exist: the list
 * row already carries the whole `EventRecord` (`payload.data`, `payload.ctx`, `ip` when allowed).
 */
export function EnvelopeModal({
  event,
  serverName,
  onClose,
}: {
  event: EventRecord | null;
  serverName?: string | null;
  onClose: () => void;
}) {
  return (
    <Modal
      open={event !== null}
      onClose={onClose}
      title={event ? kindLabel(event.event_type) : 'Событие'}
      description={
        event
          ? [
              formatDateTimeRu(event.event_at, '—', { seconds: true }),
              serverName ?? event.server_id,
              `#${event.id}`,
            ].join(' · ')
          : undefined
      }
      size="lg"
      closeLabel="Закрыть"
    >
      {event ? (
        <pre className="overflow-x-auto whitespace-pre-wrap break-words rounded-ctl bg-raised p-3 font-mono text-2xs leading-relaxed text-ink-2">
          {JSON.stringify(event, null, 2)}
        </pre>
      ) : null}
    </Modal>
  );
}
