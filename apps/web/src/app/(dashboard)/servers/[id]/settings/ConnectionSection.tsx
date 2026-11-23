import { type ExternalConnectionResponse, externalConnectionResponse } from '@squad/shared-types';
import { useState } from 'react';
import { SettingRow, SettingsCard } from '@/components/templates';
import { Button, InlineBanner, TextInput } from '@/components/ui';
import { parseWholeNumber } from '../../form-numbers';
import { describeSettingsError, fetchValidated } from './helpers';
import { Code, withCode } from './sections';
import { useUnsavedSection } from './unsaved-registry';
import { useSavedFlag } from './useSavedFlag';

/** Черновик правок RCON-подключения внешнего сервера; пустой пароль = не менять. */
interface ConnectionDraft {
  rcon_host?: string;
  rcon_password?: string;
}

type PortKey = 'rcon_port' | 'query_port' | 'game_port';

const PORT_LABELS: Record<PortKey, string> = {
  rcon_port: 'Порт RCON',
  query_port: 'Порт запросов',
  game_port: 'Игровой порт',
};

interface ConnectionSectionProps {
  serverId: string;
  rconHost: string | null;
  rconPort: number;
  queryPort: number;
  gamePort: number;
  onSaved: (updated: ExternalConnectionResponse) => void;
}

export function ConnectionSection({
  serverId,
  rconHost,
  rconPort,
  queryPort,
  gamePort,
  onSaved,
}: ConnectionSectionProps) {
  const [connectionDraft, setConnectionDraft] = useState<ConnectionDraft>({});
  // Raw text of the port inputs: an emptied field must be reported, not sent as 0.
  const [portDraft, setPortDraft] = useState<Partial<Record<PortKey, string>>>({});
  const [connectionBusy, setConnectionBusy] = useState(false);
  const [connectionErr, setConnectionErr] = useState<string | null>(null);
  const [connectionSaved, flashConnectionSaved, clearConnectionSaved] = useSavedFlag();
  const connectionDirty =
    Object.keys(connectionDraft).length > 0 || Object.keys(portDraft).length > 0;
  const inBar = useUnsavedSection('connection', {
    label: 'Подключение',
    dirty: connectionDirty,
    busy: connectionBusy,
    save: saveConnection,
    reset: () => {
      setConnectionDraft({});
      setPortDraft({});
      setConnectionErr(null);
    },
  });

  function setPort(key: PortKey, raw: string) {
    setPortDraft((prev) => ({ ...prev, [key]: raw }));
    clearConnectionSaved();
  }

  async function saveConnection() {
    const ports: Partial<Record<PortKey, number>> = {};
    for (const key of Object.keys(portDraft) as PortKey[]) {
      const parsed = parseWholeNumber(portDraft[key] ?? '', PORT_LABELS[key], 1, 65_535);
      if (!parsed.ok) {
        setConnectionErr(parsed.message);
        return;
      }
      ports[key] = parsed.value;
    }
    setConnectionBusy(true);
    setConnectionErr(null);
    try {
      onSaved(
        await fetchValidated(
          `/api/v1/servers/${serverId}/external-connection`,
          externalConnectionResponse,
          'подключение',
          { method: 'PUT', json: { ...connectionDraft, ...ports } },
        ),
      );
      setConnectionDraft({});
      setPortDraft({});
      flashConnectionSaved();
    } catch (e) {
      setConnectionErr(describeSettingsError(e));
    } finally {
      setConnectionBusy(false);
    }
  }

  return (
    <div className="space-y-3">
      {connectionErr ? <InlineBanner tone="crit" title={connectionErr} /> : null}
      {connectionSaved ? <InlineBanner tone="good" title="Подключение сохранено" /> : null}
      <SettingsCard
        title="RCON-подключение"
        description={withCode(
          'Внешний сервер: панель не управляет его процессом, а подключается по этим параметрам. Панель переподключится к RCON в течение 15 секунд после сохранения.',
        )}
      >
        <SettingRow label="Адрес RCON" description="Имя хоста или IP">
          <div className="w-56">
            <TextInput
              aria-label="Адрес RCON"
              value={connectionDraft.rcon_host ?? rconHost ?? ''}
              onChange={(e) => {
                setConnectionDraft((prev) => ({ ...prev, rcon_host: e.target.value.trim() }));
                clearConnectionSaved();
              }}
              autoComplete="off"
            />
          </div>
        </SettingRow>
        <SettingRow label="Порт RCON" description="TCP">
          <div className="w-28">
            <TextInput
              type="number"
              aria-label="Порт RCON"
              value={portDraft.rcon_port ?? String(rconPort)}
              onChange={(e) => setPort('rcon_port', e.target.value)}
              min={1}
              max={65535}
            />
          </div>
        </SettingRow>
        <SettingRow label="Пароль RCON" description="Пустое поле — оставить сохранённый">
          <div className="w-56">
            <TextInput
              type="password"
              aria-label="Пароль RCON"
              value={connectionDraft.rcon_password ?? ''}
              onChange={(e) => {
                const next = e.target.value;
                setConnectionDraft((prev) => {
                  const { rcon_password: _drop, ...rest } = prev;
                  return next === '' ? rest : { ...rest, rcon_password: next };
                });
                clearConnectionSaved();
              }}
              autoComplete="new-password"
              placeholder="••••••••  (сохранён)"
            />
          </div>
        </SettingRow>
        <SettingRow
          label="Порт запросов"
          description={
            <>
              UDP: по нему Steam узнаёт имя, карту и онлайн сервера (протокол <Code>A2S</Code>)
            </>
          }
        >
          <div className="w-28">
            <TextInput
              type="number"
              aria-label="Порт запросов"
              value={portDraft.query_port ?? String(queryPort)}
              onChange={(e) => setPort('query_port', e.target.value)}
              min={1}
              max={65535}
            />
          </div>
        </SettingRow>
        <SettingRow label="Игровой порт" description="UDP">
          <div className="w-28">
            <TextInput
              type="number"
              aria-label="Игровой порт"
              value={portDraft.game_port ?? String(gamePort)}
              onChange={(e) => setPort('game_port', e.target.value)}
              min={1}
              max={65535}
            />
          </div>
        </SettingRow>
      </SettingsCard>
      {inBar ? null : (
        <div className="flex justify-end">
          <Button
            variant="primary"
            disabled={!connectionDirty}
            loading={connectionBusy}
            onClick={saveConnection}
          >
            Сохранить подключение
          </Button>
        </div>
      )}
    </div>
  );
}
