import type { ApiClient } from '@squad/api-client';

/** How a `POST /setup/claim-token` attempt ended. */
export type ClaimOutcome =
  /** `204`: the one-time claim cookie (10 min) is set; the next Steam login becomes Owner. */
  | { readonly kind: 'accepted' }
  /**
   * `404 route_not_found`: the token is wrong or an owner is already assigned.
   * The backend answers both the same way on purpose (it reveals nothing).
   */
  | { readonly kind: 'rejected' }
  /** `429`: too many attempts. */
  | { readonly kind: 'rate_limited' }
  /** Any other status. */
  | { readonly kind: 'failed'; readonly status: number }
  /** No answer: network failure. */
  | { readonly kind: 'network' };

/**
 * Presents the setup token. Never logs it and never puts it into a URL: it
 * travels only in the JSON body of a same-origin POST.
 */
export async function claimSetupToken(client: ApiClient, token: string): Promise<ClaimOutcome> {
  let status: number;
  try {
    ({
      response: { status },
    } = await client.POST('/setup/claim-token', { body: { token } }));
  } catch {
    return { kind: 'network' };
  }
  if (status === 204 || status === 200) return { kind: 'accepted' };
  if (status === 404) return { kind: 'rejected' };
  if (status === 429) return { kind: 'rate_limited' };
  return { kind: 'failed', status };
}
