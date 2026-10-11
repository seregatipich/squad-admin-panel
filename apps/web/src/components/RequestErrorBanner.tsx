import { Button, InlineBanner } from '@/components/ui';

/**
 * Баннер «Не удалось выполнить запрос» с кнопкой повтора — общий вид ошибки
 * загрузки на страницах настроек.
 *
 * @param message Причина сбоя, уже по-русски.
 * @param onRetry Повторяет запрос, который не удался.
 */
export function RequestErrorBanner({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <InlineBanner
      tone="crit"
      title="Не удалось выполнить запрос"
      description={message}
      action={
        <Button size="sm" onClick={onRetry}>
          Повторить
        </Button>
      }
    />
  );
}
