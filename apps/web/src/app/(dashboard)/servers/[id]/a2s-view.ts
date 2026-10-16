import type { StatusState } from '@/components/ui';
import { formatDateTimeRu } from '@/lib/format';

/** The `a2s_status` of `GET /api/v1/servers/:id`: what worker-rcon cached for the query port. */
export interface A2sStatus {
  /** What the server reported; `null` when the query got no answer. */
  visible: boolean | null;
  server_name?: string;
  /** Layer the server reported (`Gorodok_RAAS_v1`); absent on an unanswered query. */
  map?: string;
  latency_ms?: number;
  reason?: string;
  queried_at?: string;
  last_success_at?: string | null;
}

/**
 * What RCON `ShowServerInfo` says about how the server is listed. Squad 10.x
 * lists servers through EOS sessions and its game process never logs on to
 * Steam, so these flags (cached in `rcon_status`) replace the A2S answer as the
 * visibility signal.
 */
export interface ServerListing {
  /** `LICENSEDSERVER_b`: runs under an Offworld licence, which lists it in the in-game browser. */
  licensed_server?: boolean;
  /** `Password_b`: the server is password protected. */
  password_protected?: boolean;
}

export interface A2sView {
  state: StatusState;
  label: string;
  /** Second line of the row, e.g. when the query port last answered. */
  detail: string | null;
}

/**
 * How the query-port row shows the server's listing.
 *
 * Squad 10.x does not answer A2S (its game process never logs on to Steam; it is advertised
 * through an EOS session), so when RCON says the server is licensed, no A2S answer reads as
 * listed; an unlicensed server is the one that is really not listed.
 *
 * Without that signal, no answer from the query port is "запрос не отвечает" with the time of
 * the last answer, in the warning tone and never critical: RCON may be connected and players
 * playing. Only an answer that says the server is not visible is shown as hidden. A
 * `visible: false` entry whose reason is `timeout` is treated as no answer.
 *
 * @param status - the cached A2S check, `null` when there is none yet
 * @param listing - the licence and password flags RCON reported, if any
 * @returns the dot state, label and detail, or `null` when there is nothing to show
 */
export function a2sView(
  status: A2sStatus | null | undefined,
  listing?: ServerListing | null,
): A2sView | null {
  const answered =
    status != null &&
    status.visible !== null &&
    !(status.visible === false && status.reason === 'timeout');
  if (answered) {
    return status.visible === false
      ? { state: 'warn', label: 'скрыт в списке серверов', detail: null }
      : { state: 'good', label: 'отвечает', detail: null };
  }
  if (listing?.licensed_server === true) {
    return {
      state: 'good',
      label: listing.password_protected ? 'в списке, с паролем' : 'в списке серверов',
      detail: 'Squad 10.x не отвечает на запросы Steam, список идёт через EOS',
    };
  }
  if (listing?.licensed_server === false) {
    return { state: 'warn', label: 'сервер без лицензии', detail: 'в списке серверов не виден' };
  }
  if (!status) return null;
  return {
    state: 'warn',
    label: 'запрос не отвечает',
    detail: status.last_success_at
      ? `последний ответ: ${formatDateTimeRu(status.last_success_at)}`
      : 'ответов не было',
  };
}

/**
 * The map the server header shows. RCON's `ShowServerInfo` is the live source; an external
 * server often has no RCON poll (or none that names a map), and then the map from the A2S
 * answer the rcon worker cached is shown instead.
 *
 * @param rconMap - `rcon_status.current_map`
 * @param a2s - the cached A2S check, `null` when there is none yet
 * @returns the layer name, or `null` when neither source names one
 */
export function currentMapName(
  rconMap: string | undefined,
  a2s: A2sStatus | null | undefined,
): string | null {
  return rconMap || a2s?.map || null;
}
