'use client';

import type { RoleOption } from '@squad/shared-types';
import Link from 'next/link';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { RequestErrorBanner } from '@/components/RequestErrorBanner';
import { RoleColorDot } from '@/components/RoleColorDot';
import {
  Button,
  Card,
  CardBody,
  CardFooter,
  CardHeader,
  FieldRow,
  InlineBanner,
  PageContainer,
  PageHeader,
  SegmentedControl,
  Select,
  Skeleton,
  Table,
  TableBody,
  TableHead,
  TableRow,
  Td,
  Textarea,
  Th,
} from '@/components/ui';
import { apiResult } from '@/lib/api';
import { describeHttpStatus, describeLoadError } from '@/lib/load-error';
import { hasPermission, useMe } from '@/lib/me-context';
import { useLatestRequest } from '@/lib/use-latest-request';
import { ApplicationsSection } from './ApplicationsSection';

/** Russian text for the machine codes the whitelist API answers with. */
const WHITELIST_ERROR_MESSAGES: Record<string, string> = {
  owner_role_forbidden: 'роль владельца панели нельзя использовать для whitelist',
  role_not_found: 'выбранная роль не найдена',
  whitelist_role_not_configured: 'сначала выберите роль для whitelist',
};

/** Turns a failed whitelist response body into a sentence; never prints `[object Object]`. */
function describeWhitelistError(body: unknown, status: number): string {
  const { error, max_rows: maxRows } = (body ?? {}) as { error?: unknown; max_rows?: unknown };
  if (error === 'too_many_rows' && typeof maxRows === 'number') {
    return `в файле слишком много строк (максимум ${maxRows})`;
  }
  if (typeof error === 'string' && WHITELIST_ERROR_MESSAGES[error]) {
    return WHITELIST_ERROR_MESSAGES[error];
  }
  return describeHttpStatus(status);
}

interface WhitelistSettings {
  whitelist_role_id: string | null;
  whitelist_role_name: string | null;
}

interface ImportSkippedRow {
  line: number;
  raw: string;
  reason:
    | 'malformed_row'
    | 'invalid_steam_id64'
    | 'player_not_found'
    | 'duplicate_steam_id64'
    | 'comment_too_long'
    | 'owner_role_protected'
    | 'role_assignment_forbidden';
}

interface ImportResult {
  total_rows: number;
  imported: number;
  skipped: ImportSkippedRow[];
}

const SKIP_REASON_LABEL: Record<ImportSkippedRow['reason'], string> = {
  malformed_row: 'некорректная строка',
  invalid_steam_id64: 'некорректный SteamID64',
  player_not_found: 'игрок не найден',
  duplicate_steam_id64: 'SteamID64 уже встречался выше в файле',
  comment_too_long: 'комментарий длиннее 512 символов',
  owner_role_protected: 'владелец панели — роль не меняется',
  role_assignment_forbidden: 'у игрока другая роль — заменить её может только управляющий ролями',
};

type WhitelistTab = 'applications' | 'settings' | 'io';

