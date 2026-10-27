'use client';

import {
  type ExternalConnectionResponse,
  type SeedingSettingsResponse,
  type ServerLicenseState,
  type ServerSettingsView,
  serverDetailResponse,
  serverSettingsView,
  sidecarIntegrationResponse,
} from '@squad/shared-types';
import { use, useCallback, useEffect, useRef, useState } from 'react';
import { TagInput } from '@/components/TagInput';
import {
  Badge,
  type BadgeTone,
  Button,
  FieldRow,
  GroupedList,
  GroupedRow,
  InlineBanner,
  PageContainer,
  Skeleton,
  Switch,
  Textarea,
  TextInput,
} from '@/components/ui';
import { apiSend, describeHttpError } from '@/lib/api';
import { useMe } from '@/lib/me-context';
import { parseWholeNumber } from '../../form-numbers';
import { ConfigSnapshotSection } from './ConfigSnapshotSection';
import { ConnectionSection } from './ConnectionSection';
import { EffectiveAdminsSection } from './EffectiveAdminsSection';
import { EffectiveBansSection } from './EffectiveBansSection';
import {
  describeSettingsError,
  fetchValidated,
  type SidecarIntegration,
  sidecarEngineLabel,
  sidecarModeLabel,
  sidecarStatusPill,
} from './helpers';
import { LicenseSection } from './LicenseSection';
import { LogSourceSection } from './LogSourceSection';
import { RconPauseSection } from './RconPauseSection';
import { RemoteListsSection } from './RemoteListsSection';
import { ResourcesSection } from './ResourcesSection';
import { SeedingSection } from './SeedingSection';
import { ServerControls } from './ServerControls';
import { useSavedFlag } from './useSavedFlag';

type Settings = ServerSettingsView;

const RULES_TEXT_MAX = 300;

/** Тон пилюли состояния сайдкара; слово в самой пилюле несёт тот же смысл (§5). */
const SIDECAR_PILL_TONE: Record<'green' | 'amber' | 'neutral', BadgeTone> = {
  green: 'good',
  amber: 'warn',
  neutral: 'neutral',
};

type NumberKey =
  | 'game_port'
  | 'query_port'
  | 'beacon_port'
  | 'rcon_port'
  | 'max_players'
  | 'tickrate';

/** Подпись и допустимый диапазон числовых настроек (те же границы, что в схеме API). */
const NUMBER_SPECS: Record<NumberKey, readonly [label: string, min: number, max: number]> = {
  game_port: ['Игровой порт', 1024, 65_535],
  query_port: ['Порт запросов', 1024, 65_535],
  beacon_port: ['Порт маяка', 1024, 65_535],
  rcon_port: ['Порт RCON', 1024, 65_535],
  max_players: ['Максимум игроков', 1, 100],
  tickrate: ['Тикрейт', 10, 60],
};

/** Сетевые порты сервера: ключ настройки и подпись строки. */
const PORT_FIELDS = [
  ['game_port', 'Игровой порт'],
  ['query_port', 'Порт запросов'],
  ['beacon_port', 'Порт маяка'],
  ['rcon_port', 'Порт RCON'],
] as const;

interface ServerInfo {
  status: string;
  display_name: string;
  tags: string[];
  /** `external` — размещён вне панели; управляется только по RCON. */
  runtime: string;
  connection: { rcon_host: string | null; rcon_port: number | null } | null;
}

