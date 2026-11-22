import type { ServerListItem, ServerListResponse } from '@squad/shared-types';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { LogList } from '@/components/LogList';
import { InlineBanner, PageContainer, PageHeader } from '@/components/ui';
import { apiFetch } from '@/lib/api';
import { requireSession, SESSION_COOKIE } from '@/lib/dal';
import { pageTitle } from '@/lib/page-title';

export const dynamic = 'force-dynamic';

export const metadata = pageTitle('nav.logs');

export default async function LogsPage() {
  const me = await requireSession();
  if (!me.permissions.includes('host:view')) {
    redirect('/dashboard');
  }
  const jar = await cookies();
  const token = jar.get(SESSION_COOKIE)?.value;
  let servers: ServerListItem[] = [];
  let serversFailed = false;
  try {
    const data = await apiFetch<ServerListResponse>('/api/v1/servers', {
      cookie: token ? `${SESSION_COOKIE}=${token}` : '',
    });
    servers = data.items ?? [];
  } catch {
    serversFailed = true;
  }
  return (
    <PageContainer>
      <PageHeader
        title="Логи"
        subtitle="Последние 1000 записей из всех коннекторов панели. Обновление в реальном времени."
      />
      {serversFailed ? (
        <InlineBanner
          tone="warn"
          title="Не удалось загрузить список серверов"
          description="Фильтр по серверу недоступен. Обновите страницу, чтобы повторить."
        />
      ) : null}
      <LogList servers={servers} canExport={me.permissions.includes('host:metrics')} />
    </PageContainer>
  );
}
