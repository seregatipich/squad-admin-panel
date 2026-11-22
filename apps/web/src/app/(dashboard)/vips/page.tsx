import { redirect } from 'next/navigation';
import { pageTitle } from '@/lib/page-title';

export const dynamic = 'force-dynamic';

export const metadata = pageTitle('nav.vips');

interface VipsPageProps {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

/** Next 15 hands a repeated query key over as an array; the page uses the first value. */
function firstValue(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

/**
 * `/vips` — бывший реестр VIP-ролей, теперь сегмент «VIP» страницы «Роли игроков» (спека
 * редизайна §2.F, решение 4a). Старые ссылки и закладки ведут туда же, с прежними фильтрами
 * `role_id` и `expiring_soon`. Права проверяет `/users` (`user:view`).
 */
export default async function VipsPage({ searchParams }: VipsPageProps) {
  const raw = await searchParams;
  const query = new URLSearchParams({ segment: 'vip' });
  const roleId = firstValue(raw.role_id);
  if (roleId) query.set('role_id', roleId);
  if (firstValue(raw.expiring_soon) === 'true') query.set('expiring_soon', 'true');
  redirect(`/users?${query}`);
}
