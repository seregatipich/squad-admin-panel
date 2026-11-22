'use client';

import { useState } from 'react';
import { RequestErrorBanner } from '@/components/RequestErrorBanner';
import {
  AlertDialog,
  Badge,
  Card,
  CardBody,
  CardHeader,
  EmptyState,
  InlineBanner,
  SkeletonTable,
  Switch,
} from '@/components/ui';
import { apiFetch } from '@/lib/api';
import { formatDateOrDash } from '@/lib/format';
import { describeLoadError } from '@/lib/load-error';
import { hasPermission, useMe } from '@/lib/me-context';
import { useApiResource } from '@/lib/use-polled-resource';
import { HowItWorks, withCode } from './sections';

const POLL_MS = 30_000;

/** Что токены, привязанные к серверу, говорят о том, скачивает ли он список. */
interface PullState {
  token_count: number;
  last_fetched_at: string | null;
  pulling: boolean;
}

/** Ответ `GET`/`PUT /api/v1/servers/:id/remote-lists`. */
export interface ServerRemoteLists {
  admins_via_remote_list: boolean;
  bans_via_remote_list: boolean;
  admins: PullState;
  bans: PullState;
}

type SwitchKey = 'admins_via_remote_list' | 'bans_via_remote_list';

function parseState(body: unknown): ServerRemoteLists | null {
  if (typeof body !== 'object' || body === null) return null;
  const value = body as Partial<ServerRemoteLists>;
  return value.admins && value.bans ? (value as ServerRemoteLists) : null;
}

/** Строка состояния под переключателем: скачивает ли сервер список и когда в последний раз. */
function pullStatus(enabled: boolean, pull: PullState) {
  const lastFetch = formatDateOrDash(pull.last_fetched_at, 'не запрашивался');
  if (pull.token_count === 0) {
    return {
      tone: 'warn' as const,
      text: 'Нет токена, привязанного к этому серверу: создайте его в «Настройки → Модерация → Списки для серверов».',
    };
  }
  if (pull.pulling) {
    return {
      tone: 'good' as const,
      text: `Сервер скачивает список. Последний запрос с адреса сервера: ${lastFetch}.`,
    };
  }
  return {
    tone: enabled ? ('warn' as const) : ('neutral' as const),
    text: `Сервер сейчас не скачивает список. Последний запрос с адреса сервера: ${lastFetch}. Запрос с другого адреса (например, ссылка открыта в браузере) не засчитывается.`,
  };
}

interface SwitchRowProps {
  switchLabel: string;
  description: string;
  risk?: string;
  enabled: boolean;
  pull: PullState;
  /** Что остаётся, пока переключатель включён, но сервер не скачивает список. */
  fallback: string;
  disabled: boolean;
  onChange: (next: boolean) => void;
}

function SwitchRow({
  switchLabel,
  description,
  risk,
  enabled,
  pull,
  fallback,
  disabled,
  onChange,
}: SwitchRowProps) {
  const status = pullStatus(enabled, pull);
  return (
    <div className="space-y-2 border-t border-line px-4 py-3 first:border-t-0">
      <div className="flex items-start justify-between gap-4">
        <div className="space-y-1">
          <div className="text-sm text-ink">{withCode(switchLabel)}</div>
          <details className="text-xs text-ink-3">
            <summary className="cursor-pointer text-accent pointer-coarse:py-3">
              Как это работает
            </summary>
            <p className="mt-1">{withCode(description)}</p>
          </details>
        </div>
        <Switch checked={enabled} onChange={onChange} label={switchLabel} disabled={disabled} />
      </div>
      {risk ? <p className="text-xs text-warn-ink">{risk}</p> : null}
      <div className="flex items-center gap-2 text-xs text-ink-3">
        <Badge tone={status.tone} size="sm">
          {pull.pulling ? 'скачивает' : 'не скачивает'}
        </Badge>
        <span>{status.text}</span>
      </div>
      {enabled && !pull.pulling ? (
        <InlineBanner
          tone="warn"
          title="Переключатель включён, но сервер не скачивает список"
          description={withCode(`Пока сервер не скачивает список, панель по-прежнему ${fallback}.`)}
        />
      ) : null}
    </div>
  );
}

/**
 * Секция настроек сервера «Списки админов и банов с панели» (issue #196).
 *
 * Два переключателя, оба выключены по умолчанию: «не писать Admins.cfg» (config-sync пропускает
 * сервер) и «баны через список панели» (бан = кик + запись в списке, без `AdminBan`). Каждый
 * действует только пока сервер виден скачивающим свой список: нужен токен, привязанный к этому
 * серверу, с недавним запросом. Включение переключателя банов требует подтверждения из-за риска
 * S6: матч, у которого загрузка списка не удалась, начинается с пустым списком банов.
 * Доступна пользователям с разрешением `config:edit`.
 *
 * @param serverId Сервер, настройки которого показаны.
 */
