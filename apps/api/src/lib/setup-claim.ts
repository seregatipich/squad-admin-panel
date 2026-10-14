import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type Redis from 'ioredis';

/** `__Host-` cookie that carries a proven setup claim from `/setup` to the Steam callback. */
export const SETUP_CLAIM_COOKIE = '__Host-setup-claim';
/** How long a browser has between entering the setup token and finishing the Steam login. */
export const SETUP_CLAIM_TTL_SECONDS = 600;
const SETUP_CLAIM_REDIS_PREFIX = 'setup-claim:';

/**
 * Compares the operator-supplied setup token with the configured one in constant time.
 *
 * Both sides are hashed first so the comparison runs over equal-length buffers and
 * neither the token's length nor its content leaks through timing.
 *
 * @param configuredToken - `PANEL_SETUP_TOKEN`, or undefined when it is not set.
 * @param providedToken - What the visitor typed into the setup page.
 * @returns False when no token is configured or the values differ.
 */
export function isSetupTokenValid(
  configuredToken: string | undefined,
  providedToken: string,
): boolean {
  if (!configuredToken) return false;
  const configuredDigest = createHash('sha256').update(configuredToken).digest();
  const providedDigest = createHash('sha256').update(providedToken).digest();
  return timingSafeEqual(configuredDigest, providedDigest);
}

/**
 * Records that this browser proved knowledge of the setup token.
 *
 * @returns The opaque value to hand the browser in {@link SETUP_CLAIM_COOKIE}.
 */
export async function issueSetupClaim(redis: Redis): Promise<string> {
  const claim = randomBytes(32).toString('base64url');
  await redis.set(`${SETUP_CLAIM_REDIS_PREFIX}${claim}`, '1', 'EX', SETUP_CLAIM_TTL_SECONDS);
  return claim;
}

/**
 * Spends a setup claim: it authorizes exactly one first-owner attempt.
 *
 * @param claim - The {@link SETUP_CLAIM_COOKIE} value, if the request carried one.
 * @returns Whether the claim was issued by {@link issueSetupClaim} and still unspent.
 */
export async function consumeSetupClaim(redis: Redis, claim: string | undefined): Promise<boolean> {
  if (!claim) return false;
  return (await redis.getdel(`${SETUP_CLAIM_REDIS_PREFIX}${claim}`)) !== null;
}
