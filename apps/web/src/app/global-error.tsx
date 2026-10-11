'use client';

import '../styles/globals.css';
import { useEffect } from 'react';
import { Button, InlineBanner, PageContainer, PageHeader } from '@/components/ui';

/**
 * Последняя граница ошибки — для сбоя самого корневого `layout.tsx`.
 *
 * `error.tsx` рендерится внутри корневого макета, поэтому поймать падение
 * макета он не может (https://nextjs.org/docs/app/api-reference/file-conventions/error#global-errorjs).
 * Эта граница заменяет весь документ, потому обязана сама отдать `<html>` и
 * `<body>` и сама подключить стили: корневой макет в этот момент не работает.
 * Провайдеры и шрифты макета недоступны — примитивы интерфейса обходятся без
 * них, а гарнитура падает на системную.
 *
 * `digest` — идентификатор, под которым Next.js записал ошибку на сервере.
 */
export default function GlobalError({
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
    <html lang="ru">
      <body>
        <PageContainer width="reading">
          <PageHeader title="Панель недоступна" />
          <InlineBanner
            tone="crit"
            title="Не удалось загрузить приложение"
            description={
              <>
                Повторите попытку через несколько секунд. Если ошибка повторяется, приложите к
                отчёту идентификатор ниже.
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
      </body>
    </html>
  );
}
