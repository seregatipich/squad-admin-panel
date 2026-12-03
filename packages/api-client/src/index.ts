export {
  type ApiClient,
  type ApiClientOptions,
  authFailureMiddleware,
  createApiClient,
} from './client.js';
export * from './dto.js';
export {
  type AuthFailure,
  classifyAuthFailure,
  ERROR_CODES,
  type ErrorBody,
  isErrorBody,
  parseErrorBody,
} from './errors.js';
export { collectPages, DEFAULT_PAGE_LIMIT, isPage, type Page, type PageQuery } from './page.js';
export type { paths } from './schema.js';
export * from './ws.js';