export default function WhitelistSettingsPage() {
  const [tab, setTab] = useState<WhitelistTab>('applications');
  const [portalSlot, setPortalSlot] = useState<HTMLDivElement | null>(null);
  const [pendingCount, setPendingCount] = useState(0);
  const [settings, setSettings] = useState<WhitelistSettings | null>(null);
  const [roleOptions, setRoleOptions] = useState<RoleOption[]>([]);
  const { me } = useMe();
  const [picked, setPicked] = useState('');
  const [saving, setSaving] = useState(false);
  const [csv, setCsv] = useState('');
  const [importing, setImporting] = useState(false);
  const [importResult, setImportResult] = useState<ImportResult | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [rolesForbidden, setRolesForbidden] = useState(false);

  const roleSelectId = useId();
  const csvId = useId();
  // Set once the role picker took the saved role: a retry must not reset a pick
  // the operator has made since.
  const pickedInitialised = useRef(false);

  const startRequest = useLatestRequest();
  const refresh = useCallback(async () => {
    const request = startRequest();
    try {
      const [settingsRes, rolesRes] = await Promise.all([
        apiResult<WhitelistSettings>('/api/v1/whitelist/settings', request),
        apiResult<RoleOption[]>('/api/v1/roles', request),
      ]);
      if (request.signal.aborted) return;
      if (settingsRes.ok) {
        const loaded = settingsRes.data;
        setSettings(loaded);
        if (!pickedInitialised.current) {
          pickedInitialised.current = true;
          setPicked(loaded.whitelist_role_id ?? '');
        }
        setErr(null);
      } else {
        setErr(`Не удалось загрузить настройки: ${describeHttpStatus(settingsRes.error.status)}`);
      }
      if (rolesRes.ok) {
        setRoleOptions(rolesRes.data);
        setRolesForbidden(false);
      } else if (rolesRes.error.status === 403) {
        // whitelist:edit and role:view are independent permissions
        // (packages/shared-config/src/permissions.ts) — this is not a
        // failure, just an empty role picker, so it must not clobber a
        // settings-load error already set above.
        setRoleOptions([]);
        setRolesForbidden(true);
      } else {
        setErr(`Не удалось загрузить настройки: ${rolesRes.error.status}`);
      }
    } catch (e) {
      if (request.signal.aborted) return;
      setErr(`Ошибка сети: ${describeLoadError(e)}`);
    }
  }, [startRequest]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const canEdit = hasPermission(me, 'whitelist:edit');
  // Choosing the whitelist role decides what every whitelist editor can hand out, so the API requires user:manage_roles for it.
  const canManageRoles = hasPermission(me, 'user:manage_roles');
  const canPickRole = canEdit && canManageRoles;
  const assignableRoles = roleOptions.filter((r) => !(r.is_system_role && r.name === 'Owner'));

  async function saveRole() {
    if (!canPickRole) return;
    setSaving(true);
    setErr(null);
    setNotice(null);
    try {
      const res = await apiResult<WhitelistSettings>('/api/v1/whitelist/settings', {
        method: 'PUT',
        json: { whitelist_role_id: picked || null },
      });
      if (!res.ok) {
        setErr(
          `Ошибка сохранения: ${describeWhitelistError(res.error.jsonBody(), res.error.status)}`,
        );
        return;
      }
      setSettings(res.data);
      setNotice('Роль для whitelist сохранена.');
    } catch {
      setErr(`Ошибка сети: ${describeLoadError(null)}`);
    } finally {
      setSaving(false);
    }
  }

  async function importCsv() {
    if (!canEdit || !csv.trim()) return;
    setImporting(true);
    setErr(null);
    setImportResult(null);
    try {
      const res = await apiResult<ImportResult>('/api/v1/whitelist/import', {
        method: 'POST',
        json: { csv },
      });
      if (!res.ok) {
        setErr(`Ошибка импорта: ${describeWhitelistError(res.error.jsonBody(), res.error.status)}`);
        return;
      }
      setImportResult(res.data);
    } catch {
      setErr(`Ошибка сети: ${describeLoadError(null)}`);
    } finally {
      setImporting(false);
    }
  }

  return (
    <PageContainer width="reading">
      <PageHeader
        title="Whitelist"
        subtitle={
          <span title="Добавление и снятие игрока с whitelist — это выдача/снятие роли whitelist (та же модель, что и обычные роли панели).">
            Заявки игроков, роль whitelist и импорт / экспорт списка.
          </span>
        }
      />

      {err ? <RequestErrorBanner message={err} onRetry={() => void refresh()} /> : null}
      {notice ? (
        <InlineBanner
          tone="good"
          title={notice}
          onDismiss={() => setNotice(null)}
          dismissLabel="Скрыть сообщение"
        />
      ) : null}
      {settings && me && !canEdit ? (
        <InlineBanner
          tone="info"
          title="Только просмотр"
          description="Для изменения whitelist нужно право «Управлять whitelist»."
        />
      ) : null}

      {!settings || !me ? (
        <Card>
          <Skeleton variant="block" count={3} label="Загрузка настроек whitelist" />
        </Card>
      ) : (
        <>
          {/* §2.G: вкладки, «Заявки» — первая; неактивные панели скрыты, но смонтированы (запросы те же). */}
          <SegmentedControl
            ariaLabel="Разделы whitelist"
            value={tab}
            onChange={(value) => setTab(value as WhitelistTab)}
            items={[
              {
                value: 'applications',
                label: pendingCount > 0 ? `Заявки (${pendingCount})` : 'Заявки',
              },
              { value: 'settings', label: 'Настройки' },
              { value: 'io', label: 'Импорт / экспорт' },
            ]}
          />

          <div hidden={tab !== 'applications'}>
            <ApplicationsSection
              canEdit={canEdit}
              canManageRoles={canManageRoles}
              settingsSlot={portalSlot}
              onPendingCount={setPendingCount}
            />
          </div>

          <div hidden={tab !== 'settings'} className="space-y-4">
            {/* Настройки портала заявок приходят сюда из ApplicationsSection (§2.G, ревью П5 W12). */}
            <div ref={setPortalSlot} className="empty:hidden" />
            <Card padding="none">
              <CardHeader title="Роль whitelist" />
              <CardBody className="space-y-3">
                <div className="flex flex-wrap items-center gap-3">
                  {settings.whitelist_role_id ? (
                    <span className="inline-flex items-center gap-2 text-[13px]">
                      <RoleColorDot
                        color={
                          roleOptions.find((r) => r.id === settings.whitelist_role_id)?.color ?? ''
                        }
                      />
                      <span className="font-medium">{settings.whitelist_role_name}</span>
                    </span>
                  ) : (
                    <span className="text-xs text-ink-3">Роль не выбрана</span>
                  )}
                  {settings.whitelist_role_id ? (
                    <Link
                      href={`/settings/groups/${settings.whitelist_role_id}/members`}
                      className="text-xs text-accent no-underline hover:brightness-110"
                    >
                      Список участников
                    </Link>
                  ) : null}
                </div>

                {canEdit && !canManageRoles ? (
                  <p className="text-xs text-ink-3">
                    Выбрать роль whitelist может только пользователь с правом управления ролями.
                  </p>
                ) : null}
                {canPickRole && rolesForbidden ? (
                  <p className="text-xs text-ink-3">
                    Список ролей недоступен: нужно право «Просмотр ролей».
                  </p>
                ) : null}
                {canPickRole ? (
                  <FieldRow label="Роль для whitelist" htmlFor={roleSelectId}>
                    <Select
                      id={roleSelectId}
                      value={picked}
                      disabled={rolesForbidden}
                      onChange={(e) => setPicked(e.target.value)}
                    >
                      <option value="">— не выбрана —</option>
                      {assignableRoles.map((r) => (
                        <option key={r.id} value={r.id}>
                          {r.name}
                        </option>
                      ))}
                    </Select>
                  </FieldRow>
                ) : null}
              </CardBody>
              {canPickRole ? (
                <CardFooter>
                  <Button
                    variant="primary"
                    loading={saving}
                    disabled={picked === (settings.whitelist_role_id ?? '')}
                    onClick={() => void saveRole()}
                  >
                    Сохранить
                  </Button>
                </CardFooter>
              ) : null}
            </Card>
          </div>

          <div hidden={tab !== 'io'} className="space-y-4">
            <Card padding="none">
              <CardHeader title="Импорт CSV" />
              <CardBody className="space-y-3">
                <FieldRow
                  label="Строки CSV"
                  htmlFor={csvId}
                  hint={
                    <>
                      Формат: одна строка на игрока — <code>SteamID64[,комментарий]</code>. Строки
                      без корректного SteamID64, с неизвестным игроком, с владельцем панели или (без
                      права управления ролями) с игроком, у которого уже есть другая роль, будут
                      пропущены и показаны ниже.
                    </>
                  }
                >
                  <Textarea
                    id={csvId}
                    value={csv}
                    onChange={(e) => setCsv(e.target.value)}
                    disabled={!canEdit}
                    rows={6}
                    placeholder={'76561198000000001,комментарий\n76561198000000002'}
                    className="resize-y font-mono"
                  />
                </FieldRow>

                {canEdit && !settings.whitelist_role_id ? (
                  <InlineBanner
                    tone="warn"
                    title="Сначала выберите роль whitelist"
                    description="Без выбранной роли импорт недоступен."
                  />
                ) : null}

                {importResult ? (
                  <div className="space-y-3">
                    <p className="text-[13px]">
                      Импортировано {importResult.imported} из {importResult.total_rows}
                      {importResult.skipped.length > 0
                        ? `, пропущено ${importResult.skipped.length}`
                        : ''}
                      .
                    </p>
                    {importResult.skipped.length > 0 ? (
                      <Table dense ariaLabel="Пропущенные строки импорта">
                        <TableHead>
                          <tr>
                            <Th align="right" width="5rem">
                              Строка
                            </Th>
                            <Th>Содержимое</Th>
                            <Th>Причина</Th>
                          </tr>
                        </TableHead>
                        <TableBody>
                          {importResult.skipped.map((row) => (
                            <TableRow key={row.line} tone="warn">
                              <Td numeric className="font-mono">
                                {row.line}
                              </Td>
                              <Td className="break-all font-mono text-xs">{row.raw}</Td>
                              <Td className="text-ink-2">{SKIP_REASON_LABEL[row.reason]}</Td>
                            </TableRow>
                          ))}
                        </TableBody>
                      </Table>
                    ) : null}
                  </div>
                ) : null}
              </CardBody>
              {canEdit ? (
                <CardFooter>
                  <Button
                    variant="primary"
                    loading={importing}
                    disabled={!csv.trim() || !settings.whitelist_role_id}
                    onClick={() => void importCsv()}
                  >
                    Импортировать
                  </Button>
                </CardFooter>
              ) : null}
            </Card>

            <Card padding="none">
              <CardHeader title="Экспорт CSV" />
              <CardBody>
                {/* Настоящий `<a>`: адрес отдаёт файл, а не страницу приложения. */}
                <a
                  href="/api/v1/whitelist/export"
                  className="inline-flex h-8 items-center rounded-ctl border border-line bg-raised px-3 text-xs font-medium text-ink no-underline transition-colors duration-150 hover:bg-line-2"
                >
                  Скачать whitelist.csv
                </a>
              </CardBody>
            </Card>
          </div>
        </>
      )}
    </PageContainer>
  );
}
