export interface ForcedLogoutDeps {
  /** Probes the current session; resolves to the `/api/v1/me` HTTP status. */
  fetchMe: () => Promise<{ status: number }>;
  /** Sends the tab to the login page. */
  redirect: () => void;
}

/**
 * Re-validates the session after a `session.revoked` live-bus event and sends this tab to the login page when the session is gone.
 *
 * Events are targeted by `player_id` but may come from a different device, so `GET /api/v1/me` is probed: a `401` means this tab's
 * session was invalidated and it redirects; any other status leaves the tab untouched. A network failure is swallowed — a later
 * request or the account-page poll will still catch a genuine revocation.
 */
export async function handleForcedLogout(deps: ForcedLogoutDeps): Promise<void> {
  let status: number;
  try {
    status = (await deps.fetchMe()).status;
  } catch {
    return;
  }
  if (status === 401) deps.redirect();
}
