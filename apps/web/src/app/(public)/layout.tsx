/**
 * Layout for anonymous, no-session public pages: no `DashboardShell`, no `requireSession()`, no `/api/v1/setup/status`.
 * Вертикальные поля задаёт только этот `<main>`; страницы выбирают лишь ширину через `PageContainer`.
 */
export default function PublicLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="min-h-screen bg-bg text-ink">
      <main className="mx-auto w-full max-w-[1600px] space-y-6 px-6 py-6">{children}</main>
    </div>
  );
}
