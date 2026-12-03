'use client';

import { useId, useState } from 'react';
import {
  Button,
  Card,
  CardBody,
  CardHeader,
  DateTime,
  FieldRow,
  InlineBanner,
  PageContainer,
  PageHeader,
  Select,
  TextInput,
} from '@/components/ui';
import { createUploadToken, type UploadTokenView, uploadLink } from '@/lib/data/media-tokens';
import type { MediaEntityType } from '@/lib/data/media-upload';
import { flashToast } from '@/lib/flash-toast';
import { useHolds } from '@/lib/me-context';
import { describeMutationError } from '@/lib/mutation-error';
import {
  EMPTY_UPLOAD_LINK_FORM,
  ENTITY_OPTIONS,
  UPLOAD_LINK_ERRORS,
  type UploadLinkForm,
  uploadTokenBody,
} from './helpers';

/**
 * Upload links: `POST /media/upload-tokens` (`media:write`) issues a one-time token for one upload linked to
 * an entity; the public page `/upload/<token>` spends it. The token is shown only in the answer, so the link is
 * kept on screen until the next one is issued. The backend has no route to list or revoke tokens.
 */
export default function UploadLinksPage() {
  const write = useHolds('media:write');
  const [rejected, setRejected] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [form, setForm] = useState<UploadLinkForm>(EMPTY_UPLOAD_LINK_FORM);
  const [issued, setIssued] = useState<UploadTokenView | null>(null);
  const id = useId();
  const canWrite = write && !rejected;

  async function submit(event: React.SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    const checked = uploadTokenBody(form);
    if (!checked.ok) {
      setError(checked.error);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      setIssued(await createUploadToken(checked.body));
    } catch (thrown) {
      const described = describeMutationError(thrown, UPLOAD_LINK_ERRORS);
      if (described.rejected) setRejected(true);
      else setError(described.message);
    } finally {
      setBusy(false);
    }
  }

  async function copy(link: string) {
    try {
      await navigator.clipboard.writeText(link);
      flashToast('Ссылка скопирована');
    } catch {
      flashToast('Не удалось скопировать: выделите ссылку и скопируйте вручную');
    }
  }

  if (!write) {
    return (
      <PageContainer width="reading">
        <PageHeader title="Ссылки для загрузки" />
        <InlineBanner
          tone="info"
          title="Недостаточно прав"
          description="Выдавать ссылки для загрузки может только оператор с правом media:write."
        />
      </PageContainer>
    );
  }

  const link = issued ? uploadLink(window.location.origin, issued.token) : null;

  return (
    <PageContainer width="reading">
      <PageHeader
        title="Ссылки для загрузки"
        subtitle="Одноразовая ссылка, по которой игрок без входа в панель загрузит видео или скриншот к жалобе, бану, заметке или игроку."
        subtitleDetails="Ссылка действует 7 дней и срабатывает один раз. Список выданных ссылок и отзыв бэкенд не поддерживает."
      />
      {error ? <InlineBanner tone="crit" title={error} /> : null}
      {rejected ? <InlineBanner tone="crit" title="Недостаточно прав для этого действия." /> : null}

      <Card padding="none" as="section">
        <CardHeader title="Новая ссылка" />
        <CardBody padding="sm">
          <form onSubmit={submit} className="space-y-3">
            <div className="grid gap-3 sm:grid-cols-2">
              <FieldRow label="К чему привязать" htmlFor={`${id}-type`}>
                <Select
                  id={`${id}-type`}
                  value={form.entityType}
                  onChange={(event) =>
                    setForm({ ...form, entityType: event.target.value as MediaEntityType })
                  }
                >
                  {ENTITY_OPTIONS.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </Select>
              </FieldRow>
              <FieldRow label="Номер" hint="Номер жалобы, бана, заметки, игрока или действия.">
                <TextInput
                  inputMode="numeric"
                  value={form.entityId}
                  onChange={(event) => setForm({ ...form, entityId: event.target.value })}
                />
              </FieldRow>
            </div>
            <Button type="submit" variant="primary" disabled={!canWrite || busy}>
              Выдать ссылку
            </Button>
          </form>
        </CardBody>
      </Card>

      {issued && link ? (
        <Card padding="none" as="section">
          <CardHeader title="Ссылка выдана" />
          <CardBody padding="sm">
            <div className="space-y-3">
              <FieldRow label="Ссылка для игрока">
                <TextInput
                  readOnly
                  value={link}
                  onFocus={(event) => event.currentTarget.select()}
                />
              </FieldRow>
              <div className="flex flex-wrap items-center gap-3 text-xs text-ink-3">
                <Button size="sm" onClick={() => void copy(link)}>
                  Скопировать
                </Button>
                <span>
                  Действует до <DateTime value={issued.expires_at} />. Повторно эту ссылку показать
                  нельзя.
                </span>
              </div>
            </div>
          </CardBody>
        </Card>
      ) : null}
    </PageContainer>
  );
}
