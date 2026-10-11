import { ApiError } from './api';
import { describeLoadError } from './load-error';
import {
  type ApiResourceOptions,
  type PolledResource,
  useApiResource,
} from './use-polled-resource';

/** {@link PolledResource} plus the 401/403 flag of a card section. */
export interface SectionResource<T> extends PolledResource<T> {
  /** `true` once the API refused the viewer (401/403): the section renders nothing. */
  hidden: boolean;
}

/**
 * {@link useApiResource} for a card section that hides itself for a viewer
 * without access. A 401/403 answer sets `hidden` and no `errorMessage`; any
 * other failure (including a body `options.parse` rejects) is reported in
 * Russian through `errorMessage`, and `refresh()` is the banner's retry.
 *
 * @param path API path, doubling as the resource key; `null` keeps the hook idle.
 * @param options See {@link ApiResourceOptions}.
 */
export function useSectionResource<T>(
  path: string | null,
  options: ApiResourceOptions<T> = {},
): SectionResource<T> {
  const resource = useApiResource<T>(path, options);
  const { error } = resource;
  const hidden = error instanceof ApiError && (error.status === 401 || error.status === 403);
  return { ...resource, hidden, errorMessage: error && !hidden ? describeLoadError(error) : null };
}
