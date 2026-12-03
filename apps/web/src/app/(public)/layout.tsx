import { PublicHeader } from '@/components/public/PublicHeader';

/**
 * Layout for anonymous, no-session public pages: no `DashboardShell`, no `requireSession()`, no `/api/v1/setup/status`.
 * Вертикальные поля задаёт только этот `<main>`; страницы выбирают лишь ширину через `PageContainer`.
 * Сверху — общая публичная шапка, контент не шире `max-w-5xl` (§2.H).
 */
export default function PublicLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="min-h-screen bg-bg text-ink">
      <PublicHeader />
      <main className="mx-auto w-full max-w-5xl space-y-6 px-4 py-6 sm:px-6">{children}</main>
    </div>
  );
}
