/**
 * Message-template tokens (`{player}`, `{server}`) and the check that keeps an
 * unresolved one from reaching a player.
 *
 * Each sender resolves the tokens it can (the web pickers at pick time, the
 * scheduler worker `{server}` at send time) and leaves any other token as
 * written. The API and the scheduler call {@link findUnresolvedTokens} on the
 * final text so a forgotten substitution is refused instead of being sent.
 */

/** Tokens a message template may contain. Free-text braces that are not one of these are allowed. */
export const MESSAGE_TOKENS = ['{player}', '{server}'] as const;

export type MessageToken = (typeof MESSAGE_TOKENS)[number];

/**
 * Lists the distinct known tokens still present in `text`, in {@link MESSAGE_TOKENS} order.
 *
 * @param text Message text about to be sent.
 * @param resolvable Tokens the caller resolves later and therefore tolerates (for example a
 *   stored broadcast keeps `{server}` until the scheduler fills it in).
 * @returns The tokens that would go out literally; empty when the text is clean.
 */
export function findUnresolvedTokens(
  text: string,
  resolvable: readonly MessageToken[] = [],
): MessageToken[] {
  return MESSAGE_TOKENS.filter((token) => !resolvable.includes(token) && text.includes(token));
}
