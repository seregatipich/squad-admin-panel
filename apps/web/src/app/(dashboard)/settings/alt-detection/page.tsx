'use client';
import { useCallback, useEffect, useId, useState } from 'react';
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
  InputGroupText,
} from '@/components/shadcn/input-group';
import { ListCard, ResponsiveList, RowActions } from '@/components/templates';
import {
  AlertDialog,
  Button,
  Card,
  CardBody,
  CardFooter,
  CardHeader,
  EmptyState,
  FieldRow,
  InlineBanner,
  PageContainer,
  PageHeader,
  Skeleton,
  SkeletonTable,
  Table,
  TableBody,
  TableHead,
  TableRow,
  Td,
  TextInput,
  Th,
} from '@/components/ui';
import { apiFetch, apiResult, apiSend } from '@/lib/api';
import { describeKnownError } from '@/lib/api-error-text';
import { useLatestRequest } from '@/lib/use-latest-request';
import {
  type AltDetectionSettingsForm,
  isValidIpOrCidr,
  validateAltDetectionSettingsForm,
} from './helpers';

interface IgnoredIp {
  id: string;
  cidr: string;
  note: string | null;
  created_by: string | null;
  author_name: string | null;
  created_at: string;
}

interface AltDetectionSettingsView extends AltDetectionSettingsForm {
  updated_at: string | null;
  updated_by_player_id: string | null;
}

type Banner = { kind: 'ok' | 'err'; text: string } | null;

/** Russian text for the machine codes the alt-detection settings API answers with. */
const ALT_DETECTION_ERROR_TEXT: Record<string, string> = {
  medium_threshold_above_high_threshold: 'Порог «средний» не может быть больше порога «высокий».',
  cidr_already_ignored: 'Этот адрес уже добавлен в исключения.',
  not_found: 'Запись не найдена: возможно, её уже удалили.',
};

