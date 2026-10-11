import type { ZodType } from 'zod';

/** Why a payload crossing a JSON boundary was rejected. */
export type JsonBoundaryFailure = 'invalid_json' | 'schema_mismatch';

const FAILURE_SUMMARY: Record<JsonBoundaryFailure, string> = {
  invalid_json: 'body is not valid JSON',
  schema_mismatch: 'payload does not match the expected shape',
};

/**
 * Thrown by {@link parseJson} and {@link parseResponseJson} when a payload from
 * outside the process (an external API response, a stored JSON string) is not
 * well-formed JSON or does not match the schema the caller expects.
 *
 * The message names the failing field paths but never echoes payload values,
 * so it is safe to log.
 */
export class JsonBoundaryError extends Error {
  /**
   * @param source Human-readable origin of the payload, e.g. `discord users/@me`.
   * @param failure Whether the text was not JSON or the JSON did not fit the schema.
   * @param detail Field paths that failed validation, or the parser's message.
   */
  constructor(
    readonly source: string,
    readonly failure: JsonBoundaryFailure,
    detail: string,
  ) {
    super(`${source}: ${FAILURE_SUMMARY[failure]} (${detail})`);
    this.name = 'JsonBoundaryError';
  }
}

/**
 * Marks a field of an external payload as optional and tolerates a value of the
 * wrong type: both read as `undefined`, so one malformed cosmetic field does
 * not discard an otherwise usable response. Use it only for fields whose
 * absence the caller already handles.
 *
 * @param schema Schema of the field when it is well-formed.
 */
export function lenientOptional<Schema extends ZodType>(schema: Schema) {
  return schema.optional().catch(undefined);
}

function validate<T>(schema: ZodType<T>, value: unknown, source: string): T {
  const result = schema.safeParse(value);
  if (result.success) return result.data;
  const detail = result.error.issues
    .map((issue) => `${issue.path.map(String).join('.') || '<root>'}: ${issue.message}`)
    .join('; ');
  throw new JsonBoundaryError(source, 'schema_mismatch', detail);
}

/**
 * Parses `raw` as JSON and validates the result against `schema`.
 *
 * @param schema Zod schema describing the accepted payload.
 * @param raw JSON text, e.g. a Redis value or a column read as text.
 * @param source Origin of the payload, used in the error message.
 * @returns The schema's parsed output.
 * @throws {JsonBoundaryError} When `raw` is not valid JSON or fails validation.
 */
export function parseJson<T>(schema: ZodType<T>, raw: string, source: string): T {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch (error) {
    throw new JsonBoundaryError(source, 'invalid_json', (error as Error).message);
  }
  return validate(schema, value, source);
}

/**
 * Reads a `fetch` response body as JSON and validates it against `schema`.
 * A body that is not JSON (an HTML error page from a proxy) is reported as
 * {@link JsonBoundaryError} instead of a bare `SyntaxError`.
 *
 * @param schema Zod schema describing the accepted payload.
 * @param response Response whose body has not been consumed yet.
 * @param source Origin of the payload, used in the error message.
 * @returns The schema's parsed output.
 * @throws {JsonBoundaryError} When the body is not valid JSON or fails validation.
 */
export async function parseResponseJson<T>(
  schema: ZodType<T>,
  response: Pick<Response, 'json'>,
  source: string,
): Promise<T> {
  let value: unknown;
  try {
    value = await response.json();
  } catch (error) {
    throw new JsonBoundaryError(source, 'invalid_json', (error as Error).message);
  }
  return validate(schema, value, source);
}
