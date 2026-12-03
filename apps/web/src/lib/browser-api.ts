'use client';

import { type ApiClient, createApiClient } from '@squad/api-client';
import { notifyAuthFailure } from './auth-failure';

let client: ApiClient | null = null;

/**
 * The typed client for browser code. Same origin: `/api/v1` is proxied to the
 * backend (Caddy in production, the `next.config.mjs` rewrite in dev), and the
 * browser adds the `Origin` header the backend's CSRF check wants by itself.
 */
export function browserApiClient(): ApiClient {
  client ??= createApiClient({
    baseUrl: `${window.location.origin}/api/v1`,
    onAuthFailure: notifyAuthFailure,
  });
  return client;
}
