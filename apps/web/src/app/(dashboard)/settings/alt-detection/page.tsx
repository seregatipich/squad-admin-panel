'use client';

import { useEffect, useId, useState } from 'react';
import { LoadFailureState } from '@/components/LoadFailureState';
import {
  AlertDialog,
  Button,
  Card,
  CardBody,
  CardHeader,
  DateTime,
  EmptyState,
  FieldRow,
  InlineBanner,
  PageContainer,
  PageHeader,
  SkeletonTable,
  Table,
  TableBody,
  TableHead,
  TableRow,
  Td,
  TextInput,
  Th,
} from '@/components/ui';
import { classifyLoadFailure } from '@/lib/data/access';
import {
  addIgnoredIp,
  deleteIgnoredIp,
  getAltDetection,
  type IgnoredIpView,
  listIgnoredIps,
  putAltDetection,
} from '@/lib/data/alt-detection';
import { useHolds } from '@/lib/me-context';
import { describeMutationError } from '@/lib/mutation-error';
import { usePolledResource } from '@/lib/use-polled-resource';
import {
  type AltForm,
  formFromSettings,
  isValidIpOrCidr,
  SCORE_FIELDS,
  settingsFromForm,
} from './helpers';

const NO_IPS: readonly IgnoredIpView[] = [];
const ERRORS: Record<string, string> = {
  not_found: 'Сеть не найдена в исключениях — возможно, её уже удалили.',
};

/**
 * Alt detection on `/settings/alt-detection` (scoring) and `/settings/alt-detection/ignored-ips` (networks
 * left out of the shared-IP score). Reading needs `alts:read`, changes `alts:manage`.
 */
