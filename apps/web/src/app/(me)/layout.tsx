import { LogoutButton } from '@/components/LogoutButton';
import { MAIN_CONTENT_ID, SkipToContent } from '@/components/SkipToContent';
import { requireSession } from '@/lib/dal';

/**
 * Layout for the self-service tier: a real session is required, panel access is NOT. Deliberately renders no
 * `DashboardShell`, `CommandPalette` or live-bus widgets — each calls a panel-gated route a `self_service` session cannot reach.
 * Distinct from `(dashboard)` (panel shell) and `(public)` (no session).
 *
 * Оболочка повторяет каркас панели (полоса 46px, поверхности, поля страницы); ширину выбирает страница через `PageContainer`.
 */
export default async function MeLayout({ children }: { children: React.ReactNode }) {
  const me = await requireSession();

  return (
    <div className="min-h-screen bg-bg text-ink">
      <SkipToContent />
      <header className="flex h-[46px] items-center border-b border-line bg-surface px-6">
        <div className="mx-auto flex w-full max-w-[1600px] items-center justify-between gap-4">
          <span className="text-[13px] font-semibold text-ink">Личный кабинет</span>
          <div className="flex items-center gap-3">
            <span className="text-xs text-ink-3">{me.canonical_name}</span>
            <LogoutButton />
          </div>
        </div>
      </header>
      <main
        id={MAIN_CONTENT_ID}
        tabIndex={-1}
        className="mx-auto w-full max-w-[1600px] space-y-6 px-6 py-6 outline-none"
      >
        {children}
      </main>
    </div>
  );
}