export function RemoteListsSection({ serverId }: { serverId: string }) {
  const { me } = useMe();
  const canEdit = hasPermission(me, 'config:edit');
  const path = `/api/v1/servers/${serverId}/remote-lists`;
  const resource = useApiResource<ServerRemoteLists>(path, {
    parse: parseState,
    intervalMs: POLL_MS,
    enabled: canEdit,
  });
  const [saving, setSaving] = useState(false);
  const [confirmBans, setConfirmBans] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  const state = resource.data;

  async function apply(key: SwitchKey, next: boolean) {
    setSaving(true);
    setMsg(null);
    try {
      resource.setData(
        await apiFetch<ServerRemoteLists>(path, { method: 'PUT', json: { [key]: next } }),
      );
    } catch (e) {
      setMsg(describeLoadError(e));
    } finally {
      setSaving(false);
      setConfirmBans(false);
    }
  }

  return (
    // biome-ignore lint/correctness/useUniqueElementIds: fixed anchor target for deep links; rendered once per page
    <section id="remote-lists" aria-label="Списки админов и банов с панели" className="space-y-3">
      <Card padding="none">
        <CardHeader title="Списки админов и банов с панели" />
        <CardBody>
          <HowItWorks summary="Может ли сервер сам скачивать списки админов и банов с панели. По умолчанию выключено.">
            <p>
              {withCode(
                'Игровой сервер может сам скачивать списки админов и банов с панели (RemoteAdminListHosts.cfg и RemoteBanListHosts.cfg). Переключатели ниже по умолчанию выключены: панель продолжает писать Admins.cfg и банить командой AdminBan. Каждый действует только пока сервер скачивает список по токену, привязанному к нему.',
              )}
            </p>
          </HowItWorks>
        </CardBody>
        {me !== null && !canEdit ? (
          <EmptyState
            title="Нет доступа"
            description="Настройки списков доступны пользователям с разрешением config:edit."
          />
        ) : (
          <div className="pb-2">
            {msg ? (
              <div className="px-4 pb-3">
                <InlineBanner
                  tone="crit"
                  title="Не удалось выполнить запрос"
                  description={msg}
                  onDismiss={() => setMsg(null)}
                  dismissLabel="Скрыть сообщение"
                />
              </div>
            ) : null}
            {resource.errorMessage ? (
              <div className="px-4 pb-3">
                <RequestErrorBanner
                  message={resource.errorMessage}
                  onRetry={() => void resource.refresh()}
                />
              </div>
            ) : null}
            {me === null || resource.loading ? (
              <div className="px-4 pb-3">
                <SkeletonTable rows={2} cols={2} label="Загрузка настроек списков" />
              </div>
            ) : state ? (
              <>
                <SwitchRow
                  switchLabel="Не писать Admins.cfg (сервер сам скачивает список админов)"
                  description="Config-sync перестаёт записывать в Admins.cfg управляемый блок панели; игра берёт те же записи из списка и перечитывает его примерно раз в 5 минут. Игра объединяет локальный файл со списком, поэтому при первой синхронизации после включения панель один раз очищает управляемый блок (записывает его пустым), иначе разжалованный админ сохранил бы права. Пока сервер скачивает список, принудительная синхронизация Admins.cfg отключена (ответ 409). Включение требует разрешения «Назначать роли»."
                  enabled={state.admins_via_remote_list}
                  pull={state.admins}
                  fallback="пишет блок в Admins.cfg"
                  disabled={saving}
                  onChange={(next) => void apply('admins_via_remote_list', next)}
                />
                <SwitchRow
                  switchLabel="Баны через список панели вместо AdminBan"
                  description="Бан записывается в панели, игрок кикается сразу, а в игру бан попадает через опубликованный список при следующем старте матча. Игрок, которого нет на сервере, банится только записью в списке: она действует со старта матча и при входе. Снятие бана убирает запись из списка, файл Bans.cfg не трогается. Включение требует разрешения на перманентные баны."
                  risk="Риск: если при старте матча список не скачался (панель или ссылка недоступны), игра загрузит 0 банов и снимет все баны, которые живут только в списке. Панель кикает забаненных игроков при входе как страховку, но это не гарантия. Включайте, только когда сервер уже скачивает список (привяжите к нему токен банов)."
                  enabled={state.bans_via_remote_list}
                  pull={state.bans}
                  fallback="использует AdminBan и пишет Bans.cfg"
                  disabled={saving}
                  onChange={(next) => {
                    if (next) setConfirmBans(true);
                    else void apply('bans_via_remote_list', false);
                  }}
                />
              </>
            ) : null}
          </div>
        )}
      </Card>
      <AlertDialog
        open={confirmBans}
        onClose={() => {
          if (!saving) setConfirmBans(false);
        }}
        title="Включить баны через список панели"
        body="Если при старте матча сервер не сможет скачать список (панель или ссылка недоступны), игра загрузит 0 банов, и все баны, которые живут только в списке, перестанут действовать до следующего старта матча с удачной загрузкой. Панель кикает забаненных игроков при входе как страховку, но это не гарантия. Переключатель действует, только пока сервер виден скачивающим список."
        confirmLabel="Включить"
        busy={saving}
        onConfirm={() => void apply('bans_via_remote_list', true)}
      />
    </section>
  );
}
