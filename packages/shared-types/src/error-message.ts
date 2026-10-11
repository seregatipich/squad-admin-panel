/**
 * The human-readable message of a caught value.
 *
 * `catch` binds `unknown`: an `Error` carries its message, anything else
 * (a rejected string, a thrown object) is stringified. Unlike `String(error)`,
 * it does not prefix the error name (`Error: boom`).
 *
 * @param error - The caught value.
 * @returns `error.message` for an `Error`, otherwise `String(error)`.
 */
export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
