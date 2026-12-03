import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { AuthFailureHandler } from '@/components/AuthFailureHandler';
import { CommandPalette } from '@/components/CommandPalette';
import { ConnectionBanner } from '@/components/connection-banner';
import { DashboardShell } from '@/components/DashboardShell';
import { ForcedLogout } from '@/components/ForcedLogout';
import { ReturnToRestorer } from '@/components/ReturnToRestorer';
import { MAIN_CONTENT_ID, SkipToContent } from '@/components/SkipToContent';
import { FlashToasts } from '@/components/ui/FlashToasts';
import { ToastRegion } from '@/components/ui/ToastRegion';
import { requireSession } from '@/lib/dal';
import { MeProvider } from '@/lib/me-context';
import { NAV_GROUPS } from '@/lib/nav';
import { shellContentClass } from '@/lib/shell-layout';
import { parseSidebarOpen, SIDEBAR_COOKIE } from '@/lib/sidebar-state';
import { parseTheme, THEME_COOKIE } from '@/lib/theme';

export default async function DashboardLayout({ children }: { children: React.ReactNode }) {
  // garnison-backend has no setup-status endpoint: an unclaimed panel has no owner, so nobody
  // has a session yet and `requireSession` already sends them to `/login`; `/setup` is entered
  // directly with the claim token.
  const [me, jar] = await Promise.all([requireSession(), cookies()]);
  const theme = parseTheme(jar.get(THEME_COOKIE)?.value);
  const sidebarOpen = parseSidebarOpen(jar.get(SIDEBAR_COOKIE)?.value);

  // A session is possible without `panel_access` (`GET /api/v1/me` is `selfService`), and
  // every panel-gated route answers 401 for such a player. An empty permission set proves the
  // absence (`derivePanelPermissions` grants the non-gated catalogue to anyone with
  // `panel_access`). Outside the try/catch below: `redirect()` aborts by throwing.
  if (me.permissions.length === 0) redirect('/me');

  return (
    <div className="min-h-screen">
      <SkipToContent />
      <ForcedLogout />
      {/* 401 → /login with return-to; 403 reauth_required → fresh Steam login dialog. */}
      <AuthFailureHandler />
      <ReturnToRestorer />
      {/* Все всплывающие уведомления живут в одной области: раньше каждое
          прибивалось к правому нижнему углу само и накрывало соседнее. */}
      <ToastRegion>
        <ConnectionBanner />
        <FlashToasts />
      </ToastRegion>
      <CommandPalette permissions={me.permissions} />
      <DashboardShell
        permissions={me.permissions}
        displayName={me.canonical_name}
        theme={theme}
        sidebarOpen={sidebarOpen}
        groups={NAV_GROUPS}
      >
        <main
          id={MAIN_CONTENT_ID}
          tabIndex={-1}
          className={`${shellContentClass} min-w-0 space-y-5 pb-8 pt-4 outline-none sm:space-y-6 sm:pt-6`}
        >
          <MeProvider initialMe={me}>{children}</MeProvider>
        </main>
      </DashboardShell>
    </div>
  );
}
