/** The 403 body that names what the caller lacks: `required` is always a list. */
export type ForbiddenBody = { error: 'forbidden'; required: string[] };

/**
 * Builds the one 403 body every permission refusal answers with, so a client reads the missing
 * permissions the same way from every route.
 *
 * @param required - The missing permission keys, Squad permissions or role flags (snake_case).
 * @returns `{ error: 'forbidden', required }` with its own copy of the list.
 */
export function forbiddenBody(required: readonly string[]): ForbiddenBody {
  return { error: 'forbidden', required: [...required] };
}