export default function AltDetectionPage() {
  const [settings, setSettings] = useState<AltDetectionSettingsView | null>(null);
  const [ignoredIps, setIgnoredIps] = useState<IgnoredIp[]>([]);
  const [loading, setLoading] = useState(true);
  const [forbidden, setForbidden] = useState(false);
  // Изменения требуют права player:manage_alt_detection, а не только «История IP».
  const [canEdit, setCanEdit] = useState(false);
  const [banner, setBanner] = useState<Banner>(null);

  const [newCidr, setNewCidr] = useState('');
  const [newNote, setNewNote] = useState('');
  const [addingIp, setAddingIp] = useState(false);
  const [savingSettings, setSavingSettings] = useState(false);
  // Raw text of each numeric field, so it can be cleared and retyped without snapping to a default.
  const [rawFields, setRawFields] = useState<
    Partial<Record<keyof AltDetectionSettingsForm, string>>
  >({});
  const [pendingDelete, setPendingDelete] = useState<IgnoredIp | null>(null);
  const [deleting, setDeleting] = useState(false);

  const cidrInputId = useId();
  const noteInputId = useId();

  const startLoad = useLatestRequest();
  const startIgnoredIpsRead = useLatestRequest();

  /** Resolves to `false` when a newer load replaced this one, so `reload` drops its outcome too. */
  const load = useCallback(async (): Promise<boolean> => {
    const request = startLoad();
    try {
      const result = await apiResult<{
        settings: AltDetectionSettingsView;
        ignored_ips: IgnoredIp[];
        can_edit: boolean;
      }>('/api/v1/settings/alt-detection', request);
      if (request.signal.aborted) return false;
      if (!result.ok) {
        if (result.error.status === 401 || result.error.status === 403) {
          setForbidden(true);
          return true;
        }
        throw result.error;
      }
      setSettings(result.data.settings);
      setIgnoredIps(result.data.ignored_ips);
      setCanEdit(result.data.can_edit);
      return true;
    } catch (e) {
      if (request.signal.aborted) return false;
      throw e;
    }
  }, [startLoad]);

  // Re-reads only the exclusion list: a full `load()` would replace the weight
  // form and drop the operator's unsaved edits.
  const refreshIgnoredIps = useCallback(async () => {
    const request = startIgnoredIpsRead();
    try {
      const result = await apiResult<{ ignored_ips: IgnoredIp[] }>(
        '/api/v1/settings/alt-detection',
        request,
      );
      if (request.signal.aborted) return;
      if (!result.ok) throw result.error;
      setIgnoredIps(result.data.ignored_ips);
    } catch (e) {
      if (request.signal.aborted) return;
      throw e;
    }
  }, [startIgnoredIpsRead]);

  const reload = useCallback(async () => {
    setLoading(true);
    try {
      if (!(await load())) return;
      setBanner(null);
    } catch (e) {
      setBanner({ kind: 'err', text: describeKnownError(e, ALT_DETECTION_ERROR_TEXT) });
    }
    setLoading(false);
  }, [load]);

  useEffect(() => {
    void reload();
  }, [reload]);

  async function addIgnoredIp(e: React.SubmitEvent<HTMLFormElement>) {
    e.preventDefault();
    const cidr = newCidr.trim();
    if (!isValidIpOrCidr(cidr)) {
      setBanner({ kind: 'err', text: 'Некорректный IP-адрес или CIDR-блок.' });
      return;
    }
    setAddingIp(true);
    setBanner(null);
    try {
      await apiSend('/api/v1/settings/alt-detection/ignored-ips', {
        method: 'POST',
        json: { cidr, note: newNote.trim() || undefined },
      });
      setNewCidr('');
      setNewNote('');
      await refreshIgnoredIps();
      setBanner({ kind: 'ok', text: 'Исключение добавлено.' });
    } catch (e) {
      setBanner({ kind: 'err', text: describeKnownError(e, ALT_DETECTION_ERROR_TEXT) });
    } finally {
      setAddingIp(false);
    }
  }

  async function deleteIgnoredIp(row: IgnoredIp) {
    setDeleting(true);
    setBanner(null);
    try {
      await apiSend(`/api/v1/settings/alt-detection/ignored-ips/${row.id}`, { method: 'DELETE' });
      setPendingDelete(null);
      await refreshIgnoredIps();
      setBanner({ kind: 'ok', text: 'Исключение удалено.' });
    } catch (e) {
      setPendingDelete(null);
      setBanner({ kind: 'err', text: describeKnownError(e, ALT_DETECTION_ERROR_TEXT) });
    } finally {
      setDeleting(false);
    }
  }

  async function saveSettings(e: React.SubmitEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!settings) return;
    const validationError = validateAltDetectionSettingsForm(settings);
    if (validationError) {
      setBanner({ kind: 'err', text: validationError });
      return;
    }
    setSavingSettings(true);
    setBanner(null);
    try {
      const updated = await apiFetch<AltDetectionSettingsView>('/api/v1/settings/alt-detection', {
        method: 'PUT',
        json: {
          weight_shared_ip: settings.weight_shared_ip,
          weight_shared_name: settings.weight_shared_name,
          weight_young_account: settings.weight_young_account,
          weight_steamid_proximity: settings.weight_steamid_proximity,
          weight_coplay_overlap: settings.weight_coplay_overlap,
          steamid_delta_threshold: settings.steamid_delta_threshold,
          medium_threshold: settings.medium_threshold,
          high_threshold: settings.high_threshold,
          coplay_overlap_threshold_seconds: settings.coplay_overlap_threshold_seconds,
        },
      });
      setSettings(updated);
      setRawFields({});
      setBanner({ kind: 'ok', text: 'Параметры сохранены.' });
    } catch (e) {
      setBanner({ kind: 'err', text: describeKnownError(e, ALT_DETECTION_ERROR_TEXT) });
    } finally {
      setSavingSettings(false);
    }
  }

  function updateField(field: keyof AltDetectionSettingsForm, value: string) {
    setRawFields((prev) => ({ ...prev, [field]: value }));
    // A cleared field becomes NaN, which the submit validation rejects.
    setSettings((prev) =>
      prev ? { ...prev, [field]: value.trim() === '' ? Number.NaN : Number(value) } : prev,
    );
  }

  function fieldText(field: keyof AltDetectionSettingsForm): string {
    return rawFields[field] ?? String(settings?.[field] ?? '');
  }

  if (forbidden) {
    return (
      <PageContainer width="reading">
        <PageHeader title="Детектор альтов" />
        <InlineBanner
          tone="crit"
          title="Недостаточно прав"
          description="Для просмотра детектора альтов нужен доступ «История IP»."
        />
      </PageContainer>
    );
  }

  return (
    <PageContainer width="wide">
      <PageHeader
        title="Детектор альтов"
        subtitle={
          <span title="Настройки движка поиска кандидатов в альты по общим IP (см. карточку игрока → «Возможные альты»): исключения адресов из подсчёта очков и веса эвристик.">
            Поиск кандидатов в альты: исключения адресов, веса сигналов и пороги.
          </span>
        }
      />

      {canEdit ? null : (
        <InlineBanner
          tone="info"
          title="Только просмотр"
          description="Менять веса, пороги и исключения может роль с доступом «История IP» и правом редактировать роли."
        />
      )}
      {banner?.kind === 'ok' ? (
        <InlineBanner
          tone="good"
          title={banner.text}
          onDismiss={() => setBanner(null)}
          dismissLabel="Скрыть сообщение"
        />
      ) : null}
      {banner?.kind === 'err' ? (
        <InlineBanner
          tone="crit"
          title="Не удалось выполнить запрос"
          description={banner.text}
          onDismiss={() => setBanner(null)}
          dismissLabel="Скрыть сообщение"
          action={
            settings ? undefined : (
              <Button size="sm" onClick={() => void reload()}>
                Повторить
              </Button>
            )
          }
        />
      ) : null}

      <Card padding="none">
        <CardHeader
          title="Игнорируемые IP и подсети"
          count={loading ? undefined : ignoredIps.length}
          description="Совпадения по этим адресам (VPN, CGNAT, интернет-кафе…) видны в списке кандидатов, но не увеличивают счёт."
        />
        {loading ? (
          <div className="p-3">
            <SkeletonTable rows={4} cols={5} label="Загрузка исключений" />
          </div>
        ) : ignoredIps.length === 0 ? (
          <EmptyState
            title="Исключений пока нет"
            description="Каждый адрес из этого списка перестаёт добавлять очки кандидату в альты."
          />
        ) : (
          // На телефоне — карточки (§1.3, ревью П5 W21): «Удалить…» в «⋯», а не за краем таблицы.
          <ResponsiveList
            label="Игнорируемые IP и подсети"
            framed={false}
            items={ignoredIps}
            getKey={(row) => row.id}
            renderCard={(row) => (
              <ListCard
                title={<span className="font-mono">{row.cidr}</span>}
                subtitle={
                  row.note ? <span className="text-xs text-ink-2">{row.note}</span> : undefined
                }
                meta={
                  <>
                    <span>{row.author_name ?? 'Система'}</span>
                    <span>{new Date(row.created_at).toLocaleString('ru-RU')}</span>
                  </>
                }
                actions={
                  canEdit && !deleting ? (
                    <RowActions
                      label={`Действия: ${row.cidr}`}
                      title={row.cidr}
                      cancelLabel="Отмена"
                      actions={[
                        {
                          label: 'Удалить…',
                          destructive: true,
                          onSelect: () => setPendingDelete(row),
                        },
                      ]}
                    />
                  ) : undefined
                }
              />
            )}
            table={
              <Table ariaLabel="Игнорируемые IP и подсети">
                <TableHead>
                  <tr>
                    <Th>CIDR</Th>
                    <Th>Заметка</Th>
                    <Th>Кто добавил</Th>
                    <Th>Добавлено</Th>
                    <Th align="right">
                      <span className="sr-only">Действия</span>
                    </Th>
                  </tr>
                </TableHead>
                <TableBody>
                  {ignoredIps.map((row) => (
                    <TableRow key={row.id}>
                      <Td className="font-mono text-xs">{row.cidr}</Td>
                      <Td className="text-ink-2">{row.note ?? '—'}</Td>
                      <Td className="text-ink-3">{row.author_name ?? 'Система'}</Td>
                      <Td className="whitespace-nowrap text-ink-3">
                        {new Date(row.created_at).toLocaleString('ru-RU')}
                      </Td>
                      <Td align="right">
                        {canEdit ? (
                          <Button
                            size="sm"
                            disabled={deleting}
                            onClick={() => setPendingDelete(row)}
                          >
                            Удалить
                          </Button>
                        ) : null}
                      </Td>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            }
          />
        )}
        {canEdit ? (
          <form onSubmit={addIgnoredIp}>
            <CardBody className="flex flex-wrap items-end gap-3 border-t border-line">
              <FieldRow label="IP или CIDR" htmlFor={cidrInputId} className="w-48">
                <TextInput
                  id={cidrInputId}
                  type="text"
                  value={newCidr}
                  onChange={(e) => setNewCidr(e.target.value)}
                  placeholder="10.0.0.0/24"
                />
              </FieldRow>
              <FieldRow
                label="Заметка"
                htmlFor={noteInputId}
                hint="VPN, CGNAT, интернет-кафе…"
                className="w-64"
              >
                <TextInput
                  id={noteInputId}
                  type="text"
                  value={newNote}
                  onChange={(e) => setNewNote(e.target.value)}
                  maxLength={500}
                />
              </FieldRow>
              <Button
                type="submit"
                variant="primary"
                loading={addingIp}
                disabled={newCidr.trim() === ''}
              >
                Добавить
              </Button>
            </CardBody>
          </form>
        ) : null}
      </Card>

      <Card padding="none">
        <CardHeader
          title="Параметры оценки"
          description="Вес каждого сигнала прибавляется к счёту кандидата один раз, если сигнал сработал. Итоговый счёт определяет уровень доверия: низкий — ниже порога «средний», средний — между порогами, высокий — на пороге «высокий» и выше."
        />
        {loading || !settings ? (
          <CardBody>
            <Skeleton variant="block" count={3} label="Загрузка параметров" />
          </CardBody>
        ) : (
          <form onSubmit={saveSettings}>
            <CardBody>
              {/* Две группы строк шаблона 1.5: подпись и пояснение слева, узкое поле с единицей справа (§2.G). */}
              <fieldset className="divide-y divide-line">
                <legend className="pb-1 text-xs font-medium uppercase tracking-wide text-ink-3">
                  Веса сигналов
                </legend>
                <NumberField
                  disabled={!canEdit}
                  label="Вес: общий IP"
                  unit="очк."
                  hint="Игроки заходили с одного адреса."
                  value={fieldText('weight_shared_ip')}
                  onChange={(v) => updateField('weight_shared_ip', v)}
                />
                <NumberField
                  disabled={!canEdit}
                  label="Вес: общий ник"
                  unit="очк."
                  hint="Совпадает один из ников."
                  value={fieldText('weight_shared_name')}
                  onChange={(v) => updateField('weight_shared_name', v)}
                />
                <NumberField
                  disabled={!canEdit}
                  label="Вес: молодой аккаунт"
                  unit="очк."
                  hint="Аккаунт Steam создан недавно."
                  value={fieldText('weight_young_account')}
                  onChange={(v) => updateField('weight_young_account', v)}
                />
                <NumberField
                  disabled={!canEdit}
                  label="Вес: близкий SteamID64"
                  unit="очк."
                  hint="SteamID64 отличаются меньше порога дельты."
                  value={fieldText('weight_steamid_proximity')}
                  onChange={(v) => updateField('weight_steamid_proximity', v)}
                />
                <NumberField
                  disabled={!canEdit}
                  label="Вес: совместная игра"
                  unit="очк."
                  hint="Игроки были на сервере одновременно дольше порога."
                  value={fieldText('weight_coplay_overlap')}
                  onChange={(v) => updateField('weight_coplay_overlap', v)}
                />
              </fieldset>
              <fieldset className="mt-5 divide-y divide-line">
                <legend className="pb-1 text-xs font-medium uppercase tracking-wide text-ink-3">
                  Пороги
                </legend>
                <NumberField
                  disabled={!canEdit}
                  label="Порог дельты SteamID64"
                  unit="ID"
                  hint="Насколько близкими считаются два SteamID64."
                  value={fieldText('steamid_delta_threshold')}
                  onChange={(v) => updateField('steamid_delta_threshold', v)}
                />
                <NumberField
                  disabled={!canEdit}
                  label="Порог совместной игры (сек)"
                  unit="сек"
                  hint="Сколько секунд одновременной игры засчитывается."
                  value={fieldText('coplay_overlap_threshold_seconds')}
                  onChange={(v) => updateField('coplay_overlap_threshold_seconds', v)}
                />
                <NumberField
                  disabled={!canEdit}
                  label="Порог доверия: средний"
                  unit="очк."
                  hint="Счёт, с которого кандидат — «средний»."
                  value={fieldText('medium_threshold')}
                  onChange={(v) => updateField('medium_threshold', v)}
                />
                <NumberField
                  disabled={!canEdit}
                  label="Порог доверия: высокий"
                  unit="очк."
                  hint="Счёт, с которого кандидат — «высокий»."
                  value={fieldText('high_threshold')}
                  onChange={(v) => updateField('high_threshold', v)}
                />
              </fieldset>
            </CardBody>
            {canEdit ? (
              <CardFooter>
                <Button type="submit" variant="primary" loading={savingSettings}>
                  Сохранить
                </Button>
              </CardFooter>
            ) : null}
          </form>
        )}
      </Card>

      <AlertDialog
        open={pendingDelete !== null}
        onClose={() => setPendingDelete(null)}
        title="Удалить исключение"
        body={
          <>
            Адрес «{pendingDelete?.cidr}» снова начнёт добавлять очки кандидатам в альты. Исключение
            можно завести заново.
          </>
        }
        confirmLabel="Удалить исключение"
        busy={deleting}
        onConfirm={() => {
          if (pendingDelete) void deleteIgnoredIp(pendingDelete);
        }}
      />
    </PageContainer>
  );
}

/** Строка числового параметра (шаблон 1.5): подпись и пояснение слева, узкое поле с единицей справа. */
function NumberField(props: {
  label: string;
  value: string;
  unit: string;
  hint: string;
  disabled?: boolean;
  onChange: (value: string) => void;
}) {
  const id = useId();
  const hintId = useId();
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 py-2.5">
      <div className="min-w-0 flex-1">
        <label htmlFor={id} className="text-sm text-ink">
          {props.label}
        </label>
        <p id={hintId} className="text-xs text-ink-3">
          {props.hint}
        </p>
      </div>
      {/* Узкое поле с единицей внутри (§1.5, ревью П5 W11): `InputGroup` + `InputGroupAddon`. */}
      <InputGroup className="h-9 w-36 shrink-0 pointer-coarse:h-11">
        <InputGroupInput
          id={id}
          type="number"
          min={0}
          className="text-right tabular-nums pointer-coarse:h-10"
          aria-describedby={hintId}
          disabled={props.disabled}
          value={props.value}
          onChange={(e) => props.onChange(e.target.value)}
        />
        <InputGroupAddon align="inline-end">
          <InputGroupText className="text-xs text-ink-3">{props.unit}</InputGroupText>
        </InputGroupAddon>
      </InputGroup>
    </div>
  );
}
