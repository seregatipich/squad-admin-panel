'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import {
  Badge,
  Card,
  CardHeader,
  CloseIcon,
  EmptyState,
  FieldRow,
  IconButton,
  InlineBanner,
  Select,
} from '@/components/ui';
import { type ApiResult, apiFetch, apiResult } from '@/lib/api';
import { describeLoadError } from '@/lib/load-error';
import { type PickedPlayer, PlayerSearchSelect } from '../PlayerSearchSelect';
import {
  canRemoveLink,
  entityTypeLabel,
  type IssueLinkEntityType,
  type IssueLinkView,
  type IssueLinkViewer,
  linkErrorMessage,
  sortLinks,
} from './issue-links';

interface ServerOption {
  id: string;
  display_name: string;
}

/**
 * «Связанные объекты» on the ticket card (ISSUE-3, #156). Links come from the
 * page's own `GET /api/v1/issues/:id` payload; every mutation calls
 * {@link onChanged} so the page refetches instead of this block keeping a
 * second copy of the list.
 *
 * The server picker is offered only when `GET /api/v1/servers` succeeds — that
 * route requires `server:view`, which every `panel_access` user is granted
 * (see `derivePanelPermissions` in apps/api/src/lib/rbac.ts), so in practice
 * the request only fails for an unauthenticated or de-provisioned session; a
 * failure still just hides the option rather than breaking the block.
 */
export function IssueLinksBlock({
  issueId,
  links,
  viewer,
  canAttach,
  onChanged,
}: {
  issueId: string;
  links: IssueLinkView[];
  viewer: IssueLinkViewer | null;
  /** Whether the viewer may attach objects (see `canAttachLink`); the attach controls are hidden otherwise. */
  canAttach: boolean;
  onChanged: () => void;
}) {
  const [servers, setServers] = useState<ServerOption[]>([]);
  const [entityType, setEntityType] = useState<IssueLinkEntityType>('player');
  const [serverPick, setServerPick] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    apiFetch<{ items: ServerOption[] }>('/api/v1/servers')
      .then((body) => {
        if (!cancelled) setServers(body.items);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  async function mutate(request: () => Promise<ApiResult<void>>) {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await request();
      if (!res.ok) {
        setError(linkErrorMessage(res.error.status));
        return;
      }
      onChanged();
    } catch (e) {
      setError(describeLoadError(e));
    } finally {
      setBusy(false);
    }
  }

  function attach(type: IssueLinkEntityType, entityId: string) {
    return mutate(() =>
      apiResult<void>(`/api/v1/issues/${encodeURIComponent(issueId)}/links`, {
        method: 'POST',
        json: { entity_type: type, entity_id: entityId },
        discardBody: true,
      }),
    );
  }

  function detach(linkId: string) {
    return mutate(() =>
      apiResult<void>(
        `/api/v1/issues/${encodeURIComponent(issueId)}/links/${encodeURIComponent(linkId)}`,
        { method: 'DELETE', discardBody: true },
      ),
    );
  }

  const ordered = sortLinks(links);

  return (
    <Card as="section" padding="none">
      <CardHeader title="Связанные объекты" count={ordered.length} />

      {ordered.length === 0 ? (
        <EmptyState
          title="Связанных объектов нет"
          description="Свяжите тикет с игроком или сервером — связь появится в этом списке."
        />
      ) : (
        <ul className="divide-y divide-line">
          {ordered.map((link) => (
            <li key={link.id} className="flex min-h-9 items-center gap-2 px-4 py-1.5 text-[13px]">
              <Badge size="sm">{entityTypeLabel(link.entity_type)}</Badge>
              {link.ref ? (
                <Link
                  href={link.ref}
                  prefetch={link.ref.startsWith('/api/') ? false : undefined}
                  className="truncate text-accent no-underline hover:underline"
                >
                  {link.label}
                </Link>
              ) : (
                <span className="truncate text-ink-3 line-through">{link.label}</span>
              )}
              {canRemoveLink(link, viewer) ? (
                <IconButton
                  className="ml-auto"
                  icon={<CloseIcon />}
                  label={`Удалить связь: ${link.label}`}
                  tone="destructive"
                  disabled={busy}
                  onClick={() => void detach(link.id)}
                />
              ) : null}
            </li>
          ))}
        </ul>
      )}

      {canAttach || error ? (
        <div className="space-y-3 border-t border-line px-4 py-3">
          {canAttach ? (
            <div className="flex flex-wrap items-end gap-3">
              <FieldRow label="Тип объекта" className="w-44">
                <Select
                  value={entityType}
                  disabled={busy}
                  onChange={(e) => {
                    setEntityType(e.target.value as IssueLinkEntityType);
                    setError(null);
                  }}
                >
                  <option value="player">{entityTypeLabel('player')}</option>
                  {servers.length > 0 ? (
                    <option value="server">{entityTypeLabel('server')}</option>
                  ) : null}
                </Select>
              </FieldRow>

              {entityType === 'player' ? (
                <div className="w-64">
                  <PlayerSearchSelect
                    placeholder="Связать с игроком"
                    disabled={busy}
                    onSelect={(player: PickedPlayer) => void attach('player', player.id)}
                  />
                </div>
              ) : (
                <FieldRow label="Сервер для связи" className="w-64">
                  <Select
                    value={serverPick}
                    disabled={busy}
                    onChange={(e) => {
                      const value = e.target.value;
                      setServerPick(value);
                      if (value) void attach('server', value).finally(() => setServerPick(''));
                    }}
                  >
                    <option value="">Выберите сервер…</option>
                    {servers.map((server) => (
                      <option key={server.id} value={server.id}>
                        {server.display_name}
                      </option>
                    ))}
                  </Select>
                </FieldRow>
              )}
            </div>
          ) : null}

          {error ? (
            <InlineBanner tone="crit" title="Не удалось изменить связи" description={error} />
          ) : null}
        </div>
      ) : null}
    </Card>
  );
}
