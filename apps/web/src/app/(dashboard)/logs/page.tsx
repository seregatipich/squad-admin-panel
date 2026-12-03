import type { ServerListItem, ServerListResponse } from '@squad/shared-types';
import { redirect } from 'next/navigation';
import { InlineBanner, PageContainer, PageHeader } from '@/components/ui';
import { apiFetch } from '@/lib/api';
import { forwardedCookieHeader, requireSession } from '@/lib/dal';
import { pageTitle } from '@/lib/page-title';
import { ServerLogViewer } from './ServerLogViewer';

export const dynamic = 'force-dynamic';

export const metadata = pageTitle('nav.logs');

/** `/logs` — the log tail of a chosen server; `GET /servers/{id}/log` needs `servers:read`. */
export default async function LogsPage() {
  const me = await requireSession();
  if (!me.permissions.includes('server:view')) {
    redirect('/dashboard');
  }
  let servers: ServerListItem[] = [];
  let serversFailed = false;
  try {
    const data = await apiFetch<ServerListResponse>('/api/v1/servers', {
      cookie: await forwardedCookieHeader(),
    });
    servers = data.items ?? [];
  } catch {
    serversFailed = true;
  }
  return (
    <PageContainer>
      <PageHeader
        title="Логи"
        subtitle="Последние строки лога выбранного сервера. Обновляется каждые 5 секунд."
      />
      {serversFailed ? (
        <InlineBanner
          tone="warn"
          title="Не удалось загрузить список серверов"
          description="Без списка серверов лог не выбрать. Обновите страницу, чтобы повторить."
        />
      ) : null}
      {serversFailed ? null : <ServerLogViewer servers={servers} />}
    </PageContainer>
  );
}
