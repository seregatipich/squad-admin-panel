'use client';

import { useId, useState } from 'react';
import { Button, FieldRow, InlineBanner, Modal, Textarea } from '@/components/ui';
import { BULK_MAX, type MemberRecord } from '@/lib/data/roles';
import { parseImport } from './helpers';

interface Props {
  roleName: string;
  /** Resolves to an error text, or `null` once the import ran. */
  onImport: (members: MemberRecord[]) => Promise<string | null>;
  onClose: () => void;
}

/** Assigns the role to many players: pasted JSON in the export format, or one SteamID64 / EOS ID per line. */
export function ImportModal({ roleName, onImport, onClose }: Props) {
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const formId = useId();

  async function submit(event: React.SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    const parsed = parseImport(text);
    if (!parsed.ok) {
      setError(parsed.error);
      return;
    }
    setBusy(true);
    const failure = await onImport(parsed.members);
    setBusy(false);
    if (failure) setError(failure);
  }

  return (
    <Modal
      open
      onClose={() => {
        if (!busy) onClose();
      }}
      title={`Добавить участников в «${roleName}»`}
      size="md"
      mobileFullscreen
      closeLabel="Закрыть окно"
      footer={
        <>
          <Button onClick={onClose} disabled={busy}>
            Отмена
          </Button>
          <Button type="submit" form={formId} variant="primary" loading={busy}>
            Назначить
          </Button>
        </>
      }
    >
      <form id={formId} onSubmit={submit} className="space-y-3">
        {error ? <InlineBanner tone="crit" title={error} /> : null}
        <FieldRow
          label="Игроки"
          hint={`SteamID64 или EOS ID по одному в строке, либо JSON из экспорта. До ${BULK_MAX} за раз.`}
        >
          <Textarea rows={8} value={text} onChange={(event) => setText(event.target.value)} />
        </FieldRow>
      </form>
    </Modal>
  );
}
