import type { Metadata } from 'next';
import { ButtonLink, EmptyState } from '@/components/ui';

export const metadata: Metadata = { title: 'Раздел скоро будет' };

/** What a hidden (not yet migrated) section's URL shows; see `lib/features.ts`. */
export default function SoonPage() {
  return (
    <main className="mx-auto flex min-h-[60vh] max-w-lg items-center px-4">
      <EmptyState
        title="Раздел скоро будет"
        description="Этот раздел переводится на новый бэкенд и временно недоступен."
        action={<ButtonLink href="/dashboard">На главную</ButtonLink>}
      />
    </main>
  );
}
