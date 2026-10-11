import { ApiError, apiFetch } from './api';
import { describeLoadError } from './load-error';
import {
  type PolledResource,
  type PolledResourceOptions,
  usePolledResource,
} from './use-polled-resource';

/** {@link PolledResource} plus the 401/403 flag of a card section. */
export interface SectionResource<T> extends PolledResource<T> {
  /** `true` once the API refused the viewer (401/403): the section renders nothing. */
  hidden: boolean;
}

/**
 * {@link usePolledResource} for a card section that loads one GET read and
 * hides itself for a viewer without access. A 401/403 answer sets `hidden`
 * and no `errorMessage`; any other failure (including a body `parse` rejects)
 * is reported in Russian through `errorMessage`, and `refresh()` is the
 * banner's retry.
 *
 * @param path API path, doubling as the resource key; `null` keeps the hook idle.
 * @param options {@link PolledResourceOptions} plus `parse`, which validates the
 *   decoded body and returns it typed, or `null` for a malformed one (reported
 *   as a load failure). Without it the body is only asserted to be `T`.
 */
export function useSectionResource<T>(
  path: string | null,
  { parse, ...options }: PolledResourceOptions & { parse?: (body: unknown) => T | null } = {},
): SectionResource<T> {
  const resource = usePolledResource<T>(
    path,
    (signal) =>
      apiFetch<T>(path ?? '', {
        signal,
        parse: (body) => {
          const parsed = parse ? parse(body) : (body as T);
          if (parsed === null) throw new Error('Некорректный ответ сервера');
          return parsed;
        },
      }),
    options,
  );
  const { error } = resource;
  const hidden = error instanceof ApiError && (error.status === 401 || error.status === 403);
  return { ...resource, hidden, errorMessage: error && !hidden ? describeLoadError(error) : null };
}
