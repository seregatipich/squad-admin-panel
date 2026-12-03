import {
  isMeView,
  isMyPermissionsView,
  type MeView,
  type MyPermissionsView,
} from '@squad/api-client';
import { apiFetch, type RequestOptions } from './api';
import { type Me, parseMe, toMe } from './session-model';

/** Throws unless `body` is a `GET /me/permissions` answer. */
export function parseMyPermissions(body: unknown): MyPermissionsView {
  if (!isMyPermissionsView(body)) throw new TypeError('not a /me/permissions body');
  return body;
}

/**
 * The operator, read from the browser: `GET /api/v1/me`, then
 * `GET /api/v1/me/permissions`, mapped with {@link toMe}.
 *
 * TRANSITIONAL (until the screens migrate, phase 6 removes it): a `/me` answer
 * already in the old panel shape (the Fastify API, and the screen tests' fetch
 * stubs) is returned as is, without the permissions request.
 *
 * @throws {ApiError} An answer with an error status.
 * @throws {ApiResponseError} A body that is neither shape.
 */
export async function loadMe(opts: Pick<RequestOptions, 'signal' | 'timeoutMs'> = {}): Promise<Me> {
  const answer = await apiFetch('/api/v1/me', { ...opts, parse: parseMeAnswer });
  if (answer.kind === 'legacy') return answer.me;
  const permissions = await apiFetch('/api/v1/me/permissions', {
    ...opts,
    parse: parseMyPermissions,
  });
  return toMe(answer.view, permissions);
}

type MeAnswer =
  | { readonly kind: 'view'; readonly view: MeView }
  | { readonly kind: 'legacy'; readonly me: Me };

function parseMeAnswer(body: unknown): MeAnswer {
  if (isMeView(body)) return { kind: 'view', view: body };
  return { kind: 'legacy', me: parseMe(body) };
}
