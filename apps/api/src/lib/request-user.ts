import type { FastifyRequest } from 'fastify';

/** The caller identity the auth plugin attaches to an authenticated request. */
export type RequestUser = NonNullable<FastifyRequest['user']>;

/**
 * Returns the authenticated caller of a non-public route. The fail-closed `onRequest` hook in
 * `plugins/auth.ts` already answers 401 otherwise, so reaching the throw is a wiring bug (500).
 *
 * @param req - a request to a route that does not declare `config.public`.
 * @returns the caller attached by the auth hook.
 * @throws Error when no user is attached (a wiring bug, never user input).
 */
export function requestUser(req: FastifyRequest): RequestUser {
  if (!req.user) {
    throw new Error(`requestUser() on ${req.method} ${req.url} without an authenticated caller`);
  }
  return req.user;
}
