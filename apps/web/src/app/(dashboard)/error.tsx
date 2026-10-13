'use client';

import { useEffect } from 'react';
import { Button, InlineBanner, PageContainer, PageHeader } from '@/components/ui';

/**
 * Граница ошибки раздела панели: оператор остаётся в интерфейсе, видит, что сломалось, и может
 * повторить попытку, не теряя сессию (вместо служебного экрана Next.js).
 *
 * `digest` — идентификатор, под которым Next.js записал ошибку на сервере; он показан намеренно,
 * чтобы на случай можно было сослаться в отчёте, ведь текст ошибки в продакшене скрыт.
 */
export default function DashboardError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    console.error(error);
  }, [error]);

  return (
    <PageContainer width="reading">
      <PageHeader title="Раздел не открылся" />
      <InlineBanner
        tone="crit"
        title="Панель не смогла загрузить эту страницу"
        description={
          <>
            Данные не пришли или ответ оказался неожиданным. Повторите попытку — если ошибка
            повторяется, приложите к отчёту идентификатор ниже.
            {error.digest && (
              <span className="mt-1 block font-mono text-2xs text-ink-3">{error.digest}</span>
            )}
          </>
        }
        action={
          <Button variant="primary" size="sm" onClick={reset}>
            Повторить
          </Button>
        }
      />
    </PageContainer>
  );
}
