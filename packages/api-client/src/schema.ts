/*
 * HAND-WRITTEN `paths` for the phase-0 routes, in the shape `openapi-typescript`
 * emits, so `openapi-fetch` types requests and answers today. Paths are
 * relative to the `/api/v1` base URL.
 * RECONCILE: `pnpm --filter @squad/api-client generate` writes
 * `src/generated/openapi.d.ts` from the backend's `openapi.json`; then switch
 * `client.ts` to that `paths` and delete this file. Until the backend adds
 * body schemas, keep the DTOs from `dto.ts` by intersecting them here.
 */
import type { ClaimTokenRequest, MeView, MyPermissionsView } from './dto.js';
import type { ErrorBody } from './errors.js';

interface NoParams {
  query?: never;
  header?: never;
  path?: never;
  cookie?: never;
}

interface Json<T> {
  headers: { [name: string]: unknown };
  content: { 'application/json': T };
}

interface Empty {
  headers: { [name: string]: unknown };
  content?: never;
}

/** The error answers every authenticated route can give. */
interface AuthErrors {
  401: Json<ErrorBody>;
  403: Json<ErrorBody>;
  429: Json<ErrorBody>;
  500: Json<ErrorBody>;
}

export interface paths {
  '/me': {
    parameters: NoParams;
    get: {
      parameters: NoParams;
      requestBody?: never;
      responses: { 200: Json<MeView> } & AuthErrors;
    };
  };
  '/me/permissions': {
    parameters: NoParams;
    get: {
      parameters: NoParams;
      requestBody?: never;
      responses: { 200: Json<MyPermissionsView> } & AuthErrors;
    };
  };
  '/auth/logout': {
    parameters: NoParams;
    post: {
      parameters: NoParams;
      requestBody?: never;
      responses: { 204: Empty } & AuthErrors;
    };
  };
  '/setup/claim-token': {
    parameters: NoParams;
    post: {
      parameters: NoParams;
      requestBody: { content: { 'application/json': ClaimTokenRequest } };
      /** `404 route_not_found` when the claim is closed or the token is wrong. */
      responses: { 204: Empty; 404: Json<ErrorBody> } & AuthErrors;
    };
  };
}
