/**
 * Refreshes one user may trigger per minute. Each uncached player costs up to
 * three Steam Web API calls against the operator's shared daily key quota, so
 * the global 1200/min limit alone would let any `player:view` holder drain it
 * by walking player ids.
 */
export const STEAM_REFRESH_RATE_LIMIT_PER_MINUTE = 20;

/**
 * Checks one user may run per minute. An uncached check costs up to two Steam
 * Web API calls against the operator's shared daily key quota (see
 * {@link STEAM_REFRESH_RATE_LIMIT_PER_MINUTE}), and
 * `fresh=true` makes every check uncached, so the global 1200/min limit alone
 * would let any `player:view` holder drain the key.
 */
export const STEAM_FRIEND_CHECK_RATE_LIMIT_PER_MINUTE = 20;
