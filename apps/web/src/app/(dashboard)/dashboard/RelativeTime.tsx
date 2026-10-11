'use client';
import { DateTime, type RelativeLabels } from '@/components/ui';
import { useIntlLocale } from '@/i18n/LocaleProvider';
import { useClock } from '@/lib/use-clock';

const RELATIVE_LABELS: RelativeLabels = {
  justNow: 'только что',
  secondsAgo: (n) => `${n} с назад`,
  minutesAgo: (n) => `${n} мин назад`,
  hoursAgo: (n) => `${n} ч назад`,
  daysAgo: (n) => `${n} д назад`,
};

const TICK_MS = 5000;

/** Относительное время, которое пересчитывается раз в пять секунд общим таймером. */
export function RelativeTime({ ts }: { ts: string }) {
  const locale = useIntlLocale();
  const now = useClock(TICK_MS);
  return (
    <DateTime
      value={ts}
      locale={locale}
      mode="relative"
      now={now}
      relativeLabels={RELATIVE_LABELS}
      fallback="—"
    />
  );
}
