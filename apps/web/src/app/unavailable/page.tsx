import { ButtonLink, EmptyState, PageContainer } from '@/components/ui';
import { pageTitle } from '@/lib/page-title';
import { RetryButton } from './RetryButton';

export const dynamic = 'force-dynamic';
export const metadata = pageTitle('title.unavailable');

/**
 * Shown by `getSession()` (`lib/dal.ts`) when the API is down, slow or answers 5xx. It needs no
 * session and calls no API, so it renders while the backend is away. A 401 never lands here:
 * that is a logout and goes to `/login`.
 */
export default function UnavailablePage() {
  return (
    <PageContainer width="reading">
      <EmptyState
        title="Сервис недоступен"
        description="Панель не смогла связаться с сервером. Ваш вход сохранён: повторите попытку через несколько секунд."
        action={
          <div className="flex flex-wrap items-center gap-2">
            <RetryButton />
            <ButtonLink href="/login" variant="ghost">
              Ко входу
            </ButtonLink>
          </div>
        }
      />
    </PageContainer>
  );
}
