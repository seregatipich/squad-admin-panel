import Link from 'next/link';
import { LogoutButton } from '@/components/LogoutButton';
import { PublicHeader } from '@/components/public/PublicHeader';
import { MAIN_CONTENT_ID, SkipToContent } from '@/components/SkipToContent';
import { requireSession } from '@/lib/dal';

/**
 * Layout for the self-service tier: a real session is required, panel access is NOT. Deliberately renders no
 * `DashboardShell`, `CommandPalette` or live-bus widgets — each calls a panel-gated route a `self_service` session cannot reach.
 * Distinct from `(dashboard)` (panel shell) and `(public)` (no session).
 *
 * Шапка — публичная (`PublicHeader` без ссылок на публичные страницы); ширину выбирает страница через `PageContainer`.
 */
export default async function MeLayout({ children }: { children: React.ReactNode }) {
  const me = await requireSession();

  return (
    <div className="min-h-screen bg-bg text-ink">
      <SkipToContent />
      {/* Публичный стиль (§2.F /me): бренд, «Личный кабинет», имя, для персонала — путь в панель. */}
      <PublicHeader
        links={false}
        brandHref="/me"
        subtitle="Личный кабинет"
        right={
          <>
            <span className="text-xs text-ink-3 max-sm:hidden">{me.canonical_name}</span>
            {me.permissions.length > 0 ? (
              <Link
                href="/dashboard"
                className="inline-flex h-8 items-center rounded-ctl px-2.5 text-[13px] text-accent-ink no-underline hover:bg-raised pointer-coarse:h-10"
              >
                Открыть панель →
              </Link>
            ) : null}
            <LogoutButton />
          </>
        }
      />
      <main
        id={MAIN_CONTENT_ID}
        tabIndex={-1}
        className="mx-auto w-full max-w-5xl space-y-6 px-4 py-6 outline-none sm:px-6"
      >
        {children}
      </main>
    </div>
  );
}
