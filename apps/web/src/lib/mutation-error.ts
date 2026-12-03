import { ApiError } from '@/lib/api';
import { BACKEND_ERROR_TEXTS, backendErrorText } from '@/lib/error-texts';
import { describeLoadError } from '@/lib/load-error';

export interface MutationFailure {
  /** The API refused the operator (401/403): the screen drops its controls. */
  readonly rejected: boolean;
  /** Russian text for the banner. */
  readonly message: string;
}

/**
 * A failed mutation as a banner text, always Russian: the screen's own `messages` (by machine code)
 * first, then the shared text of every backend code ({@link backendErrorText}); the backend's English
 * `message` is never shown. Only a missing session or permission (401, or a 403 `forbidden`) sets
 * `rejected`; other 403 codes (`insufficient_rank`, `duration_too_long`, …) are ordinary refusals.
 */
export function describeMutationError(
  error: unknown,
  messages: Readonly<Record<string, string>> = {},
): MutationFailure {
  if (error instanceof ApiError) {
    const code = error.errorBody()?.code;
    if (
      error.status === 401 ||
      (error.status === 403 && (code === undefined || code === 'forbidden'))
    ) {
      return { rejected: true, message: 'Недостаточно прав для этого действия.' };
    }
    if (code !== undefined) {
      const mapped = Object.hasOwn(messages, code) ? messages[code] : undefined;
      if (mapped) return { rejected: false, message: mapped };
      if (Object.hasOwn(BACKEND_ERROR_TEXTS, code)) {
        return { rejected: false, message: backendErrorText(code) };
      }
    }
  }
  return { rejected: false, message: describeLoadError(error) };
}
