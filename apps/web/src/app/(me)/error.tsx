'use client';

import { useEffect } from 'react';
import { Button, InlineBanner, PageContainer, PageHeader } from '@/components/ui';

/**
 * Граница ошибки личного кабинета: единственный экран игрока без доступа в панель, поэтому при сбое он обязан предложить повтор.
 */
export default function MeError({ error, reset }: { error: Error; reset: () => void }) {
  useEffect(() => {
    console.error(error);
  }, [error]);

  return (
    <PageContainer width="reading">
      <PageHeader title="Кабинет не открылся" />
      <InlineBanner
        tone="crit"
        title="Не удалось загрузить данные кабинета"
        description="Повторите попытку. Если это повторяется, напишите администрации сервера."
        action={
          <Button variant="primary" size="sm" onClick={reset}>
            Повторить
          </Button>
        }
      />
    </PageContainer>
  );
}