export default function AltDetectionPage() {
  const settings = usePolledResource('settings:alt-detection', (signal) =>
    getAltDetection({ signal }),
  );
  const ips = usePolledResource('settings:alt-ignored-ips', (signal) => listIgnoredIps({ signal }));
  const held = useHolds('alts:manage');
  const [rejected, setRejected] = useState(false);
  const canEdit = held && !rejected;
  const [form, setForm] = useState<AltForm | null>(null);
  const [cidr, setCidr] = useState('');
  const [comment, setComment] = useState('');
  const [busy, setBusy] = useState(false);
  const [pendingDelete, setPendingDelete] = useState<IgnoredIpView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const cidrId = useId();
  const loaded = settings.data;
  const failure = settings.error && !loaded ? classifyLoadFailure(settings.error) : null;
  const ipFailure = ips.error && !ips.data ? classifyLoadFailure(ips.error) : null;

  // The form starts from the stored scoring once it arrives; later reloads of the list do not reset edits.
  useEffect(() => {
    if (loaded) setForm((current) => current ?? formFromSettings(loaded));
  }, [loaded]);

  /** Runs one mutation; returns whether it succeeded. */
  async function run(action: () => Promise<unknown>, done: string): Promise<boolean> {
    setError(null);
    setNotice(null);
    setBusy(true);
    try {
      await action();
    } catch (thrown) {
      const described = describeMutationError(thrown, ERRORS);
      if (described.rejected) setRejected(true);
      else setError(described.message);
      return false;
    } finally {
      setBusy(false);
    }
    setNotice(done);
    return true;
  }

  async function save(event: React.SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!form) return;
    const checked = settingsFromForm(form);
    if (!checked.ok) {
      setError(checked.error);
      return;
    }
    if (await run(() => putAltDetection(checked.body), 'Настройки сохранены.')) {
      await settings.refresh();
      setForm(null);
    }
  }

  async function add(event: React.SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!isValidIpOrCidr(cidr)) {
      setError('Некорректный IP-адрес или CIDR-блок.');
      return;
    }
    const ok = await run(
      () => addIgnoredIp({ cidr: cidr.trim(), comment: comment.trim() || null }),
      'Исключение добавлено.',
    );
    if (ok) {
      setCidr('');
      setComment('');
      await ips.refresh();
    }
  }

  async function remove(row: IgnoredIpView) {
    if (await run(() => deleteIgnoredIp(row.cidr), 'Исключение удалено.')) await ips.refresh();
    setPendingDelete(null);
  }

  if (failure) {
    return (
      <PageContainer width="reading">
        <PageHeader title="Детекция альтов" />
        <LoadFailureState
          failure={failure}
          subject="настройки детекции альтов"
          onRetry={() => void settings.refresh()}
        />
      </PageContainer>
    );
  }

  const list = ips.data ?? NO_IPS;
  return (
    <PageContainer width="wide">
      <PageHeader
        title="Детекция альтов"
        subtitle="Как считаются очки сходства аккаунтов и какие сети не считаются общим IP."
      />
      {!canEdit && loaded ? (
        <InlineBanner
          tone="info"
          title="Только просмотр"
          description="Для изменения нужно право alts:manage."
        />
      ) : null}
      {notice ? <InlineBanner tone="good" title={notice} /> : null}
      {error ? <InlineBanner tone="crit" title={error} /> : null}

      <Card padding="none" as="section">
        <CardHeader title="Очки" />
        <CardBody padding="sm">
          {!form ? (
            <SkeletonTable rows={4} cols={2} label="Загрузка настроек" />
          ) : (
            <form onSubmit={save} className="space-y-4">
              <div className="grid gap-4 sm:grid-cols-2">
                {SCORE_FIELDS.map(({ key, label, hint }) => (
                  <FieldRow key={key} label={label} hint={hint}>
                    <TextInput
                      inputMode="numeric"
                      value={form[key]}
                      disabled={!canEdit}
                      onChange={(event) => setForm({ ...form, [key]: event.target.value })}
                    />
                  </FieldRow>
                ))}
              </div>
              {canEdit ? (
                <Button type="submit" variant="primary" loading={busy}>
                  Сохранить
                </Button>
              ) : null}
            </form>
          )}
        </CardBody>
      </Card>

      <Card padding="none" as="section">
        <CardHeader title="Исключённые сети" count={list.length > 0 ? list.length : undefined} />
        {canEdit ? (
          <CardBody padding="sm">
            <form onSubmit={add} className="grid gap-3 sm:grid-cols-[1fr_1fr_auto] sm:items-end">
              <FieldRow label="IP или CIDR" hint="Например 10.0.0.0/8 или 203.0.113.7.">
                <TextInput
                  id={cidrId}
                  value={cidr}
                  onChange={(event) => setCidr(event.target.value)}
                />
              </FieldRow>
              <FieldRow label="Комментарий">
                <TextInput
                  value={comment}
                  maxLength={500}
                  onChange={(event) => setComment(event.target.value)}
                />
              </FieldRow>
              <Button type="submit" variant="primary" loading={busy}>
                Добавить
              </Button>
            </form>
          </CardBody>
        ) : null}
        {ipFailure ? (
          <LoadFailureState
            failure={ipFailure}
            subject="исключённые сети"
            onRetry={() => void ips.refresh()}
          />
        ) : !ips.data ? (
          <CardBody padding="sm">
            <SkeletonTable rows={3} cols={4} label="Загрузка исключений" />
          </CardBody>
        ) : list.length === 0 ? (
          <EmptyState
            title="Исключений нет"
            description="Общий публичный адрес (вузы, провайдеры с CGNAT) можно исключить из подсчёта общего IP."
          />
        ) : (
          <Table ariaLabel="Исключённые сети">
            <TableHead>
              <tr>
                <Th>Сеть</Th>
                <Th>Комментарий</Th>
                <Th>Добавлена</Th>
                {canEdit ? <Th align="right">Действия</Th> : null}
              </tr>
            </TableHead>
            <TableBody>
              {list.map((row) => (
                <TableRow key={row.cidr}>
                  <Td className="font-mono text-xs">{row.cidr}</Td>
                  <Td className="text-ink-2">{row.comment ?? '—'}</Td>
                  <Td className="whitespace-nowrap">
                    <DateTime value={row.created_at} />
                  </Td>
                  {canEdit ? (
                    <Td align="right">
                      <Button size="sm" variant="destructive" onClick={() => setPendingDelete(row)}>
                        Убрать
                      </Button>
                    </Td>
                  ) : null}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </Card>

      <AlertDialog
        open={pendingDelete !== null}
        onClose={() => setPendingDelete(null)}
        title="Убрать исключение"
        body={`Сеть ${pendingDelete?.cidr} снова будет учитываться при подсчёте общего IP.`}
        confirmLabel="Убрать"
        busy={busy}
        onConfirm={() => {
          if (pendingDelete) void remove(pendingDelete);
        }}
      />
    </PageContainer>
  );
}
