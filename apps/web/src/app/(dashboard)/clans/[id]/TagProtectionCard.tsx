'use client';

import { useCallback, useEffect, useState } from 'react';
import { Badge, Card, CardBody, CardHeader, InlineBanner, Switch } from '@/components/ui';
import { apiResult } from '@/lib/api';
import { describeLoadError } from '@/lib/load-error';
import { clanErrorReason } from '../helpers';

interface TagProtectionCardProps {
  clanId: string;
  initialProtected: boolean;
  /**
   * Whether the viewer holds `can_manage_clans`, the only permission the PATCH route accepts.
   * Defaults to `true` (optimistic toggle); a 401/403 still falls back to the read-only badge.
   */
  canToggle?: boolean;
}

interface ClanSettingsResponse {
  is_tag_protected: boolean;
}

/**
 * Clan-tag-protection toggle on the clan detail page. Rendered optimistically for every viewer;
 * the PATCH route (`/api/v1/clans/:id/settings`) decides who may flip it (`can_manage_clans`, or
 * the clan's leader/deputy). A 401/403 hides the control for the rest of the session and falls
 * back to a read-only badge.
 *
 * Состояние переключателя всегда продублировано словом: тумблер — цвет и геометрия, они не
 * могут быть единственным носителем смысла.
 */
export default function TagProtectionCard({
  clanId,
  initialProtected,
  canToggle: canToggleProp = true,
}: TagProtectionCardProps) {
  const [isProtected, setIsProtected] = useState(initialProtected);
  const [canToggle, setCanToggle] = useState(canToggleProp);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setIsProtected(initialProtected);
  }, [initialProtected]);

  useEffect(() => {
    setCanToggle(canToggleProp);
  }, [canToggleProp]);

  const toggle = useCallback(async () => {
    setSaving(true);
    setError(null);
    try {
      const result = await apiResult<ClanSettingsResponse>(
        `/api/v1/clans/${encodeURIComponent(clanId)}/settings`,
        { method: 'PATCH', json: { is_tag_protected: !isProtected } },
      );
      if (!result.ok) {
        if (result.error.status === 401 || result.error.status === 403) {
          setCanToggle(false);
          return;
        }
        setError(`Не удалось изменить настройку: ${clanErrorReason(result.error.codeOrStatus())}`);
        return;
      }
      setIsProtected(result.data.is_tag_protected);
    } catch (e) {
      setError(describeLoadError(e));
    } finally {
      setSaving(false);
    }
  }, [clanId, isProtected]);

  const stateLabel = isProtected ? 'Защита включена' : 'Защита выключена';

  return (
    <Card padding="none">
      <CardHeader
        title="Защита тега"
        description="Игроков без места в ростере, носящих тег этого клана, автоматика предупреждает и, если ник не сменён за грейс-период, кикает. Настройки грейс-периода и глобальный выключатель — на странице «Защита клан-тегов»."
        actions={
          canToggle ? (
            <span className="flex items-center gap-2">
              <span className="text-xs text-ink-2">{stateLabel}</span>
              <Switch
                checked={isProtected}
                onChange={() => void toggle()}
                disabled={saving}
                label="Защита тега"
              />
            </span>
          ) : (
            <Badge tone={isProtected ? 'good' : 'neutral'}>{stateLabel}</Badge>
          )
        }
      />
      {error ? (
        <CardBody>
          <InlineBanner tone="crit" title="Настройка не изменена" description={error} />
        </CardBody>
      ) : null}
    </Card>
  );
}
