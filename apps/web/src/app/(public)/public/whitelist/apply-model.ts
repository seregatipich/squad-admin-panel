import { ApiError } from '@/lib/api';
import { describeLoadError } from '@/lib/load-error';

/** What a failed `POST /whitelist` means for the public form. */
export type ApplyFailure =
  /** `401`: no session (or it expired); the form turns back into the Steam invite. */
  | { readonly kind: 'signed-out' }
  /** `429`: the 5-per-hour limit of `RateLimitClass::WhitelistApplication`. */
  | { readonly kind: 'rate-limited' }
  /** `409 request_pending` / `already_whitelisted`: nothing to send, the player is done. */
  | { readonly kind: 'settled'; readonly code: 'request_pending' | 'already_whitelisted' }
  /** Anything else, as banner text; the typed message stays in the form. */
  | { readonly kind: 'error'; readonly message: string };

/** Banner text of the backend codes a player can meet on `POST /whitelist`. */
const APPLY_MESSAGES: Readonly<Record<string, string>> = {
  steam_session_required:
    'Заявку подают только игроки, вошедшие через Steam. Выйдите и войдите через Steam.',
  whitelist_role_unavailable: 'Приём заявок сейчас не работает: whitelist ещё не настроен.',
  invalid_args: 'Сообщение не подошло: проверьте длину и попробуйте снова.',
};

/** Maps a `POST /whitelist` failure onto what the form shows. */
export function classifyApplyFailure(error: unknown): ApplyFailure {
  if (error instanceof ApiError) {
    if (error.status === 401) return { kind: 'signed-out' };
    if (error.status === 429) return { kind: 'rate-limited' };
    const code = error.errorBody()?.code;
    if (code === 'request_pending' || code === 'already_whitelisted') {
      return { kind: 'settled', code };
    }
    const mapped = code ? APPLY_MESSAGES[code] : undefined;
    if (mapped) return { kind: 'error', message: mapped };
  }
  return { kind: 'error', message: describeLoadError(error) };
}
