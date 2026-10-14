import { redirect } from 'next/navigation';
import { CommandPalette } from '@/components/CommandPalette';
import { ConnectionBanner } from '@/components/connection-banner';
import { ForcedLogout } from '@/components/ForcedLogout';
import { PanelDock } from '@/components/PanelDock';
import { RoleExpiryToast } from '@/components/RoleExpiryToast';
import { SeedNotificationToast } from '@/components/SeedNotificationToast';
import { ServerBar } from '@/components/ServerBar';
import { MAIN_CONTENT_ID, SkipToContent } from '@/components/SkipToContent';
import { TopNav } from '@/components/TopNav';
import { ToastRegion } from '@/components/ui/ToastRegion';
import { apiFetch } from '@/lib/api';
import { requireSession } from '@/lib/dal';
import { parseSetupStatus } from '@/lib/json-guards';
import { MeProvider } from '@/lib/me-context';
import { NAV_GROUPS } from '@/lib/nav';

/**
 * `true` unless the API says the first-run setup is unfinished. Never rejects:
 * a setup-status outage must not lock everyone out, so an unreachable endpoint
 * lets the user through.
 */
async function isSetupCompleted(): Promise<boolean> {
  try {
    return (await apiFetch('/api/v1/setup/status', { parse: parseSetupStatus })).setup_completed;
  } catch {
    return true;
  }
}

export default async function DashboardLayout({ children }: { children: React.ReactNode }) {
  const [me, setupCompleted] = await Promise.all([requireSession(), isSetupCompleted()]);

  // A session is possible without `panel_access` (`GET /api/v1/me` is `selfService`), and
  // every panel-gated route answers 401 for such a player. An empty permission set proves the
  // absence (`derivePanelPermissions` grants the non-gated catalogue to anyone with
  // `panel_access`). Outside the try/catch below: `redirect()` aborts by throwing.
  if (me.permissions.length === 0) redirect('/me');

  // `redirect()` signals by throwing, so it stays outside the try/catch in `isSetupCompleted`.
  if (!setupCompleted) redirect('/setup');

  return (
    <div className="min-h-screen">
      <SkipToContent />
      <ForcedLogout />
      {/* Все всплывающие уведомления живут в одной области: раньше каждое
          прибивалось к правому нижнему углу само и накрывало соседнее. */}
      <ToastRegion>
        <ConnectionBanner />
        <SeedNotificationToast />
        <RoleExpiryToast />
      </ToastRegion>
      <TopNav
        permissions={me.permissions}
        displayName={me.canonical_name}
        groups={NAV_GROUPS}
        economyEnabled={me.economy_enabled ?? false}
      />
      <ServerBar />
      <CommandPalette permissions={me.permissions} economyEnabled={me.economy_enabled ?? false} />
      <main
        id={MAIN_CONTENT_ID}
        tabIndex={-1}
        className="mx-auto w-full max-w-[1600px] space-y-5 px-3 pb-28 pt-4 outline-none sm:space-y-6 sm:px-6 sm:pb-28 sm:pt-6"
      >
        <MeProvider initialMe={me}>{children}</MeProvider>
      </main>
      <PanelDock permissions={me.permissions} economyEnabled={me.economy_enabled ?? false} />
    </div>
  );
}
