'use client';

import { useCallback, useEffect, useId, useState } from 'react';
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from '@/components/shadcn/input-group';
import {
  Button,
  Card,
  CardBody,
  CardFooter,
  CardHeader,
  GroupedRow,
  InlineBanner,
  Skeleton,
  Switch,
} from '@/components/ui';
import { apiResult } from '@/lib/api';
import { formatDateTimeRu } from '@/lib/format';
import { describeLoadError } from '@/lib/load-error';

type PublishScope = 'all_active' | 'permanent_only';

interface PublicationSettings {
  enabled: boolean;
  publish_scope: PublishScope;
  updated_at: string | null;
}

const SCOPE_OPTIONS: ReadonlyArray<{ value: PublishScope; label: string }> = [
  { value: 'all_active', label: 'Все активные баны' },
  { value: 'permanent_only', label: 'Только перманентные' },
];

/**
 * «Публикация банлиста» — секция на `/settings/ban-sources` для outbound-федерации: master-свитч и выбор, что публиковать
 * (все активные баны или только перманентные). Источник для другого инстанса — `GET /api/v1/public/banlist` (токен со scope `banlist:read`).
 * Скрыта для пользователей без `can_manage_ban_sources`.
 *
 * Изменения применяются по кнопке «Сохранить»: выключение публикации сразу обрывает выдачу чужому инстансу.
 */
export function PublicationSection() {
  const [settings, setSettings] = useState<PublicationSettings | null>(null);
  const [enabled, setEnabled] = useState(false);
  const [scope, setScope] = useState<PublishScope>('all_active');
  const [hidden, setHidden] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const urlId = useId();
  const [copied, setCopied] = useState(false);
  const [origin, setOrigin] = useState('');
  useEffect(() => setOrigin(window.location.origin), []);
  const banlistUrl = `${origin}/api/v1/public/banlist?format=squad_cfg`;
  async function copyBanlistUrl() {
    try {
      await navigator.clipboard.writeText(banlistUrl);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Буфер недоступен (нет HTTPS или разрешения) — адрес можно выделить в поле вручную.
    }
  }

  const refresh = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiResult<PublicationSettings>('/api/v1/settings/banlist-publication');
      if (!res.ok) {
        if (res.error.status === 401 || res.error.status === 403) {
          setHidden(true);
          return;
        }
        throw res.error;
      }
      setSettings(res.data);
      setEnabled(res.data.enabled);
      setScope(res.data.publish_scope);
    } catch (err) {
      setError(`Не удалось загрузить настройки публикации: ${describeLoadError(err)}`);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  async function save() {
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const res = await apiResult<PublicationSettings>('/api/v1/settings/banlist-publication', {
        method: 'PUT',
        json: { enabled, publish_scope: scope },
      });
      if (!res.ok) {
        if (res.error.status === 401 || res.error.status === 403) {
          setHidden(true);
          return;
        }
        throw res.error;
      }
      const fresh = res.data;
      setSettings(fresh);
      setEnabled(fresh.enabled);
      setScope(fresh.publish_scope);
      setNotice('Настройки публикации банлиста сохранены.');
    } catch (err) {
      setError(`Не удалось сохранить настройки: ${describeLoadError(err)}`);
    } finally {
      setSaving(false);
    }
  }

  if (hidden) return null;
  if (loading) {
    return (
      <Card>
        <Skeleton variant="block" count={2} label="Загрузка настроек публикации" />
      </Card>
    );
  }
  if (!settings) {
    // A failed GET that is not 401/403 must show the error and a retry, not hide the section.
    if (error) {
      return (
        <Card>
          <InlineBanner
            tone="crit"
            title="Не удалось загрузить настройки публикации"
            description={error}
            action={
              <Button size="sm" onClick={() => void refresh()}>
                Повторить
              </Button>
            }
          />
        </Card>
      );
    }
    return null;
  }

  return (
    <section className="space-y-2">
      <Card padding="none">
        <CardHeader
          title="Публикация банлиста"
          description="Отдаёт собственный список банов другому инстансу панели (CBAN-5) — федерация без центрального сервера."
        />

        {error || notice ? (
          <CardBody className="space-y-3 pb-0">
            {error ? (
              <InlineBanner tone="crit" title="Не удалось выполнить запрос" description={error} />
            ) : null}
            {notice ? <InlineBanner tone="good" title={notice} /> : null}
          </CardBody>
        ) : null}

        <div className="divide-y divide-line">
          <GroupedRow
            label="Публиковать банлист наружу"
            description="Master-свитч. Выключение мгновенно останавливает выдачу — токены со scope «banlist:read» начнут получать 404."
            control={
              <Switch
                label="Публиковать банлист наружу"
                checked={enabled}
                onChange={(next) => {
                  setEnabled(next);
                  setNotice(null);
                }}
              />
            }
          />
        </div>

        <CardBody>
          <fieldset className="space-y-2">
            <legend className="mb-1 text-2xs uppercase tracking-[0.06em] text-ink-3">
              Что публиковать
            </legend>
            {SCOPE_OPTIONS.map((option) => (
              <label
                key={option.value}
                className="flex min-h-7 cursor-pointer items-center gap-2 text-[13px] text-ink pointer-coarse:min-h-10"
              >
                <input
                  type="radio"
                  name="banlist-publish-scope"
                  value={option.value}
                  checked={scope === option.value}
                  onChange={() => {
                    setScope(option.value);
                    setNotice(null);
                  }}
                  className="size-3.5 shrink-0 accent-accent pointer-coarse:size-5"
                />
                <span>{option.label}</span>
              </label>
            ))}
          </fieldset>
        </CardBody>

        <CardFooter>
          <span className="mr-auto text-xs text-ink-3">
            Последнее изменение: {formatDateTimeRu(settings.updated_at, 'ещё не изменялось')}
          </span>
          <Button variant="primary" loading={saving} onClick={() => void save()}>
            Сохранить
          </Button>
        </CardFooter>
      </Card>

      {/* Адрес списка — полем с «Копировать» (§2.G, ревью П5 W7). Тот же эндпоинт, что и раньше
          в подсказке; хост — адрес этой панели, через который идут все запросы к API. */}
      <div className="space-y-1.5 px-1">
        <label htmlFor={urlId} className="text-xs text-ink-2">
          Адрес списка для другого инстанса
        </label>
        <InputGroup className="h-9 pointer-coarse:h-11">
          <InputGroupInput
            id={urlId}
            readOnly
            value={banlistUrl}
            className="font-mono text-xs pointer-coarse:h-10"
            onFocus={(event) => event.currentTarget.select()}
          />
          <InputGroupAddon align="inline-end">
            <InputGroupButton
              variant="ghost"
              className="h-7 px-2 text-xs pointer-coarse:h-10"
              onClick={() => void copyBanlistUrl()}
            >
              {copied ? 'Скопировано' : 'Копировать'}
            </InputGroupButton>
          </InputGroupAddon>
        </InputGroup>
        <p className="text-xs text-ink-3">
          Формат JSON — <span className="font-mono">format=json</span>. Нужен API-токен со scope{' '}
          <span className="font-mono">banlist:read</span> (Настройки → API-токены).
        </p>
      </div>
    </section>
  );
}