export default function SettingsPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [serverInfo, setServerInfo] = useState<ServerInfo | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [saved, flashSaved, clearSaved] = useSavedFlag();
  // Read-only only when the permission list is known and lacks the right: an unreadable `/me`
  // leaves the fields editable and the API decides.
  const { me } = useMe();
  const readOnly =
    Array.isArray(me?.permissions) && !me.permissions.includes('server:edit_settings');

  const [draft, setDraft] = useState<Partial<Settings>>({});
  // Raw text of the number inputs: `Number('')` is 0, so an emptied field would
  // be saved as port 0. The text is parsed and range-checked when saving.
  const [numberDraft, setNumberDraft] = useState<Partial<Record<NumberKey, string>>>({});
  const [tags, setTags] = useState<string[]>([]);
  // Tag saves can overlap and finish out of order. `confirmedTags` is what the
  // server last accepted; a failed save rolls back to it (and only when it is
  // the newest request), never to a snapshot taken when it started.
  const confirmedTagsRef = useRef<{ tags: string[]; seq: number }>({ tags: [], seq: 0 });
  const tagSaveSeq = useRef(0);
  const [license, setLicense] = useState<ServerLicenseState | null>(null);
  const [container, setContainer] = useState<{
    running: boolean;
    started_at: string | null;
  } | null>(null);
  const [sidecar, setSidecar] = useState<SidecarIntegration | null>(null);

  // `resetDraft` is false for a reload after an unrelated save (license attach/detach): it must not discard other fields' unsaved edits.
  const load = useCallback(
    async (resetDraft = true) => {
      try {
        const data = await fetchValidated(`/api/v1/servers/${id}`, serverDetailResponse, 'сервер');
        if (!data.settings) throw new Error('У сервера нет сохранённых настроек');
        setServerInfo({
          status: data.server.status,
          display_name: data.server.display_name,
          tags: data.server.tags ?? [],
          runtime: data.server.runtime ?? 'container',
          connection: data.connection ?? null,
        });
        setTags(data.server.tags ?? []);
        confirmedTagsRef.current = { tags: data.server.tags ?? [], seq: tagSaveSeq.current };
        setLicense(data.server.license ?? null);
        setContainer(
          data.container
            ? { running: !!data.container.running, started_at: data.container.started_at ?? null }
            : null,
        );
        setSettings(data.settings);
        setErr(null);
        if (resetDraft) {
          setDraft({});
          setNumberDraft({});
        }
      } catch (e) {
        setErr(describeHttpError(e));
      }
    },
    [id],
  );

  useEffect(() => {
    void load();
  }, [load]);

  // Read-only sidecar status, gated on `server:view`; self-hides on 403. Switching mode stays on POST .../rnsquadjs (`server:stop`).
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const data = await fetchValidated(
          `/api/v1/servers/${id}/rnsquadjs`,
          sidecarIntegrationResponse,
          'сайдкар',
        );
        if (!cancelled) setSidecar(data);
      } catch {
        // best-effort: the section simply stays hidden
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [id]);

  // Mirrors the API's PORT_CHANGEABLE_STATUSES (apps/api/src/routes/server-settings.ts) —
  // 'failed' also allows port edits there, so the UI must not disable them for it.
  const isRunning =
    serverInfo && !['stopped', 'ready', 'pending', 'failed'].includes(serverInfo.status);

  function setField<K extends keyof Settings>(key: K, value: Settings[K]) {
    setDraft((prev) => ({ ...prev, [key]: value }));
    clearSaved();
  }

  function setNumberField(key: NumberKey, raw: string) {
    setNumberDraft((prev) => ({ ...prev, [key]: raw }));
    clearSaved();
  }

  async function saveSettings() {
    const numbers: Partial<Record<NumberKey, number>> = {};
    for (const key of Object.keys(numberDraft) as NumberKey[]) {
      const [label, min, max] = NUMBER_SPECS[key];
      const parsed = parseWholeNumber(numberDraft[key] ?? '', label, min, max);
      if (!parsed.ok) {
        setErr(parsed.message);
        return;
      }
      numbers[key] = parsed.value;
    }
    setBusy(true);
    setErr(null);
    try {
      setSettings(
        await fetchValidated(`/api/v1/servers/${id}/settings`, serverSettingsView, 'настройки', {
          method: 'PUT',
          json: { ...draft, ...numbers },
        }),
      );
      setDraft({});
      setNumberDraft({});
      flashSaved();
    } catch (e) {
      setErr(describeSettingsError(e));
    } finally {
      setBusy(false);
    }
  }

  function applyConnection(updated: ExternalConnectionResponse) {
    setServerInfo((prev) =>
      prev
        ? { ...prev, connection: { rcon_host: updated.rcon_host, rcon_port: updated.rcon_port } }
        : prev,
    );
    setSettings((prev) =>
      prev
        ? {
            ...prev,
            rcon_port: updated.rcon_port ?? prev.rcon_port,
            query_port: updated.query_port ?? prev.query_port,
            game_port: updated.game_port ?? prev.game_port,
          }
        : prev,
    );
  }

  function applySeeding(updated: SeedingSettingsResponse) {
    setSettings((prev) => (prev ? { ...prev, ...updated } : prev));
  }

  function applyResources(updated: Settings) {
    setSettings((prev) =>
      prev
        ? {
            ...prev,
            memory_max_mb: updated.memory_max_mb,
            memory_high_mb: updated.memory_high_mb,
            pids_limit: updated.pids_limit,
          }
        : prev,
    );
  }

  if (!settings) {
    return (
      <PageContainer width="reading">
        {err ? (
          <InlineBanner
            tone="crit"
            title="Не удалось загрузить настройки сервера"
            description={err}
            action={
              <Button size="sm" onClick={() => void load()}>
                Повторить
              </Button>
            }
          />
        ) : (
          <Skeleton variant="card" count={4} label="Настройки сервера загружаются" />
        )}
      </PageContainer>
    );
  }

  const val = <K extends keyof Settings>(key: K) =>
    draft[key] !== undefined ? draft[key] : settings[key];

  const numberValue = (key: NumberKey) => numberDraft[key] ?? String(settings[key]);
  const dirty = Object.keys(draft).length > 0 || Object.keys(numberDraft).length > 0;
  const external = serverInfo?.runtime === 'external';

  return (
    <PageContainer width="reading">
      {err ? <InlineBanner tone="crit" title={err} /> : null}
      {saved ? <InlineBanner tone="good" title="Сохранено" /> : null}
      {readOnly ? (
        <InlineBanner
          tone="info"
          title="Настройки доступны только для чтения. Не хватает права server:edit_settings."
        />
      ) : null}

      <ServerControls serverId={id} />

      <GroupedList title="Теги" footnote="Теги помогают фильтровать серверы в списке.">
        <div className="px-4 py-3">
          {readOnly ? (
            <div className="flex flex-wrap gap-1">
              {tags.length === 0 ? <span className="text-[13px] text-ink-3">Тегов нет</span> : null}
              {tags.map((tag) => (
                <Badge key={tag}>{tag}</Badge>
              ))}
            </div>
          ) : (
            <TagInput
              tags={tags}
              onChange={async (newTags) => {
                const seq = ++tagSaveSeq.current;
                setTags(newTags);
                try {
                  await apiSend(`/api/v1/servers/${id}`, {
                    method: 'PATCH',
                    json: { tags: newTags },
                  });
                  if (seq > confirmedTagsRef.current.seq) {
                    confirmedTagsRef.current = { tags: newTags, seq };
                  }
                } catch (e) {
                  // A newer edit is already on screen and in flight, and carries
                  // the full tag list: its outcome decides what stays.
                  if (seq === tagSaveSeq.current) setTags(confirmedTagsRef.current.tags);
                  setErr(`Не удалось сохранить теги: ${describeSettingsError(e)}`);
                }
              }}
            />
          )}
        </div>
      </GroupedList>

      {external ? (
        <>
          <ConnectionSection
            serverId={id}
            rconHost={serverInfo?.connection?.rcon_host ?? null}
            rconPort={settings.rcon_port}
            queryPort={settings.query_port}
            gamePort={settings.game_port}
            onSaved={applyConnection}
          />
          <LogSourceSection serverId={id} />
          <ConfigSnapshotSection serverId={id} />
        </>
      ) : (
        <GroupedList
          title="Сеть"
          footnote={
            isRunning
              ? 'Порты меняются только на остановленном сервере — остановите его, чтобы поля стали доступны.'
              : 'Порты применяются при следующем запуске сервера.'
          }
        >
          {PORT_FIELDS.map(([key, label]) => (
            <GroupedRow
              key={key}
              label={label}
              control={
                <div className="w-28">
                  <TextInput
                    type="number"
                    aria-label={label}
                    value={numberValue(key)}
                    onChange={(e) => setNumberField(key, e.target.value)}
                    disabled={!!isRunning || readOnly}
                    min={1024}
                    max={65535}
                  />
                </div>
              }
            />
          ))}
        </GroupedList>
      )}

      <GroupedList title="Игра">
        <GroupedRow
          label="Максимум игроков"
          control={
            <div className="w-28">
              <TextInput
                type="number"
                aria-label="Максимум игроков"
                value={numberValue('max_players')}
                onChange={(e) => setNumberField('max_players', e.target.value)}
                disabled={readOnly}
                min={1}
                max={100}
              />
            </div>
          }
        />
        <GroupedRow
          label="Тикрейт"
          control={
            <div className="w-28">
              <TextInput
                type="number"
                aria-label="Тикрейт"
                value={numberValue('tickrate')}
                onChange={(e) => setNumberField('tickrate', e.target.value)}
                disabled={readOnly}
                min={10}
                max={60}
              />
            </div>
          }
        />
      </GroupedList>

      {external ? null : (
        <ResourcesSection serverId={id} limits={settings} onSaved={applyResources} />
      )}

      <GroupedList
        title="Чат-команды"
        footnote="Игровые команды !stats, !rules, !report выполняются через RCON. Отключите, если сайдкар SquadJS обрабатывает чат-команды сам."
      >
        <GroupedRow
          label="Включить игровые чат-команды"
          description="Панель отвечает на команды игроков в игровом чате"
          control={
            <Switch
              checked={val('chat_commands_enabled')}
              onChange={(next) => setField('chat_commands_enabled', next)}
              disabled={readOnly}
              label="Включить игровые чат-команды"
            />
          }
        />
        <div className="px-4 py-3">
          <FieldRow label="Текст для !rules" hint={`Не длиннее ${RULES_TEXT_MAX} символов.`}>
            <Textarea
              value={val('rules_text') ?? ''}
              onChange={(e) =>
                setField('rules_text', e.target.value === '' ? null : e.target.value)
              }
              disabled={readOnly}
              maxLength={RULES_TEXT_MAX}
              rows={3}
              placeholder="Правила не заданы"
            />
          </FieldRow>
        </div>
      </GroupedList>

      {sidecar ? (
        <GroupedList
          title="Интеграция SquadJS"
          footnote="Переключение режима выполняется отдельным правом server:stop; эта секция только показывает состояние."
        >
          <GroupedRow
            label="Движок сайдкара"
            control={<Badge>{sidecarEngineLabel(sidecar.mode)}</Badge>}
          />
          <GroupedRow
            label="Источник событий"
            description={sidecarModeLabel(sidecar.mode).hint}
            control={<Badge>{sidecarModeLabel(sidecar.mode).title}</Badge>}
          />
          <GroupedRow
            label="Связь сайдкара"
            control={
              <Badge tone={SIDECAR_PILL_TONE[sidecarStatusPill(sidecar.status).tone]}>
                {sidecarStatusPill(sidecar.status).text}
              </Badge>
            }
          />
          <GroupedRow
            label="Переключён на сайдкар"
            control={<span className="text-[13px] text-ink">{sidecar.cutover ? 'Да' : 'Нет'}</span>}
          />
          <GroupedRow
            label="Последнее изменение связи"
            control={
              <span className="text-[13px] tabular-nums text-ink">
                {sidecar.status
                  ? new Date(sidecar.status.last_change).toLocaleString('ru-RU')
                  : '—'}
              </span>
            }
          />
        </GroupedList>
      ) : null}

      {external ? null : (
        <GroupedList
          title="Архив логов"
          footnote="Перед удалением по 10-дневному retention ротированный SquadGame*.log копируется в restic-бэкап (хранение 7д/4н/6м). По умолчанию отключено."
        >
          <GroupedRow
            label="Архивировать в backup перед удалением"
            control={
              <Switch
                checked={val('archive_logs_to_backup')}
                onChange={(next) => setField('archive_logs_to_backup', next)}
                disabled={readOnly}
                label="Архивировать в backup перед удалением"
              />
            }
          />
        </GroupedList>
      )}

      <RemoteListsSection serverId={id} />
      <EffectiveBansSection serverId={id} />
      <EffectiveAdminsSection serverId={id} />

      <SeedingSection
        serverId={id}
        seedLiveAt={settings.seed_live_at}
        seedHysteresis={settings.seed_hysteresis}
        onSaved={applySeeding}
      />

      <RconPauseSection serverId={id} />

      {external ? null : (
        <LicenseSection
          serverId={id}
          license={license}
          container={container}
          onChanged={() => load(false)}
        />
      )}

      <div className="flex justify-end">
        <Button
          variant="primary"
          disabled={!dirty || readOnly}
          loading={busy}
          onClick={saveSettings}
        >
          Сохранить
        </Button>
      </div>
    </PageContainer>
  );
}
