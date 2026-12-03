import { ApiError } from '@/lib/api';
import { describeLoadError } from '@/lib/load-error';

export interface MutationFailure {
  /** The API refused the operator (401/403): the screen drops its controls. */
  readonly rejected: boolean;
  /** Russian text for the banner. */
  readonly message: string;
}

/**
 * A failed mutation as a banner text. `messages` maps the backend's machine codes (`409 season_closed`)
 * to Russian; `invalid_args` shows the backend's own message, which names the field; anything else
 * falls back to {@link describeLoadError}.
 */
export function describeMutationError(
  error: unknown,
  messages: Readonly<Record<string, string>> = {},
): MutationFailure {
  if (error instanceof ApiError) {
    if (error.status === 401 || error.status === 403) {
      return { rejected: true, message: 'Недостаточно прав для этого действия.' };
    }
    const body = error.errorBody();
    if (body) {
      const mapped = messages[body.code];
      if (mapped) return { rejected: false, message: mapped };
      if (body.code === 'invalid_args') return { rejected: false, message: body.message };
    }
  }
  return { rejected: false, message: describeLoadError(error) };
}
