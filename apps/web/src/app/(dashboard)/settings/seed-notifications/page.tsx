'use client';

import { useState } from 'react';
import {
  Button,
  Card,
  Checkbox,
  EmptyState,
  GroupedList,
  GroupedRow,
  InlineBanner,
  PageHeader,
  Skeleton,
} from '@/components/ui';
import { apiSend } from '@/lib/api';
import { describeLoadError } from '@/lib/load-error';
import { useApiResource } from '@/lib/use-polled-resource';

type SeedChannel = 'email' | 'webpush';

interface ServerItem {
  id: string;
  display_name: string;
  status: string;
}

interface Subscription {
  server_id: string;
  server_name: string;
  channel: SeedChannel;
}

const CHANNELS: ReadonlyArray<{ value: SeedChannel; label: string }> = [
  { value: 'webpush', label: 'Web Push' },
  { value: 'email', label: 'Email' },
];

const NO_SERVERS: ServerItem[] = [];
const NO_SUBSCRIPTIONS: Subscription[] = [];

export default function SeedNotificationsPage() {
  const serversRead = useApiResource<{ items: ServerItem[] }>('/api/v1/servers');
  const subscriptionsRead = useApiResource<{ subscriptions: Subscription[] }>(
    '/api/v1/seed-subscriptions',
  );
  const { setData: setSubscriptionsBody } = subscriptionsRead;
  const servers = serversRead.data?.items ?? NO_SERVERS;
  const subscriptions = subscriptionsRead.data?.subscriptions ?? NO_SUBSCRIPTIONS;
  const loading = serversRead.loading || subscriptionsRead.loading;
  const loadError = serversRead.error ?? subscriptionsRead.error;
  const [busy, setBusy] = useState<string | null>(null);
  const [actionError, setError] = useState<string | null>(null);
  const error = actionError ?? (loadError ? describeLoadError(loadError) : null);
  // True while the last list request failed: the empty server list is then unknown, not empty.
  const loadFailed = loadError !== null;
  const load = () => Promise.all([serversRead.refresh(), subscriptionsRead.refresh()]);

  function isSubscribed(serverId: string, channel: SeedChannel): boolean {
    return subscriptions.some((item) => item.server_id === serverId && item.channel === channel);
  }

  async function setSubscription(serverId: string, channel: SeedChannel, enabled: boolean) {
    const key = `${serverId}:${channel}`;
    setBusy(key);
    setError(null);
    try {
      await apiSend(`/api/v1/servers/${serverId}/seed-subscription`, {
        method: 'PUT',
        json: { channel, enabled },
      });
      setSubscriptionsBody(
        (current) =>
          current && {
            subscriptions: enabled
              ? [...current.subscriptions, { server_id: serverId, server_name: '', channel }]
              : current.subscriptions.filter(
                  (item) => !(item.server_id === serverId && item.channel === channel),
                ),
          },
      );
    } catch (err) {
      setError(describeLoadError(err));
    } finally {
      setBusy(null);
    }
  }

  return (
    <>
      <PageHeader
        title="Уведомления «Нужен сид»"
        subtitle="Выберите серверы и каналы, в которых хотите получать приглашения на сидинг."
      />

      {error ? (
        <InlineBanner
          tone="crit"
          title={error}
          description="Подписки могли не сохраниться. Обновите список и повторите."
          action={
            <Button size="sm" onClick={() => void load()}>
              Повторить
            </Button>
          }
        />
      ) : null}

      {loading ? (
        <Card>
          <Skeleton variant="row" count={4} label="Загрузка списка серверов" />
        </Card>
      ) : loadFailed && servers.length === 0 ? null : servers.length === 0 ? (
        <Card>
          <EmptyState
            title="Серверов пока нет"
            description="Подписаться на приглашения к сидингу можно, когда в панели появится хотя бы один сервер."
          />
        </Card>
      ) : (
        <GroupedList footnote="Подписка включается сразу — отдельной кнопки «Сохранить» здесь нет.">
          {servers.map((server) => (
            <GroupedRow
              key={server.id}
              label={server.display_name}
              description={server.status}
              control={
                <span className="flex items-center gap-4">
                  {CHANNELS.map((channel) => (
                    <Checkbox
                      key={channel.value}
                      label={channel.label}
                      checked={isSubscribed(server.id, channel.value)}
                      disabled={busy === `${server.id}:${channel.value}`}
                      onChange={(e) =>
                        void setSubscription(server.id, channel.value, e.target.checked)
                      }
                    />
                  ))}
                </span>
              }
            />
          ))}
        </GroupedList>
      )}
    </>
  );
}
