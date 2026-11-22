import { type SeedingSettingsResponse, seedingSettingsResponse } from '@squad/shared-types';
import { useState } from 'react';
import { SettingRow, SettingsCard } from '@/components/templates';
import { Button, InlineBanner, TextInput } from '@/components/ui';
import { hasPermission, useMe } from '@/lib/me-context';
import { parseWholeNumber } from '../../form-numbers';
import { describeSettingsError, fetchValidated } from './helpers';
import { useUnsavedSection } from './unsaved-registry';
import { useSavedFlag } from './useSavedFlag';

interface SeedingSectionProps {
  serverId: string;
  seedLiveAt: number;
  seedHysteresis: number;
  /** Вызывается с ответом API после успешного сохранения, чтобы страница обновила свои данные. */
  onSaved: (updated: SeedingSettingsResponse) => void;
}

/** Пороги сидинга. Привязаны к праву `manageserver` и панельному `server:seeding_settings` (а не к `server:edit_settings`) и скрыты без них, как композитор чата. */
export function SeedingSection({
  serverId,
  seedLiveAt,
  seedHysteresis,
  onSaved,
}: SeedingSectionProps) {
  const { me } = useMe();
  const canManageServer =
    (me?.squad_permissions?.includes('manageserver') ?? false) &&
    hasPermission(me, 'server:seeding_settings');
  // Raw text of the inputs: an emptied field must be reported, not sent as 0.
  const [seedingDraft, setSeedingDraft] = useState<{
    seed_live_at?: string;
    seed_hysteresis?: string;
  }>({});
  const [seedingBusy, setSeedingBusy] = useState(false);
  const [seedingErr, setSeedingErr] = useState<string | null>(null);
  const [seedingSaved, flashSeedingSaved, clearSeedingSaved] = useSavedFlag();
  const inBar = useUnsavedSection('seeding', {
    label: 'Пороги сидинга',
    dirty: Object.keys(seedingDraft).length > 0,
    busy: seedingBusy,
    save: () => saveSeedingSettings(),
    reset: () => {
      setSeedingDraft({});
      setSeedingErr(null);
    },
  });

  async function saveSeedingSettings() {
    const payload: { seed_live_at?: number; seed_hysteresis?: number } = {};
    if (seedingDraft.seed_live_at !== undefined) {
      const parsed = parseWholeNumber(seedingDraft.seed_live_at, 'Порог live', 1, 200);
      if (!parsed.ok) {
        setSeedingErr(parsed.message);
        return;
      }
      payload.seed_live_at = parsed.value;
    }
    if (seedingDraft.seed_hysteresis !== undefined) {
      const parsed = parseWholeNumber(seedingDraft.seed_hysteresis, 'Гистерезис', 0, 50);
      if (!parsed.ok) {
        setSeedingErr(parsed.message);
        return;
      }
      payload.seed_hysteresis = parsed.value;
    }
    // Same rule as the API (worker-rcon drops back to seeding only below
    // live_at - hysteresis); checking here saves a round trip.
    if ((payload.seed_hysteresis ?? seedHysteresis) >= (payload.seed_live_at ?? seedLiveAt)) {
      setSeedingErr('Гистерезис должен быть меньше порога live.');
      return;
    }
    setSeedingBusy(true);
    setSeedingErr(null);
    try {
      onSaved(
        await fetchValidated(
          `/api/v1/servers/${serverId}/seeding-settings`,
          seedingSettingsResponse,
          'пороги сидинга',
          { method: 'PUT', json: payload },
        ),
      );
      setSeedingDraft({});
      flashSeedingSaved();
    } catch (e) {
      setSeedingErr(describeSettingsError(e));
    } finally {
      setSeedingBusy(false);
    }
  }

  if (!canManageServer) return null;

  return (
    <div className="space-y-3">
      {seedingErr ? <InlineBanner tone="crit" title={seedingErr} /> : null}
      {seedingSaved ? <InlineBanner tone="good" title="Сохранено" /> : null}
      <SettingsCard
        title="Пороги сидинга"
        description="Сервер считается «живым», когда игроков не меньше порога; гистерезис не даёт состоянию дрожать у границы."
      >
        <SettingRow label="Порог live" description="Игроков">
          <div className="w-28">
            <TextInput
              type="number"
              aria-label="Порог live (игроков)"
              value={seedingDraft.seed_live_at ?? String(seedLiveAt)}
              onChange={(e) => {
                setSeedingDraft((prev) => ({
                  ...prev,
                  seed_live_at: e.target.value,
                }));
                clearSeedingSaved();
              }}
              min={1}
              max={200}
            />
          </div>
        </SettingRow>
        <SettingRow label="Гистерезис" description="Игроков">
          <div className="w-28">
            <TextInput
              type="number"
              aria-label="Гистерезис (игроков)"
              value={seedingDraft.seed_hysteresis ?? String(seedHysteresis)}
              onChange={(e) => {
                setSeedingDraft((prev) => ({
                  ...prev,
                  seed_hysteresis: e.target.value,
                }));
                clearSeedingSaved();
              }}
              min={0}
              max={50}
            />
          </div>
        </SettingRow>
      </SettingsCard>
      {inBar ? null : (
        <div className="flex justify-end">
          <Button
            variant="primary"
            disabled={Object.keys(seedingDraft).length === 0}
            loading={seedingBusy}
            onClick={saveSeedingSettings}
          >
            Сохранить пороги
          </Button>
        </div>
      )}
    </div>
  );
}
