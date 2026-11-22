import {
  SERVER_MEMORY_MB_MAX,
  SERVER_MEMORY_MB_MIN,
  SERVER_PIDS_LIMIT_MAX,
  SERVER_PIDS_LIMIT_MIN,
  type ServerSettingsView,
  serverSettingsView,
} from '@squad/shared-types';
import { useState } from 'react';
import { SettingRow, SettingsCard } from '@/components/templates';
import { Button, InlineBanner, TextInput } from '@/components/ui';
import { parseWholeNumber } from '../../form-numbers';
import { describeSettingsError, fetchValidated } from './helpers';
import { useUnsavedSection } from './unsaved-registry';
import { useSavedFlag } from './useSavedFlag';

type LimitKey = 'memory_max_mb' | 'memory_high_mb' | 'pids_limit';

/** Подпись, единица и допустимый диапазон лимитов (те же границы, что в схеме API). */
const LIMIT_SPECS: Record<
  LimitKey,
  { label: string; description: string; min: number; max: number }
> = {
  memory_max_mb: {
    label: 'Лимит памяти',
    description: 'МБ. Жёсткий предел: при превышении процесс сервера завершается',
    min: SERVER_MEMORY_MB_MIN,
    max: SERVER_MEMORY_MB_MAX,
  },
  memory_high_mb: {
    label: 'Мягкий лимит памяти',
    description: 'МБ. При нехватке памяти на хосте система отбирает память сверх этого значения',
    min: SERVER_MEMORY_MB_MIN,
    max: SERVER_MEMORY_MB_MAX,
  },
  pids_limit: {
    label: 'Лимит процессов',
    description: 'Процессов и потоков в контейнере',
    min: SERVER_PIDS_LIMIT_MIN,
    max: SERVER_PIDS_LIMIT_MAX,
  },
};

const LIMIT_KEYS = Object.keys(LIMIT_SPECS) as LimitKey[];

interface ResourcesSectionProps {
  serverId: string;
  /** Текущие лимиты сервера; `null` — без ограничения. */
  limits: Pick<ServerSettingsView, LimitKey>;
  /** Вызывается с ответом API после успешного сохранения, чтобы страница обновила свои данные. */
  onSaved: (updated: ServerSettingsView) => void;
}

/**
 * Лимиты ресурсов игрового контейнера: память и число процессов. Пустое поле
 * означает «без ограничения» и сохраняется как `null`. Лимиты попадают в
 * `docker run`, поэтому вступают в силу при следующем запуске или перезапуске
 * сервера, как порты и число игроков.
 */
export function ResourcesSection({ serverId, limits, onSaved }: ResourcesSectionProps) {
  // Raw text of the inputs: an emptied field means "no limit" and a half-typed
  // number must not become one; the text is parsed once, when saving.
  const [draft, setDraft] = useState<Partial<Record<LimitKey, string>>>({});
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [saved, flashSaved, clearSaved] = useSavedFlag();
  const inBar = useUnsavedSection('resources', {
    label: 'Ресурсы',
    dirty: Object.keys(draft).length > 0,
    busy,
    save: () => save(),
    reset: () => {
      setDraft({});
      setErr(null);
    },
  });

  const shown = (key: LimitKey) => draft[key] ?? (limits[key] === null ? '' : String(limits[key]));

  async function save() {
    const payload: Partial<Record<LimitKey, number | null>> = {};
    for (const key of LIMIT_KEYS) {
      const raw = draft[key];
      if (raw === undefined) continue;
      if (raw.trim() === '') {
        payload[key] = null;
        continue;
      }
      const { label, min, max } = LIMIT_SPECS[key];
      const parsed = parseWholeNumber(raw, label, min, max);
      if (!parsed.ok) {
        setErr(parsed.message);
        return;
      }
      payload[key] = parsed.value;
    }
    const soft =
      payload.memory_high_mb !== undefined ? payload.memory_high_mb : limits.memory_high_mb;
    const hard = payload.memory_max_mb !== undefined ? payload.memory_max_mb : limits.memory_max_mb;
    if (soft !== null && hard !== null && soft > hard) {
      setErr('Мягкий лимит памяти не может быть больше жёсткого.');
      return;
    }
    setBusy(true);
    setErr(null);
    try {
      onSaved(
        await fetchValidated(
          `/api/v1/servers/${serverId}/settings`,
          serverSettingsView,
          'лимиты ресурсов',
          { method: 'PUT', json: payload },
        ),
      );
      setDraft({});
      flashSaved();
    } catch (e) {
      setErr(describeSettingsError(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-3">
      {err ? <InlineBanner tone="crit" title={err} /> : null}
      {saved ? <InlineBanner tone="good" title="Сохранено" /> : null}
      <SettingsCard
        title="Ресурсы"
        description="Пустое поле — без ограничения. Лимиты применяются при следующем запуске или перезапуске сервера. Если сервер превысит лимит памяти, система завершит его процесс, а Docker перезапустит контейнер."
      >
        {LIMIT_KEYS.map((key) => {
          const { label, description, min, max } = LIMIT_SPECS[key];
          return (
            <SettingRow key={key} label={label} description={description}>
              <div className="w-40">
                <TextInput
                  type="number"
                  aria-label={label}
                  placeholder="Без ограничения"
                  value={shown(key)}
                  onChange={(e) => {
                    setDraft((prev) => ({ ...prev, [key]: e.target.value }));
                    clearSaved();
                  }}
                  min={min}
                  max={max}
                />
              </div>
            </SettingRow>
          );
        })}
      </SettingsCard>
      {inBar ? null : (
        <div className="flex justify-end">
          <Button
            variant="primary"
            disabled={Object.keys(draft).length === 0}
            loading={busy}
            onClick={save}
          >
            Сохранить лимиты
          </Button>
        </div>
      )}
    </div>
  );
}
