import { findUnresolvedTokens, type MessageToken } from '@squad/shared-config/message-tokens';

/** Validation message of a text that still carries a `{player}` / `{server}` token. */
export const UNRESOLVED_TOKEN_ERROR = 'unresolved_template_token';

/**
 * Builds a zod refinement predicate that rejects text which would reach a player with a
 * template token written out literally. Pass the tokens the route's consumer fills in later
 * (a stored broadcast keeps `{server}` for the scheduler).
 */
export function hasNoUnresolvedTokens(
  resolvable: readonly MessageToken[] = [],
): (text: string) => boolean {
  return (text) => findUnresolvedTokens(text, resolvable).length === 0;
}
