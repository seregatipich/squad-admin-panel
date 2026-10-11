'use client';

import { useCallback, useEffect, useState } from 'react';
import { Card, CardBody, CardHeader, InlineBanner, Switch } from '@/components/ui';
import { apiResult } from '@/lib/api';
import { describeLoadError } from '@/lib/load-error';
import { clanErrorReason } from '../helpers';

interface PublicPageCardProps {
  clanId: string;
  initialPublic: boolean;
  /** Called after the visibility was saved so the page reloads the clan. */
  onSaved: () => void;
}

interface ClanSettingsResponse {
  is_public: boolean;
}

/**
 * Public-visibility toggle for the clan's own leader and deputies, who do not
 * see `ClanSettingsPanel` (it is limited to `can_manage_clans`). The API route
 * `PATCH /api/v1/clans/:id/settings` already accepts `is_public` from a clan's
 * leader/deputy, so this card is rendered only for them; `can_manage_clans`
 * viewers flip the same flag inside `ClanSettingsPanel`.
 *
 * Состояние переключателя продублировано словом: положение тумблера — это цвет
 * и геометрия, а по дизайн-системе (§5) ни то, ни другое не может быть
 * единственным носителем смысла.
 */
export default function PublicPageCard({ clanId, initialPublic, onSaved }: PublicPageCardProps) {
  const [isPublic, setIsPublic] = useState(initialPublic);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setIsPublic(initialPublic);
  }, [initialPublic]);

  const toggle = useCallback(async () => {
    setSaving(true);
    setError(null);
    try {
      const result = await apiResult<ClanSettingsResponse>(
        `/api/v1/clans/${encodeURIComponent(clanId)}/settings`,
        { method: 'PATCH', json: { is_public: !isPublic } },
      );
      if (!result.ok) {
        setError(`Не удалось изменить видимость: ${clanErrorReason(result.error.codeOrStatus())}`);
        return;
      }
      setIsPublic(result.data.is_public);
      onSaved();
    } catch (e) {
      setError(describeLoadError(e));
    } finally {
      setSaving(false);
    }
  }, [clanId, isPublic, onSaved]);

  return (
    <Card padding="none">
      <CardHeader
        title="Публичная страница клана"
        description="Публичный клан показывается на открытой странице кланов без входа в панель. Скрытый клан на ней не отображается."
        actions={
          <span className="flex items-center gap-2">
            <span className="text-xs text-ink-2">{isPublic ? 'Публичный' : 'Скрытый'}</span>
            <Switch
              checked={isPublic}
              onChange={() => void toggle()}
              disabled={saving}
              label="Публичная страница клана"
            />
          </span>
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
