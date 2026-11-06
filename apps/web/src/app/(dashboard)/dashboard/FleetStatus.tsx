import { Alert, AlertDescription, AlertTitle } from '@/components/shadcn/alert';
import { Badge } from '@/components/shadcn/badge';
import { WarningIcon } from '@/components/ui/icons';
import type { FleetFocusModel } from './fleet-focus';

/**
 * Появляется только когда вердикт сам по себе новость: серверы ещё считаются,
 * список недоступен, парк остановлен. Здоровый парк молчит — карточки серверов,
 * блок хоста и соединения уже показывают те же факты.
 */
export function FleetStatus({ focus }: { focus: FleetFocusModel }) {
  if (focus.tone === 'calm') {
    if (focus.title === 'Всё в норме') return null;
    return (
      <output className="flex flex-wrap items-center gap-3">
        <Badge variant="secondary">{focus.title}</Badge>
        <span className="text-sm text-muted-foreground">{focus.summary}</span>
      </output>
    );
  }

  return (
    <Alert variant={focus.tone === 'critical' ? 'destructive' : 'default'}>
      <WarningIcon className="size-4" />
      <AlertTitle>{focus.title}</AlertTitle>
      <AlertDescription>
        {focus.items.length > 0 ? (
          <ul className="flex list-inside list-disc flex-col gap-1">
            {focus.items.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
        ) : (
          focus.summary
        )}
      </AlertDescription>
    </Alert>
  );
}
