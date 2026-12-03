import createClient, { type Client, type Middleware } from 'openapi-fetch';
import { type AuthFailure, classifyAuthFailure } from './errors.js';
import type { paths } from './schema.js';

/** Typed client over the backend's `/api/v1` routes. */
export type ApiClient = Client<paths>;

export interface ApiClientOptions {
  /**
   * Absolute base including `/api/v1`, e.g. `http://api:3000/api/v1` on the
   * server or `${location.origin}/api/v1` in the browser.
   */
  readonly baseUrl: string;
  /**
   * Transport. Defaults to a wrapper that looks `globalThis.fetch` up on every
   * call, so a mock layer that patches `fetch` after this client was created
   * (MSW `server.listen()`) still intercepts it.
   */
  readonly fetch?: (request: Request) => Promise<Response>;
  /** Headers sent with every request (`cookie`, `origin` for SSR). */
  readonly headers?: Readonly<Record<string, string>>;
  /** Told about a `401` or a `403 reauth_required` answer. */
  readonly onAuthFailure?: (failure: AuthFailure) => void;
}

const lateBoundFetch = (request: Request): Promise<Response> => globalThis.fetch(request);

/**
 * Middleware that reports {@link AuthFailure}s. It reads a clone of the
 * body, so the caller still gets the parsed `error`.
 */
export function authFailureMiddleware(onAuthFailure: (failure: AuthFailure) => void): Middleware {
  return {
    async onResponse({ response }) {
      if (response.status !== 401 && response.status !== 403) return undefined;
      let body: unknown = null;
      try {
        body = await response.clone().json();
      } catch {
        // Not JSON: a 401 is still an auth failure, a 403 is not reauth.
      }
      const failure = classifyAuthFailure(response.status, body);
      if (failure) onAuthFailure(failure);
      return undefined;
    },
  };
}

/** Creates a typed client (`openapi-fetch`) for garnison-backend. */
export function createApiClient({
  baseUrl,
  fetch = lateBoundFetch,
  headers,
  onAuthFailure,
}: ApiClientOptions): ApiClient {
  const client = createClient<paths>({
    baseUrl,
    fetch,
    ...(headers ? { headers: { ...headers } } : {}),
  });
  if (onAuthFailure) client.use(authFailureMiddleware(onAuthFailure));
  return client;
}
