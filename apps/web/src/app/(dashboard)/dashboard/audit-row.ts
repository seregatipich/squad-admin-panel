import type { AuditRow } from './types';

/**
 * One row of garnison-backend `GET /api/v1/audit` (`AuditEntryView`,
 * crates/panel/src/features/audit/types.rs). The journal widgets still read the
 * older {@link AuditRow} shape, so rows are translated once, at the fetch.
 */
export interface AuditEntryView {
  id: number | string;
  at: string;
  /** `player:<id>`, `service:<name>` or `system`. */
  actor: string;
  actor_kind: 'player' | 'service' | 'system';
  actor_player_id: number | string | null;
  actor_service_account_id: string | null;
  action: string;
  /** `ok`, `denied` or `error`. */
  outcome: string;
  server_id: string | null;
  target_type: string | null;
  target_id: string | null;
  request_id?: string | null;
  ip?: string | null;
  details: unknown;
}

const OUTCOME_STATUS: Record<string, number> = { ok: 200, denied: 403, error: 500 };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isAuditView(value: Record<string, unknown>): boolean {
  return typeof value.action === 'string' && typeof value.at === 'string';
}

/** Translates one backend row; a row already in the {@link AuditRow} shape passes through. */
export function toAuditRow(raw: unknown): AuditRow | null {
  if (!isRecord(raw)) return null;
  if (!isAuditView(raw)) {
    return typeof raw.action_type === 'string' ? (raw as unknown as AuditRow) : null;
  }
  const view = raw as unknown as AuditEntryView;
  const details = isRecord(view.details) ? view.details : {};
  const status = typeof details.status === 'number' ? details.status : OUTCOME_STATUS[view.outcome];
  const context: Record<string, unknown> = { ...details };
  if (view.server_id) context.server_id = view.server_id;
  return {
    id: String(view.id),
    created_at: view.at,
    actor_kind: view.actor_kind === 'player' ? 'steam' : view.actor_kind,
    actor_name: null,
    actor_player_id: view.actor_player_id == null ? null : String(view.actor_player_id),
    actor_token_id: view.actor_service_account_id,
    actor_system_label:
      view.actor_kind === 'player' ? null : view.actor.replace(/^(service|system):?/, '') || null,
    context,
    action_type: view.action,
    target_type: view.target_type,
    target_id: view.target_id,
    status_code: status ?? null,
    duration_ms: typeof details.duration_ms === 'number' ? details.duration_ms : null,
  };
}

/** Translates a page body (`{ items, next_cursor }`), dropping rows it cannot read. */
export function toAuditRows(body: unknown): AuditRow[] {
  const items = isRecord(body) && Array.isArray(body.items) ? body.items : [];
  return items.flatMap((item) => {
    const row = toAuditRow(item);
    return row ? [row] : [];
  });
}
